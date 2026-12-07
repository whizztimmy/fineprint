use anchor_lang::prelude::*;
use anchor_lang::solana_program::instruction::{AccountMeta, Instruction};
use anchor_lang::solana_program::program::invoke;

// The program's address on Solana devnet.
declare_id!("JDdd7fuMQ25csfdLEgksz8JzfN8v9hHdAdgwFSJ9Lkso");

// Fineprint rule flags.
//
// A public record of prediction markets whose resolution rules a trader found
// unclear. Each wallet can flag a market once, enforced by the account address:
// the flag lives at the address derived from ("flag", market, wallet), so a
// second flag from the same wallet for the same market cannot be created.
//
// Anyone can read the flags for a market by filtering this program's accounts
// on the `market` field. A wallet can withdraw its own flag and gets the
// account's rent back.

// Why the rules were flagged:
// 1 = wording is unclear
// 2 = no clear resolution source
// 3 = the platform can decide at its own discretion
// 4 = deadline or time zone is unclear
// 5 = the market resolved differently from its rules
pub const MAX_REASON: u8 = 5;

// Fineprint dispute pools.
//
// A pool lets traders stake on one question about a prediction market: will its
// outcome be disputed? Stakes on each side are added up, and when the pool is
// resolved the winning side shares the whole pot in proportion to what each
// wallet staked. There is no order book and no price: the odds are the ratio of
// the two sides.
//
// The pool account holds the staked SOL itself. Anyone can open a pool for a
// market and anyone can stake until the pool's closing time. One key, RESOLVER,
// records the result. If nobody staked on the winning side, or the pool is
// voided, every wallet gets its own stake back.
pub const RESOLVER: Pubkey = pubkey!("4NVsAGMBF1TZkuh3Q4YyXFQAEFUVXhF3M6yT6mMxDXub");

// Pool outcomes. Sides use the same numbers: 1 = disputed, 2 = not disputed.
pub const OPEN: u8 = 0;
pub const DISPUTED: u8 = 1;
pub const NOT_DISPUTED: u8 = 2;
pub const VOID: u8 = 3;

pub const MIN_STAKE: u64 = 1_000_000; // 0.001 SOL
pub const MAX_OPEN_SECONDS: i64 = 366 * 24 * 60 * 60;

// Moves SOL from a wallet into a pool with the system program's transfer instruction.
fn pay_in<'info>(
    from: &AccountInfo<'info>,
    to: &AccountInfo<'info>,
    system: &AccountInfo<'info>,
    lamports: u64,
) -> Result<()> {
    let mut data = Vec::with_capacity(12);
    data.extend_from_slice(&2u32.to_le_bytes()); // 2 = transfer
    data.extend_from_slice(&lamports.to_le_bytes());
    let ix = Instruction {
        program_id: *system.key,
        accounts: vec![AccountMeta::new(*from.key, true), AccountMeta::new(*to.key, false)],
        data,
    };
    invoke(&ix, &[from.clone(), to.clone(), system.clone()])?;
    Ok(())
}

#[program]
mod fineprint_flags {
    use super::*;

    // `market` is the market's id as UTF-8 text, padded with zero bytes to 32 bytes.
    pub fn flag_market(ctx: Context<FlagMarket>, market: [u8; 32], reason: u8) -> Result<()> {
        require!(market[0] != 0, FlagError::EmptyMarket);
        require!((1..=MAX_REASON).contains(&reason), FlagError::UnknownReason);

        let flag = &mut ctx.accounts.flag;
        flag.market = market;
        flag.flagger = ctx.accounts.flagger.key();
        flag.reason = reason;
        flag.created_at = Clock::get()?.unix_timestamp;

        msg!("Rules flagged, reason {}", reason);
        Ok(())
    }

    // Closes the caller's flag and returns its rent to them.
    pub fn withdraw_flag(_ctx: Context<WithdrawFlag>) -> Result<()> {
        msg!("Flag withdrawn");
        Ok(())
    }

    // Opens the dispute pool for a market. Staking stops at `closes_at`, which should be
    // the time the market itself closes: disputes happen after that.
    pub fn open_pool(ctx: Context<OpenPool>, market: [u8; 32], closes_at: i64) -> Result<()> {
        require!(market[0] != 0, FlagError::EmptyMarket);
        let now = Clock::get()?.unix_timestamp;
        require!(closes_at > now && closes_at <= now + MAX_OPEN_SECONDS, PoolError::BadCloseTime);

        let pool = &mut ctx.accounts.pool;
        pool.market = market;
        pool.opener = ctx.accounts.opener.key();
        pool.closes_at = closes_at;
        pool.disputed_total = 0;
        pool.clean_total = 0;
        pool.outcome = OPEN;
        pool.created_at = now;
        pool.resolved_at = 0;

        msg!("Dispute pool opened");
        Ok(())
    }

    // Stakes SOL on one side. A wallet can stake once on each side of a pool.
    pub fn stake(ctx: Context<StakeOnPool>, market: [u8; 32], side: u8, lamports: u64) -> Result<()> {
        require!(side == DISPUTED || side == NOT_DISPUTED, PoolError::UnknownSide);
        require!(lamports >= MIN_STAKE, PoolError::StakeTooSmall);
        let now = Clock::get()?.unix_timestamp;
        require!(ctx.accounts.pool.outcome == OPEN, PoolError::AlreadyResolved);
        require!(now < ctx.accounts.pool.closes_at, PoolError::StakingClosed);

        pay_in(
            &ctx.accounts.staker.to_account_info(),
            &ctx.accounts.pool.to_account_info(),
            &ctx.accounts.system_program.to_account_info(),
            lamports,
        )?;

        let pool = &mut ctx.accounts.pool;
        if side == DISPUTED {
            pool.disputed_total = pool.disputed_total.checked_add(lamports).ok_or(PoolError::Overflow)?;
        } else {
            pool.clean_total = pool.clean_total.checked_add(lamports).ok_or(PoolError::Overflow)?;
        }

        let stake = &mut ctx.accounts.stake;
        stake.market = market;
        stake.staker = ctx.accounts.staker.key();
        stake.side = side;
        stake.lamports = lamports;
        stake.created_at = now;

        msg!("Staked {} lamports on side {}", lamports, side);
        Ok(())
    }

    // Records the result. Only RESOLVER can sign this.
    pub fn resolve_pool(ctx: Context<ResolvePool>, _market: [u8; 32], outcome: u8) -> Result<()> {
        require!((DISPUTED..=VOID).contains(&outcome), PoolError::UnknownOutcome);
        let pool = &mut ctx.accounts.pool;
        require!(pool.outcome == OPEN, PoolError::AlreadyResolved);
        pool.outcome = outcome;
        pool.resolved_at = Clock::get()?.unix_timestamp;

        msg!("Pool resolved, outcome {}", outcome);
        Ok(())
    }

    // Pays a stake its share of the pot, then closes the stake account and returns its rent.
    // A losing stake is paid nothing but still gets its rent back.
    pub fn claim(ctx: Context<Claim>) -> Result<()> {
        let pool = &ctx.accounts.pool;
        let stake = &ctx.accounts.stake;
        require!(pool.outcome != OPEN, PoolError::NotResolved);

        let winners = match pool.outcome {
            DISPUTED => pool.disputed_total,
            NOT_DISPUTED => pool.clean_total,
            _ => 0,
        };
        let payout = if pool.outcome == VOID || winners == 0 {
            stake.lamports
        } else if stake.side == pool.outcome {
            let pot = pool.disputed_total as u128 + pool.clean_total as u128;
            (stake.lamports as u128 * pot / winners as u128) as u64
        } else {
            0
        };

        if payout > 0 {
            **ctx.accounts.pool.to_account_info().try_borrow_mut_lamports()? -= payout;
            **ctx.accounts.staker.to_account_info().try_borrow_mut_lamports()? += payout;
        }

        msg!("Claimed {} lamports", payout);
        Ok(())
    }
}

#[derive(Accounts)]
#[instruction(market: [u8; 32])]
pub struct FlagMarket<'info> {
    #[account(
        init,
        payer = flagger,
        space = Flag::SPACE,
        seeds = [b"flag", market.as_ref(), flagger.key().as_ref()],
        bump
    )]
    pub flag: Account<'info, Flag>,
    #[account(mut)]
    pub flagger: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct WithdrawFlag<'info> {
    #[account(
        mut,
        close = flagger,
        has_one = flagger,
        seeds = [b"flag", flag.market.as_ref(), flagger.key().as_ref()],
        bump
    )]
    pub flag: Account<'info, Flag>,
    #[account(mut)]
    pub flagger: Signer<'info>,
}

#[derive(Accounts)]
#[instruction(market: [u8; 32])]
pub struct OpenPool<'info> {
    #[account(
        init,
        payer = opener,
        space = Pool::SPACE,
        seeds = [b"pool", market.as_ref()],
        bump
    )]
    pub pool: Account<'info, Pool>,
    #[account(mut)]
    pub opener: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(market: [u8; 32], side: u8)]
pub struct StakeOnPool<'info> {
    #[account(mut, seeds = [b"pool", market.as_ref()], bump)]
    pub pool: Account<'info, Pool>,
    #[account(
        init,
        payer = staker,
        space = Stake::SPACE,
        seeds = [b"stake", market.as_ref(), staker.key().as_ref(), &[side]],
        bump
    )]
    pub stake: Account<'info, Stake>,
    #[account(mut)]
    pub staker: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(market: [u8; 32])]
pub struct ResolvePool<'info> {
    #[account(mut, seeds = [b"pool", market.as_ref()], bump)]
    pub pool: Account<'info, Pool>,
    #[account(address = RESOLVER @ PoolError::NotResolver)]
    pub resolver: Signer<'info>,
}

#[derive(Accounts)]
pub struct Claim<'info> {
    #[account(mut, constraint = pool.market == stake.market @ PoolError::WrongPool)]
    pub pool: Account<'info, Pool>,
    #[account(mut, close = staker, has_one = staker)]
    pub stake: Account<'info, Stake>,
    #[account(mut)]
    pub staker: Signer<'info>,
}

#[account]
pub struct Pool {
    pub market: [u8; 32],    // offset 8
    pub opener: Pubkey,      // offset 40
    pub closes_at: i64,      // offset 72
    pub disputed_total: u64, // offset 80
    pub clean_total: u64,    // offset 88
    pub outcome: u8,         // offset 96
    pub created_at: i64,     // offset 97
    pub resolved_at: i64,    // offset 105
}

impl Pool {
    pub const SPACE: usize = 8 + 32 + 32 + 8 + 8 + 8 + 1 + 8 + 8;
}

#[account]
pub struct Stake {
    pub market: [u8; 32], // offset 8
    pub staker: Pubkey,   // offset 40
    pub side: u8,         // offset 72
    pub lamports: u64,    // offset 73
    pub created_at: i64,  // offset 81
}

impl Stake {
    pub const SPACE: usize = 8 + 32 + 32 + 1 + 8 + 8;
}

#[account]
pub struct Flag {
    pub market: [u8; 32], // offset 8
    pub flagger: Pubkey,  // offset 40
    pub reason: u8,       // offset 72
    pub created_at: i64,  // offset 73
}

impl Flag {
    // 8 bytes of account discriminator, then the fields above.
    pub const SPACE: usize = 8 + 32 + 32 + 1 + 8;
}

#[error_code]
pub enum FlagError {
    #[msg("The market id is empty")]
    EmptyMarket,
    #[msg("Unknown reason. Use a number from 1 to 5")]
    UnknownReason,
}

#[error_code]
pub enum PoolError {
    #[msg("The closing time must be in the future and within a year")]
    BadCloseTime,
    #[msg("Unknown side. Use 1 for disputed or 2 for not disputed")]
    UnknownSide,
    #[msg("The smallest stake is 0.001 SOL")]
    StakeTooSmall,
    #[msg("Staking on this pool has closed")]
    StakingClosed,
    #[msg("This pool has already been resolved")]
    AlreadyResolved,
    #[msg("This pool has not been resolved yet")]
    NotResolved,
    #[msg("Unknown outcome. Use 1, 2 or 3")]
    UnknownOutcome,
    #[msg("Only the resolver key can record the result")]
    NotResolver,
    #[msg("This stake belongs to a different pool")]
    WrongPool,
    #[msg("The pool total is too large")]
    Overflow,
}
