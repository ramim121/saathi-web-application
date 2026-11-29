/**
 * The investment-line status vocabulary, in one place. Pure: pages, reports
 * and the server all import it. Database writes go through `lifecycle.ts`.
 *
 * The stored values are unchanged (installed app builds compare the raw
 * strings): this module only names them, groups them, and says which change
 * is allowed from where. See docs/booking-lifecycle-and-payment-window.md,
 * section 5.
 *
 *   booked                 Reserved: units held, booking not paid yet
 *   confirmed              Active (Matured once past its maturity date, which
 *                          is computed, never stored)
 *   ready_for_withdrawal   Payout due: matured, actual profit recorded
 *   request_withdrawal     Payout requested by the investor
 *   withdrawn              Paid out
 *   reinvested_capital     Rolled over: capital moved into a new booking,
 *                          profit paid out separately
 *   reinvested_full        Rolled over: capital and profit moved (also the
 *                          top-up mode, where the investor added money)
 *   reinvested_profit      RETIRED. Never written by any code and no rows use
 *                          it (checked on staging and production 2026-11-29).
 *                          Kept in the ENUM so no stored value is removed;
 *                          read as "rolled over" if it ever appears.
 *   cancelled              Cancelled, or expired (see the booking's cancel_reason)
 */

export type LineStatus =
    | 'booked'
    | 'confirmed'
    | 'ready_for_withdrawal'
    | 'request_withdrawal'
    | 'withdrawn'
    | 'reinvested_capital'
    | 'reinvested_full'
    | 'reinvested_profit'
    | 'cancelled';

export const RESERVED: LineStatus[] = ['booked'];
export const ACTIVE: LineStatus[] = ['confirmed'];
/** Matured and not settled: the payout queue. */
export const MATURED_OPEN: LineStatus[] = ['ready_for_withdrawal', 'request_withdrawal'];
export const PAID_OUT: LineStatus[] = ['withdrawn'];
export const ROLLED_OVER: LineStatus[] = ['reinvested_capital', 'reinvested_full', 'reinvested_profit'];
export const CANCELLED: LineStatus[] = ['cancelled'];
/** Money came in for these lines at some point: active, matured, paid out or rolled over. */
export const EVER_FUNDED: LineStatus[] = [...ACTIVE, ...MATURED_OPEN, ...PAID_OUT, ...ROLLED_OVER];
/** Finished: nothing more happens to the line. */
export const CLOSED: LineStatus[] = [...PAID_OUT, ...ROLLED_OVER, ...CANCELLED];

/** For SQL: `IN (${sqlList(EVER_FUNDED)})`. The values are constants above, never user input. */
export const sqlList = (statuses: readonly string[]) => statuses.map((s) => `'${s}'`).join(', ');

export const LINE_LABEL: Record<LineStatus, string> = {
    booked: 'Reserved',
    confirmed: 'Active',
    ready_for_withdrawal: 'Payout due',
    request_withdrawal: 'Payout requested',
    withdrawn: 'Paid out',
    reinvested_capital: 'Rolled over (capital)',
    reinvested_full: 'Rolled over (capital + profit)',
    reinvested_profit: 'Rolled over',
    cancelled: 'Cancelled',
};

/**
 * What may follow what (plan 5.2). A move to the same status is allowed where
 * listed, for corrections (e.g. fixing the recorded profit on a payout-due line).
 */
export const LINE_TRANSITIONS: Record<LineStatus, LineStatus[]> = {
    booked: ['confirmed', 'cancelled'],
    confirmed: ['ready_for_withdrawal', 'reinvested_capital', 'reinvested_full', 'cancelled'],
    ready_for_withdrawal: ['ready_for_withdrawal', 'request_withdrawal', 'withdrawn', 'reinvested_capital', 'reinvested_full'],
    request_withdrawal: ['request_withdrawal', 'ready_for_withdrawal', 'withdrawn', 'reinvested_capital', 'reinvested_full'],
    withdrawn: [],
    // Undoing a reinvestment returns the matured line to "payout due".
    reinvested_capital: ['ready_for_withdrawal'],
    reinvested_full: ['ready_for_withdrawal'],
    reinvested_profit: ['ready_for_withdrawal'],
    cancelled: [],
};

export const isLineStatus = (s: unknown): s is LineStatus => typeof s === 'string' && s in LINE_TRANSITIONS;

export function canMoveLine(from: string, to: LineStatus): boolean {
    return isLineStatus(from) && LINE_TRANSITIONS[from].includes(to);
}

/**
 * Maturity: start date plus the project's term, as `YYYY-MM-DD`, in UTC.
 *
 * One rule everywhere (problem P14). A month-end start is clamped to the end
 * of the target month, the way MySQL's DATE_ADD does it, so the API, the
 * reports and the SQL-built lists agree: 31 Jan + 1 month = 28 Feb (29 in a
 * leap year), not 3 Mar.
 */
export function maturityDate(start: string | Date | null | undefined, duration: number | null | undefined, tenure: string | null | undefined): string | null {
    if (!start || !duration) return null;
    const iso = start instanceof Date ? start.toISOString() : String(start);
    const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!m) {
        const parsed = new Date(iso);
        if (Number.isNaN(parsed.getTime())) return null;
        return maturityDate(parsed.toISOString(), duration, tenure);
    }
    const months = /^year/i.test(String(tenure ?? '')) ? Number(duration) * 12 : Number(duration);
    const y = Number(m[1]);
    const mo = Number(m[2]) - 1 + months;
    const d = Number(m[3]);
    const targetYear = y + Math.floor(mo / 12);
    const targetMonth = ((mo % 12) + 12) % 12;
    const lastDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
    return new Date(Date.UTC(targetYear, targetMonth, Math.min(d, lastDay))).toISOString().slice(0, 10);
}
