use super::{Holding, Market, BAD_TERMS, FUNDS, MATH};
use solana_program::{entrypoint::ProgramResult, program_error::ProgramError};

fn to_units(value: u128) -> Result<u64, ProgramError> {
    u64::try_from(value).map_err(|_| MATH)
}

fn proportion(
    units: u64,
    numerator: u64,
    denominator: u64,
    round_up: bool,
) -> Result<u64, ProgramError> {
    if denominator == 0 {
        return Err(FUNDS);
    }
    let product = u128::from(units) * u128::from(numerator);
    let denominator = u128::from(denominator);
    to_units(if round_up {
        product.div_ceil(denominator)
    } else {
        product / denominator
    })
}

impl Market {
    pub fn add(&mut self, owner: &mut Holding, sets: u64, min_shares: u64) -> ProgramResult {
        if sets == 0 || min_shares == 0 {
            return Err(BAD_TERMS);
        }
        let (minted, yes, no) = if self.lp_supply == 0 {
            (sets, sets, sets)
        } else {
            let shares = proportion(sets, self.lp_supply, self.pool_yes.max(self.pool_no), false)?;
            (
                shares,
                proportion(shares, self.pool_yes, self.lp_supply, true)?,
                proportion(shares, self.pool_no, self.lp_supply, true)?,
            )
        };
        if minted < min_shares {
            return Err(FUNDS);
        }
        self.lp_supply = self.lp_supply.checked_add(minted).ok_or(MATH)?;
        self.pool_yes = self.pool_yes.checked_add(yes).ok_or(MATH)?;
        self.pool_no = self.pool_no.checked_add(no).ok_or(MATH)?;
        owner.lp = owner.lp.checked_add(minted).ok_or(MATH)?;
        owner.yes = owner
            .yes
            .checked_add(sets.checked_sub(yes).ok_or(MATH)?)
            .ok_or(MATH)?;
        owner.no = owner
            .no
            .checked_add(sets.checked_sub(no).ok_or(MATH)?)
            .ok_or(MATH)?;
        Ok(())
    }

    pub fn remove(
        &mut self,
        owner: &mut Holding,
        shares: u64,
        min_yes: u64,
        min_no: u64,
    ) -> ProgramResult {
        if shares == 0 || shares > owner.lp {
            return Err(FUNDS);
        }
        let yes = proportion(shares, self.pool_yes, self.lp_supply, false)?;
        let no = proportion(shares, self.pool_no, self.lp_supply, false)?;
        if yes < min_yes || no < min_no || (yes == 0 && no == 0) {
            return Err(FUNDS);
        }
        self.lp_supply = self.lp_supply.checked_sub(shares).ok_or(FUNDS)?;
        self.pool_yes -= yes;
        self.pool_no -= no;
        owner.lp -= shares;
        owner.yes = owner.yes.checked_add(yes).ok_or(MATH)?;
        owner.no = owner.no.checked_add(no).ok_or(MATH)?;
        Ok(())
    }

    pub fn buy(
        &mut self,
        owner: &mut Holding,
        yes: bool,
        sets: u64,
        min_units: u64,
    ) -> ProgramResult {
        if sets == 0 || min_units == 0 || self.lp_supply == 0 {
            return Err(BAD_TERMS);
        }
        let (side, other) = self.reserves(yes);
        let product = u128::from(*side) * u128::from(*other);
        let next_other = other.checked_add(sets).ok_or(MATH)?;
        let next_side = to_units(product.div_ceil(u128::from(next_other)))?;
        let units = side
            .checked_add(sets)
            .and_then(|available| available.checked_sub(next_side))
            .ok_or(MATH)?;
        if units < min_units {
            return Err(FUNDS);
        }
        let shares = owner.shares(yes);
        *shares = shares.checked_add(units).ok_or(MATH)?;
        (*side, *other) = (next_side, next_other);
        Ok(())
    }

    pub fn sell(
        &mut self,
        owner: &mut Holding,
        yes: bool,
        sets: u64,
        max_units: u64,
    ) -> ProgramResult {
        if sets == 0 || max_units == 0 || self.lp_supply == 0 {
            return Err(BAD_TERMS);
        }
        let (side, other) = self.reserves(yes);
        let product = u128::from(*side) * u128::from(*other);
        let next_other = other
            .checked_sub(sets)
            .filter(|amount| *amount != 0)
            .ok_or(FUNDS)?;
        let next_side = to_units(product.div_ceil(u128::from(next_other)))?;
        let units = next_side
            .checked_sub(*side)
            .and_then(|change| change.checked_add(sets))
            .ok_or(MATH)?;
        if units > max_units {
            return Err(FUNDS);
        }
        let shares = owner.shares(yes);
        *shares = shares.checked_sub(units).ok_or(FUNDS)?;
        (*side, *other) = (next_side, next_other);
        Ok(())
    }

    fn reserves(&mut self, yes: bool) -> (&mut u64, &mut u64) {
        if yes {
            (&mut self.pool_yes, &mut self.pool_no)
        } else {
            (&mut self.pool_no, &mut self.pool_yes)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{fixture_holding, fixture_market};

    #[test]
    fn caps_slippage_and_conserves_both_outcomes_through_lp_exit() {
        let mut market = fixture_market();
        let mut first = fixture_holding(10);
        let mut second = fixture_holding(11);
        let mut trader = fixture_holding(12);
        assert_eq!(market.add(&mut first, 100, 100), Ok(()));
        assert_eq!(market.buy(&mut trader, true, 20, 37), Err(FUNDS));
        assert_eq!(market.buy(&mut trader, true, 20, 36), Ok(()));
        assert_eq!((market.pool_yes, market.pool_no, trader.yes), (84, 120, 36));
        assert_eq!(market.sell(&mut trader, true, 10, 17), Err(FUNDS));
        assert_eq!(market.sell(&mut trader, true, 10, 18), Ok(()));
        assert_eq!((market.pool_yes, market.pool_no, trader.yes), (92, 110, 18));
        assert_eq!(market.add(&mut second, 22, 20), Ok(()));
        assert_eq!((second.yes, second.no, second.lp), (3, 0, 20));
        assert_eq!(market.remove(&mut second, 20, 18, 22), Ok(()));
        assert_eq!(market.remove(&mut first, 100, 93, 110), Ok(()));
        assert_eq!(
            (market.pool_yes, market.pool_no, market.lp_supply),
            (0, 0, 0)
        );
        assert_eq!(first.yes + second.yes + trader.yes, 132);
        assert_eq!(first.no + second.no + trader.no, 132);
    }
}
