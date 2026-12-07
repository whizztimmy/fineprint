use anchor_lang::prelude::*;

// Solana Playground replaces this with the program's address when you build.
declare_id!("11111111111111111111111111111111");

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
