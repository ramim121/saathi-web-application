/**
 * Where an investor's money came from and where it went, in one place. Pure:
 * the server loader (moneyTrail.ts), the admin screens and the app's API all
 * use these types and this arithmetic, so no two screens can disagree.
 *
 * Two questions, one per side of a booking:
 *
 *   IN   what paid for a booking: money the investor sent, money carried over
 *        from a matured investment, or profit kept in their balance.
 *   OUT  what became of each line's capital and profit: still invested, rolled
 *        into another booking, used toward one, paid to the investor, or owed.
 *
 * Per line:      capital + recorded profit = the sum of its OUT parts.
 * Per investor:  put in + profit = invested now + paid out + owed.
 *
 * `recorded: false` on a paid part means the record says the money was paid but
 * holds no date or reference for it (everything paid before migration 018).
 * Nothing is assumed beyond what the records say.
 */

export type InKind = 'new_money' | 'carried_over' | 'balance_used';
export type OutKind = 'invested' | 'rolled_over' | 'used_for_booking' | 'paid_out' | 'owed';

export type MoneyPart<K extends string = InKind | OutKind> = {
    kind: K;
    amount: number;
    /** How much of it is capital and how much profit, where that is known. */
    capital: number | null;
    profit: number | null;
    /** The booking on the other end of the movement. */
    bookingId: number | null;
    bookingRef: string | null;
    projects: string[];
    /** Day the money moved, `YYYY-MM-DD`, when it is on record. */
    on: string | null;
    /** Bank reference, when it is on record. */
    reference: string | null;
    /** False: no payment date or reference on file. */
    recorded: boolean;
};

export type LineTrail = {
    idLine: number;
    project: string;
    units: number;
    capital: number;
    /** Profit recorded at maturity; null when none is recorded. */
    profit: number | null;
    status: string;
    out: MoneyPart<OutKind>[];
};

/** A check of this money against outside evidence (migration 019). Admin only. */
export type MoneyCheck = {
    aspect: 'payment' | 'rollover' | 'payout';
    result: 'verified' | 'partial' | 'not_found';
    method: 'bank_statement' | 'receipt' | 'rollover' | 'owner';
    /** The line it is about (payouts); null for the booking's payment. */
    idLine: number | null;
    amount: number | null;
    evidence: string;
};

export type BookingTrail = {
    id: number;
    ref: string;
    total: number;
    paidOn: string | null;
    confirmed: boolean;
    in: MoneyPart<InKind>[];
    lines: LineTrail[];
    /** Only for admins: how this booking's money was checked. */
    checks?: MoneyCheck[];
};

export type CheckState = 'verified' | 'payment_verified' | 'partial' | 'unchecked';

/**
 * One word for a booking:
 *   verified          its payment (or rollover) and every payout it made match
 *   payment_verified  the money in matches; a payout it made is not proven yet
 *   partial           something checked does not fully match
 *   unchecked         nothing checked yet
 */
export function checkState(b: BookingTrail): CheckState {
    const checks = b.checks ?? [];
    if (!checks.length) return 'unchecked';
    if (checks.some((c) => c.result !== 'verified')) return 'partial';
    const paid = checks.some((c) => c.aspect === 'payment' || c.aspect === 'rollover');
    const paidOut = b.lines.filter((l) => l.out.some((p) => p.kind === 'paid_out'));
    const payoutsChecked = paidOut.every((l) => checks.some((c) => c.aspect === 'payout' && c.idLine === l.idLine));
    if (paid && payoutsChecked) return 'verified';
    return paid ? 'payment_verified' : 'partial';
}

export function checkCounts(bookings: BookingTrail[]): Record<CheckState, number> {
    const out: Record<CheckState, number> = { verified: 0, payment_verified: 0, partial: 0, unchecked: 0 };
    for (const b of bookings) if (b.confirmed) out[checkState(b)] += 1;
    return out;
}

export type MoneySummary = {
    /** Money the investor sent (rollovers and balance not counted again). */
    putIn: number;
    /** Profit recorded on matured investments. */
    profit: number;
    investedNow: number;
    /** Paid to the investor. */
    paidOut: number;
    /** The part of `paidOut` with a date or reference on file. */
    paidOutRecorded: number;
    /** Payout due, plus balance held for them. */
    owed: number;
    /** Moved from one booking into the next (a flow, not part of the sum). */
    rolledOver: number;
    /** put in + profit = invested + paid out + owed. */
    balanced: boolean;
    /** Matured lines with no profit recorded. */
    profitMissing: number;
};

export type MoneyTrail = { summary: MoneySummary; bookings: BookingTrail[] };

/* ---------------------------------------------------------------- inputs -- */

export type TrailLine = {
    idLine: number;
    idBooking: number;
    project: string;
    units: number;
    capital: number;
    profit: number | null;
    status: string;
    /** Migration 018, on lines marked paid out. */
    paidOutAt: string | null;
    paidOutAmount: number | null;
    paidOutReference: string | null;
};

export type TrailBooking = {
    id: number;
    ref: string;
    type: 'fresh' | 'reinvestment';
    confirmed: boolean;
    cancelled: boolean;
    amount: number | null;
    carried: number;
    sourceLine: number | null;
    paidOn: string | null;
    reference: string | null;
};

export type TrailEntry = {
    id: number;
    amount: number;
    type: string;
    idLine: number | null;
    idBooking: number | null;
    reversesId: number | null;
    note: string | null;
    /** Day the entry was made, `YYYY-MM-DD`. */
    createdOn: string | null;
};

/* ------------------------------------------------------------ arithmetic -- */

const r2 = (n: number) => Math.round(n * 100) / 100;
const EPS = 0.005;

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/**
 * When a ledger payout was made. The note says so when it was recorded later
 * than it was paid ("Paid 14 Nov 2026, bank batch 141126-231"); otherwise it is
 * the day it was entered. "no slip on file" marks one that is only confirmed.
 */
function payoutDetail(e: TrailEntry): { on: string | null; reference: string | null; recorded: boolean } {
    const note = e.note ?? '';
    if (/no slip on file/i.test(note)) return { on: null, reference: null, recorded: false };
    const m = note.match(/^Paid (\d{1,2}) ([A-Za-z]{3}) (\d{4})(?:, bank batch (\S+))?/);
    if (m) {
        const month = MONTHS.indexOf(m[2].toLowerCase());
        if (month >= 0) {
            const two = (n: number) => (n < 10 ? `0${n}` : String(n));
            return { on: `${m[3]}-${two(month + 1)}-${two(Number(m[1]))}`, reference: m[4] ?? null, recorded: true };
        }
    }
    return { on: e.createdOn, reference: null, recorded: true };
}

/** Entries that still count: a reversal and the entry it reverses cancel out. */
function liveEntries(entries: TrailEntry[]): TrailEntry[] {
    const reversed = new Set<number>();
    for (const e of entries) if (e.reversesId) reversed.add(e.reversesId);
    return entries.filter((e) => !e.reversesId && !reversed.has(e.id)).sort((a, b) => a.id - b.id);
}

const isRolled = (status: string) => status.indexOf('reinvested') === 0;

export function buildMoneyTrail(allLines: TrailLine[], allBookings: TrailBooking[], allEntries: TrailEntry[]): MoneyTrail {
    const bookings = allBookings.filter((b) => !b.cancelled);
    const bookingById = new Map<number, TrailBooking>();
    const targetOf = new Map<number, TrailBooking>();
    for (const b of bookings) {
        bookingById.set(b.id, b);
        if (b.sourceLine && b.type === 'reinvestment') targetOf.set(b.sourceLine, b);
    }
    const lines = allLines.filter((l) => bookingById.has(l.idBooking) && l.status !== 'cancelled');
    const lineById = new Map<number, TrailLine>();
    const projectsOf = new Map<number, string[]>();
    for (const l of lines) {
        lineById.set(l.idLine, l);
        projectsOf.set(l.idBooking, (projectsOf.get(l.idBooking) ?? []).concat(l.project));
    }
    const entries = liveEntries(allEntries);

    // Balance used toward a booking, and which line's money it was.
    const usedIn = new Map<number, number>();
    const usedFromLine = new Map<number, { amount: number; booking: TrailBooking }[]>();
    // Money taken from the balance without naming the line it belongs to.
    const loose: { kind: 'paid_out' | 'used_for_booking'; left: number; entry: TrailEntry }[] = [];
    for (const e of entries) {
        if (e.amount >= 0) continue;
        const amount = -e.amount;
        if (e.type === 'applied_to_booking' && e.idBooking) {
            usedIn.set(e.idBooking, r2((usedIn.get(e.idBooking) ?? 0) + amount));
            const booking = bookingById.get(e.idBooking);
            // Entered against the line being reinvested: the money is older
            // balance, so it is not that line's own.
            const own = e.idLine && booking && booking.sourceLine !== e.idLine;
            if (own && e.idLine && booking) usedFromLine.set(e.idLine, (usedFromLine.get(e.idLine) ?? []).concat({ amount, booking }));
            else loose.push({ kind: 'used_for_booking', left: amount, entry: e });
        } else if (e.type === 'paid_out' && !e.idLine) {
            loose.push({ kind: 'paid_out', left: amount, entry: e });
        }
    }

    const part = (kind: OutKind, amount: number, extra: Partial<MoneyPart<OutKind>> = {}): MoneyPart<OutKind> => ({
        kind, amount: r2(amount), capital: null, profit: null, bookingId: null, bookingRef: null, projects: [], on: null, reference: null, recorded: true, ...extra,
    });

    const outOf = (l: TrailLine): MoneyPart<OutKind>[] => {
        const profit = l.profit ?? 0;
        const total = r2(l.capital + profit);
        const booking = bookingById.get(l.idBooking);
        if (l.status === 'booked' || !booking || !booking.confirmed) return [];
        if (l.status === 'confirmed') return [part('invested', l.capital, { capital: l.capital, profit: 0 })];
        if (l.status === 'ready_for_withdrawal' || l.status === 'request_withdrawal') {
            return [part('owed', total, { capital: l.capital, profit })];
        }
        if (l.status === 'withdrawn') {
            if (l.paidOutAmount === null) return [part('paid_out', total, { capital: l.capital, profit, recorded: false })];
            const paid = Math.min(l.paidOutAmount, total);
            const c = r2(Math.min(l.capital, paid));
            const parts = [part('paid_out', paid, { capital: c, profit: r2(paid - c), on: l.paidOutAt, reference: l.paidOutReference })];
            if (total - paid > EPS) parts.push(part('paid_out', total - paid, { capital: r2(l.capital - c), profit: r2(total - paid - (l.capital - c)), recorded: false }));
            return parts;
        }
        if (!isRolled(l.status)) return [];

        const parts: MoneyPart<OutKind>[] = [];
        let left = total;
        let capitalLeft = l.capital;
        // Capital is counted before profit.
        const take = (amount: number) => {
            const c = r2(Math.min(capitalLeft, amount));
            capitalLeft = r2(capitalLeft - c);
            left = r2(left - amount);
            return { capital: c, profit: r2(amount - c) };
        };
        const target = targetOf.get(l.idLine);
        if (target) {
            const balanceUsed = target.carried > 0 ? usedIn.get(target.id) ?? 0 : 0;
            const own = Math.max(0, Math.min(total, r2(target.carried - balanceUsed)));
            if (own > EPS) parts.push(part('rolled_over', own, { ...take(own), bookingId: target.id, bookingRef: target.ref, projects: projectsOf.get(target.id) ?? [], on: target.paidOn }));
        }
        for (const u of usedFromLine.get(l.idLine) ?? []) {
            const amount = Math.min(left, u.amount);
            if (amount <= EPS) continue;
            parts.push(part('used_for_booking', amount, { ...take(amount), bookingId: u.booking.id, bookingRef: u.booking.ref, projects: projectsOf.get(u.booking.id) ?? [], on: u.booking.paidOn }));
        }
        // What the ledger holds for this line, less what it says was paid.
        let held = 0;
        for (const e of entries) {
            if (e.idLine !== l.idLine) continue;
            if (e.amount > 0) held += e.amount;
            else if (e.type === 'paid_out') {
                const amount = Math.min(left, -e.amount);
                held += e.amount;
                if (amount <= EPS) continue;
                parts.push(part('paid_out', amount, { ...take(amount), ...payoutDetail(e) }));
            }
        }
        for (const u of usedFromLine.get(l.idLine) ?? []) held -= u.amount;
        let owed = r2(Math.min(left, Math.max(0, held)));
        // Payments from the balance settle the oldest money first.
        for (const x of loose) {
            if (owed <= EPS) break;
            if (x.left <= EPS) continue;
            const amount = Math.min(owed, x.left);
            if (x.kind === 'paid_out') parts.push(part('paid_out', amount, { ...take(amount), ...payoutDetail(x.entry) }));
            else {
                const b = x.entry.idBooking ? bookingById.get(x.entry.idBooking) : undefined;
                parts.push(part('used_for_booking', amount, { ...take(amount), bookingId: b?.id ?? null, bookingRef: b?.ref ?? null, projects: b ? projectsOf.get(b.id) ?? [] : [], on: b?.paidOn ?? null }));
            }
            x.left = r2(x.left - amount);
            owed = r2(owed - amount);
        }
        if (owed > EPS) parts.push(part('owed', owed, take(owed)));
        // Rolled over with the rest "paid out separately": no record of it.
        if (left > EPS) {
            const rest = left;
            parts.push(part('paid_out', rest, { ...take(rest), recorded: false }));
        }
        return parts;
    };

    const trails: BookingTrail[] = bookings.map((b) => {
        const own = lines.filter((l) => l.idBooking === b.id);
        const total = b.amount !== null ? b.amount : r2(own.reduce((s, l) => s + l.capital, 0));
        const carried = r2(Math.min(b.carried, total));
        const balance = r2(Math.min(carried, usedIn.get(b.id) ?? 0));
        const fromSource = r2(carried - balance);
        const inParts: MoneyPart<InKind>[] = [];
        const blank = { capital: null, profit: null, bookingId: null, bookingRef: null, projects: [] as string[], on: b.paidOn, reference: null, recorded: true };
        const origin = (idLine: number | null) => {
            const l = idLine ? lineById.get(idLine) : undefined;
            const from = l ? bookingById.get(l.idBooking) : undefined;
            return { line: l, bookingId: from?.id ?? null, bookingRef: from?.ref ?? null, projects: l ? [l.project] : [] };
        };
        if (fromSource > EPS) {
            const o = origin(b.sourceLine);
            const c = o.line ? r2(Math.min(o.line.capital, fromSource)) : null;
            inParts.push({ ...blank, kind: 'carried_over', amount: fromSource, capital: c, profit: c === null ? null : r2(fromSource - c), bookingId: o.bookingId, bookingRef: o.bookingRef, projects: o.projects });
        }
        if (balance > EPS) {
            const e = entries.filter((x) => x.type === 'applied_to_booking' && x.idBooking === b.id && x.idLine !== b.sourceLine)[0];
            const o = origin(e ? e.idLine : null);
            inParts.push({ ...blank, kind: 'balance_used', amount: balance, bookingId: o.bookingId, bookingRef: o.bookingRef, projects: o.projects });
        }
        const fresh = r2(total - carried);
        if (fresh > EPS) inParts.push({ ...blank, kind: 'new_money', amount: fresh, reference: carried > EPS ? null : b.reference });
        return {
            id: b.id, ref: b.ref, total, paidOn: b.paidOn, confirmed: b.confirmed, in: inParts,
            lines: own.map((l) => ({ idLine: l.idLine, project: l.project, units: l.units, capital: l.capital, profit: l.profit, status: l.status, out: outOf(l) })),
        };
    });

    const s: MoneySummary = { putIn: 0, profit: 0, investedNow: 0, paidOut: 0, paidOutRecorded: 0, owed: 0, rolledOver: 0, balanced: true, profitMissing: 0 };
    for (const b of trails) {
        if (!b.confirmed) continue;
        for (const p of b.in) if (p.kind === 'new_money') s.putIn += p.amount;
        for (const l of b.lines) {
            const settled = l.status === 'withdrawn' || isRolled(l.status);
            if (settled || l.status === 'ready_for_withdrawal' || l.status === 'request_withdrawal') s.profit += l.profit ?? 0;
            if (settled && l.profit === null) s.profitMissing += 1;
            for (const p of l.out) {
                if (p.kind === 'invested') s.investedNow += p.amount;
                else if (p.kind === 'owed') s.owed += p.amount;
                else if (p.kind === 'rolled_over' || p.kind === 'used_for_booking') s.rolledOver += p.amount;
                else {
                    s.paidOut += p.amount;
                    if (p.recorded) s.paidOutRecorded += p.amount;
                }
            }
        }
    }
    s.putIn = r2(s.putIn);
    s.profit = r2(s.profit);
    s.investedNow = r2(s.investedNow);
    s.paidOut = r2(s.paidOut);
    s.paidOutRecorded = r2(s.paidOutRecorded);
    s.owed = r2(s.owed);
    s.rolledOver = r2(s.rolledOver);
    s.balanced = Math.abs(s.putIn + s.profit - s.investedNow - s.paidOut - s.owed) < 1;
    return { summary: s, bookings: trails };
}

/* ---------------------------------------------------------------- labels -- */

export const IN_LABEL: Record<InKind, string> = {
    new_money: 'New money',
    carried_over: 'Carried over',
    balance_used: 'From profit kept with us',
};

export const OUT_LABEL: Record<OutKind, string> = {
    invested: 'Invested now',
    rolled_over: 'Rolled over',
    used_for_booking: 'Used toward a booking',
    paid_out: 'Paid to the investor',
    owed: 'To be paid',
};
