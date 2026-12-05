use super::{Holding, Market, BAD_TERMS, FUNDS, MATH, PAR};
use borsh::{BorshDeserialize, BorshSerialize};
use solana_program::program_error::ProgramError;

pub const ORDER_CAPACITY: usize = 12;

#[derive(BorshDeserialize, BorshSerialize, Copy, Clone, Default)]
pub struct Order {
    pub owner: [u8; 32],
    pub id: u64,
    pub yes: bool,
    pub limit: u16,
    pub remaining: u64,
    pub filled: u64,
    pub cash: u64,
}

impl Market {
    pub fn place(
        &mut self,
        holding: &mut Holding,
        yes: bool,
        limit: u16,
        units: u64,
        immediate: bool,
    ) -> Result<u64, ProgramError> {
        if !(1..PAR).contains(&u64::from(limit)) || units == 0 {
            return Err(BAD_TERMS);
        }
        let mut remaining = units;
        let mut paid = 0u64;
        while remaining > 0 {
            let best = self
                .orders
                .iter_mut()
                .filter(|order| {
                    order.remaining > 0
                        && order.yes != yes
                        && order.owner != holding.owner
                        && u64::from(order.limit) + u64::from(limit) >= PAR
                })
                .max_by(|left, right| {
                    left.limit
                        .cmp(&right.limit)
                        .then_with(|| right.id.cmp(&left.id))
                });
            let Some(order) = best else { break };
            let fill = remaining.min(order.remaining);
            let maker_price = u64::from(order.limit);
            order.remaining -= fill;
            order.filled = order.filled.checked_add(fill).ok_or(MATH)?;
            order.cash = order
                .cash
                .checked_sub(fill.checked_mul(maker_price).ok_or(MATH)?)
                .ok_or(FUNDS)?;
            paid = paid
                .checked_add(fill.checked_mul(PAR - maker_price).ok_or(MATH)?)
                .ok_or(MATH)?;
            self.locked = self
                .locked
                .checked_add(fill.checked_mul(PAR).ok_or(MATH)?)
                .ok_or(MATH)?;
            remaining -= fill;
        }
        if immediate && remaining != 0 {
            return Err(FUNDS);
        }
        if remaining != 0 {
            let cash = remaining.checked_mul(u64::from(limit)).ok_or(MATH)?;
            let slot = self
                .orders
                .iter_mut()
                .find(|order| order.id == 0)
                .ok_or(FUNDS)?;
            *slot = Order {
                owner: holding.owner,
                id: self.next_order,
                yes,
                limit,
                remaining,
                filled: 0,
                cash,
            };
            self.next_order = self.next_order.checked_add(1).ok_or(MATH)?;
            paid = paid.checked_add(cash).ok_or(MATH)?;
        }
        let shares = holding.shares(yes);
        *shares = shares.checked_add(units - remaining).ok_or(MATH)?;
        Ok(paid)
    }

    pub fn collect(
        &mut self,
        holding: &mut Holding,
        id: u64,
        cancel: bool,
    ) -> Result<u64, ProgramError> {
        let order = self
            .orders
            .iter_mut()
            .find(|order| order.id == id && id > 0)
            .ok_or(BAD_TERMS)?;
        if order.owner != holding.owner || (order.filled == 0 && !cancel) {
            return Err(BAD_TERMS);
        }
        let shares = holding.shares(order.yes);
        *shares = shares.checked_add(order.filled).ok_or(MATH)?;
        order.filled = 0;
        let refund = if cancel { order.cash } else { 0 };
        if cancel || order.remaining == 0 {
            *order = Order::default();
        }
        Ok(refund)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{fixture_holding, fixture_market};

    #[test]
    fn matches_best_price_then_time_and_conserves_escrow_on_cancel() {
        let mut market = fixture_market();
        let mut first = fixture_holding(10);
        let mut second = fixture_holding(11);
        let mut better = fixture_holding(12);
        let mut taker = fixture_holding(13);
        assert_eq!(market.place(&mut first, false, 5500, 4, false), Ok(22_000));
        assert_eq!(market.place(&mut second, false, 5500, 4, false), Ok(22_000));
        assert_eq!(market.place(&mut better, false, 6000, 3, false), Ok(18_000));
        assert_eq!(market.place(&mut taker, true, 5000, 5, true), Ok(21_000));
        assert_eq!(taker.yes, 5);
        assert_eq!(market.orders[0].filled, 2);
        assert_eq!(market.orders[1].filled, 0);
        assert_eq!(market.orders[2].filled, 3);
        assert_eq!(market.locked, 50_000);
        assert_eq!(market.collect(&mut second, 1, true), Err(BAD_TERMS));
        assert_eq!(market.collect(&mut first, 1, true), Ok(11_000));
        assert_eq!(market.collect(&mut better, 3, false), Ok(0));
        assert_eq!(first.no + better.no, taker.yes);
        assert_eq!(
            market.orders.iter().map(|order| order.cash).sum::<u64>(),
            22_000
        );
    }

    #[test]
    fn rests_only_the_unfilled_size_and_ignores_own_orders() {
        let mut market = fixture_market();
        let mut trader = fixture_holding(10);
        let mut other = fixture_holding(11);
        assert_eq!(market.place(&mut trader, false, 6000, 2, false), Ok(12_000));
        assert_eq!(market.place(&mut other, false, 5500, 3, false), Ok(16_500));
        assert_eq!(market.place(&mut trader, true, 5000, 5, false), Ok(23_500));
        assert_eq!(trader.yes, 3);
        assert_eq!(market.orders[0].remaining, 2);
        assert_eq!(market.orders[2].remaining, 2);
        assert_eq!(market.orders[2].cash, 10_000);
        assert_eq!(market.locked, 30_000);
    }
}
