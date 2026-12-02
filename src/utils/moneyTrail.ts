import { QueryTypes } from 'sequelize';
import sequelize from '@/config/db';
import { buildMoneyTrail, type MoneyCheck, type MoneyTrail, type TrailBooking, type TrailEntry, type TrailLine } from '@/utils/moneyTrailShared';

/**
 * Loads one investor's money trail (the rules are in moneyTrailShared.ts).
 * Money is what was recorded (partner allocations, payments, the balance
 * ledger), never units x a project's price today.
 */

const num = (v: unknown): number => {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
};
const numOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : num(v));
const text = (v: unknown): string | null => (v === null || v === undefined || v === '' ? null : String(v));

/**
 * `withChecks` adds each booking's evidence checks (migration 019). Admin
 * screens only: the evidence names bank accounts, some of them other people's.
 */
export async function loadMoneyTrail(idUsers: number, opts: { withChecks?: boolean } = {}): Promise<MoneyTrail> {
    const q = (sql: string) => sequelize.query<Record<string, unknown>>(sql, { type: QueryTypes.SELECT, replacements: { id: idUsers } });
    const [lines, bookings, entries] = await Promise.all([
        q(`SELECT pi.id_project_investors AS idLine, pi.id_project_investment_bookings AS idBooking, p.project_name AS project,
                  pi.unit_purchased AS units, pi.unit_purchased * p.unit_investment_value AS listed,
                  (SELECT SUM(x.amount_invested) FROM project_partner_investors x WHERE x.id_project_investors = pi.id_project_investors) AS capital,
                  pi.actual_profit_amount AS profit, pi.investment_status AS status,
                  DATE_FORMAT(pi.paid_out_at, '%Y-%m-%d') AS paidOutAt, pi.paid_out_amount AS paidOutAmount, pi.paid_out_reference AS paidOutReference
             FROM project_investors pi
             JOIN projects p ON p.id_projects = pi.id_projects
            WHERE pi.id_users = :id
            ORDER BY pi.id_project_investors`),
        q(`SELECT id_project_investment_bookings AS id, booking_id AS ref, booking_type AS type, payment_confirmation_status AS payment,
                  cancelled, payment_amount AS amount, reinvested_amount AS carried, id_source_project_investors AS sourceLine,
                  DATE_FORMAT(payment_date, '%Y-%m-%d') AS paidOn, transaction_id AS reference
             FROM project_investment_bookings
            WHERE id_users = :id
            ORDER BY COALESCE(payment_date, created_at) DESC, id_project_investment_bookings DESC`),
        q(`SELECT id_investor_balance_entries AS id, amount, entry_type AS type, id_project_investors AS idLine,
                  id_project_investment_bookings AS idBooking, reverses_id AS reversesId, note,
                  DATE_FORMAT(DATE_ADD(created_at, INTERVAL 6 HOUR), '%Y-%m-%d') AS createdOn
             FROM investor_balance_entries
            WHERE id_users = :id
            ORDER BY id_investor_balance_entries`),
    ]);

    const trail = buildMoneyTrail(
        lines.map((r): TrailLine => ({
            idLine: num(r.idLine),
            idBooking: num(r.idBooking),
            project: String(r.project ?? 'Project').trim(),
            units: num(r.units),
            // A line with no allocation (none exist today) falls back to its list price.
            capital: num(r.capital) > 0 ? num(r.capital) : num(r.listed),
            profit: numOrNull(r.profit),
            status: String(r.status),
            paidOutAt: text(r.paidOutAt),
            paidOutAmount: numOrNull(r.paidOutAmount),
            paidOutReference: text(r.paidOutReference),
        })),
        bookings.map((r): TrailBooking => ({
            id: num(r.id),
            ref: String(r.ref ?? r.id),
            type: r.type === 'reinvestment' ? 'reinvestment' : 'fresh',
            confirmed: r.payment === 'confirmed',
            cancelled: r.cancelled === 'yes',
            amount: numOrNull(r.amount),
            carried: num(r.carried),
            sourceLine: r.sourceLine === null ? null : num(r.sourceLine),
            paidOn: text(r.paidOn),
            reference: text(r.reference),
        })),
        entries.map((r): TrailEntry => ({
            id: num(r.id),
            amount: num(r.amount),
            type: String(r.type),
            idLine: r.idLine === null ? null : num(r.idLine),
            idBooking: r.idBooking === null ? null : num(r.idBooking),
            reversesId: r.reversesId === null ? null : num(r.reversesId),
            note: text(r.note),
            createdOn: text(r.createdOn),
        })),
    );
    if (opts.withChecks) {
        const checks = await loadChecks(idUsers);
        for (const b of trail.bookings) b.checks = checks.get(b.id) ?? [];
    }
    return trail;
}

/** Evidence checks per booking. An empty map when migration 019 is not applied. */
async function loadChecks(idUsers: number): Promise<Map<number, MoneyCheck[]>> {
    const out = new Map<number, MoneyCheck[]>();
    let rows: Record<string, unknown>[] = [];
    try {
        rows = await sequelize.query<Record<string, unknown>>(
            `SELECT v.id_project_investment_bookings AS idBooking, v.id_project_investors AS idLine, v.aspect, v.result, v.method, v.amount, v.evidence
               FROM money_verifications v
               JOIN project_investment_bookings b ON b.id_project_investment_bookings = v.id_project_investment_bookings
              WHERE b.id_users = :id
              ORDER BY v.id_money_verifications`,
            { type: QueryTypes.SELECT, replacements: { id: idUsers } },
        );
    } catch (e) {
        if (!/money_verifications/.test((e as Error).message)) throw e;
        return out;
    }
    for (const r of rows) {
        const id = num(r.idBooking);
        const list = out.get(id) ?? [];
        list.push({
            aspect: r.aspect as MoneyCheck['aspect'],
            result: r.result as MoneyCheck['result'],
            method: r.method as MoneyCheck['method'],
            idLine: r.idLine === null ? null : num(r.idLine),
            amount: numOrNull(r.amount),
            evidence: String(r.evidence ?? ''),
        });
        out.set(id, list);
    }
    return out;
}
