/**
 * SQL for what a line was actually paid, and how much of it was new money.
 * For queries that alias project_investors `pi`, projects `p` and
 * project_investment_bookings `b`. Constants only, never user input.
 */

/** Recorded payment of a line; list price only for a line with no allocation. */
export const PAID_SQL = `COALESCE((SELECT SUM(px.amount_invested) FROM project_partner_investors px WHERE px.id_project_investors = pi.id_project_investors), pi.unit_purchased * p.unit_investment_value)`;

/**
 * The part of a booking carried over (from a matured investment, or from profit
 * kept with us), 0..1. A reinvestment can include a top-up, which is new money,
 * and a new booking can be paid with kept profit, so the booking type alone
 * cannot split the two.
 */
export const CARRIED_SHARE_SQL = `LEAST(1, COALESCE(b.reinvested_amount / NULLIF(b.payment_amount, 0), CASE WHEN b.booking_type = 'reinvestment' THEN 1 ELSE 0 END, 0))`;
