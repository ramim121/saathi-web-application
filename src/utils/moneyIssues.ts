import { QueryTypes } from 'sequelize';
import sequelize from '@/config/db';

/**
 * Money questions an admin still has to resolve (migration 020), for the
 * investor report. Admin only.
 */

export type MoneyIssue = {
    id: number;
    kind: 'payment' | 'payout' | 'profit' | 'account' | 'bank_entry' | 'accounting';
    title: string;
    detail: string;
    needed: string;
    status: 'open' | 'resolved';
    resolution: string | null;
    resolvedBy: string | null;
    resolvedAt: string | null;
    idUsers: number | null;
    investor: string | null;
    idBooking: number | null;
    bookingRef: string | null;
    idLine: number | null;
    createdAt: string | null;
};

const SELECT = `
    SELECT i.id_money_issues AS id, i.kind, i.title, i.detail, i.needed, i.status, i.resolution,
           DATE_FORMAT(i.resolved_at, '%Y-%m-%dT%H:%i:%sZ') AS resolvedAt, r.full_name AS resolvedBy,
           i.id_users AS idUsers, COALESCE(u.full_name, u.phone_number) AS investor,
           i.id_project_investment_bookings AS idBooking, b.booking_id AS bookingRef,
           i.id_project_investors AS idLine, DATE_FORMAT(i.created_at, '%Y-%m-%dT%H:%i:%sZ') AS createdAt
      FROM money_issues i
      LEFT JOIN users u ON u.id_users = i.id_users
      LEFT JOIN users r ON r.id_users = i.resolved_by
      LEFT JOIN project_investment_bookings b ON b.id_project_investment_bookings = i.id_project_investment_bookings`;

const toIssue = (r: Record<string, unknown>): MoneyIssue => ({
    id: Number(r.id),
    kind: r.kind as MoneyIssue['kind'],
    title: String(r.title ?? ''),
    detail: String(r.detail ?? ''),
    needed: String(r.needed ?? ''),
    status: r.status === 'resolved' ? 'resolved' : 'open',
    resolution: (r.resolution as string) ?? null,
    resolvedBy: (r.resolvedBy as string) ?? null,
    resolvedAt: (r.resolvedAt as string) ?? null,
    idUsers: r.idUsers === null || r.idUsers === undefined ? null : Number(r.idUsers),
    investor: (r.investor as string)?.trim() || null,
    idBooking: r.idBooking === null || r.idBooking === undefined ? null : Number(r.idBooking),
    bookingRef: (r.bookingRef as string) ?? null,
    idLine: r.idLine === null || r.idLine === undefined ? null : Number(r.idLine),
    createdAt: (r.createdAt as string) ?? null,
});

/** A missing table (migration 020 not applied) reads as no issues. */
async function query(sql: string, replacements: Record<string, unknown> = {}): Promise<MoneyIssue[]> {
    try {
        const rows = await sequelize.query<Record<string, unknown>>(sql, { type: QueryTypes.SELECT, replacements });
        return rows.map(toIssue);
    } catch (e) {
        if (/money_issues/.test((e as Error).message)) return [];
        throw e;
    }
}

/** One investor's issues (open first), including those on their bookings. */
export function loadInvestorIssues(idUsers: number): Promise<MoneyIssue[]> {
    return query(
        `${SELECT}
          WHERE i.id_users = :id OR b.id_users = :id
          ORDER BY i.status = 'resolved', i.id_money_issues`,
        { id: idUsers },
    );
}

/** Every open issue, for the report's overview. */
export function loadOpenIssues(): Promise<MoneyIssue[]> {
    return query(`${SELECT} WHERE i.status = 'open' ORDER BY i.id_users IS NULL, i.id_money_issues`);
}

export async function loadIssue(id: number): Promise<MoneyIssue | null> {
    return (await query(`${SELECT} WHERE i.id_money_issues = :id`, { id }))[0] ?? null;
}
