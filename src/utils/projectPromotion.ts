import { QueryTypes } from 'sequelize';
import sequelize from '@/config/db';
import { S3_URL } from '@/config/public';
import { openProjects } from '@/utils/reinvestmentServer';
import { sendPush, type PushResult } from '@/utils/push';
import { sandboxPushUsers } from '@/utils/notifySandbox';

/**
 * Project promotions: a short app push about one open project, to every
 * investor who has the app. Tapping it opens the project (data
 * { type: 'project', idProjects }).
 *
 *  - Weekly: api/cron/project-promotion picks the open project promoted least
 *    recently (never promoted first, newest first) and sends it, once a week.
 *  - Admin: the Notifications page picks any open project, the message is
 *    written for it, the admin may edit it, sees how many will get it, sends.
 *
 * "Open" is the rule the reinvest dialog uses (openProjects): not closed or
 * completed, a unit price, units left. Every send is a row in
 * project_promotions (migration 021) with what Firebase answered.
 */

export const TITLE_MAX = 100;
export const BODY_MAX = 300;

/** The weekly job runs only where PROMOTION_WEEKLY=on (production), never on its own elsewhere. */
export const WEEKLY_PROMOTION_ON = String(process.env.PROMOTION_WEEKLY || '').toLowerCase() === 'on';
/** When the crontab runs it, for the admin page. Keep in step with the crontab line. */
export const WEEKLY_PROMOTION_WHEN = process.env.PROMOTION_WEEKLY_WHEN || 'Fridays at 10:00 (Dhaka time)';

export class PromotionError extends Error {
    status: number;
    constructor(message: string, status = 400) {
        super(message);
        this.status = status;
    }
}

export type PromoProject = {
    idProjects: number;
    projectName: string;
    unitInvestmentValue: number;
    duration: number;
    tenure: string;
    returnRangeMin: number;
    returnRangeMax: number;
    /** null = no limit. */
    remainingUnits: number | null;
    imageUrl: string | null;
    /** Last promotion that went out, ISO; null when never. */
    lastPromotedAt: string | null;
};

export type PromotionRow = {
    id: number;
    idProjects: number;
    projectName: string;
    source: 'weekly' | 'admin';
    title: string;
    body: string;
    audienceUsers: number;
    devices: number;
    sent: number;
    failed: number;
    removedTokens: number;
    held: number;
    status: 'sending' | 'sent' | 'failed';
    error: string | null;
    createdBy: string | null;
    createdAt: string;
};

const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);

/** "8 months", "1 year". */
export function termText(duration: number, tenure: string): string {
    const unit = String(tenure || 'months').toLowerCase().startsWith('year') ? 'year' : 'month';
    return `${duration} ${unit}${duration === 1 ? '' : 's'}`;
}

/** The message written for a project; the admin may change it before sending. */
export function composePromotion(p: Pick<PromoProject, 'projectName' | 'unitInvestmentValue' | 'duration' | 'tenure' | 'returnRangeMin' | 'returnRangeMax' | 'remainingUnits'>, opts: { weekly?: boolean } = {}) {
    const name = String(p.projectName || 'A new project').trim();
    const min = num(p.returnRangeMin);
    const max = num(p.returnRangeMax);
    const parts: string[] = [];
    if (max > 0) parts.push(`${min > 0 && min !== max ? `${min}–${max}%` : `${max}%`} expected return in ${termText(num(p.duration), p.tenure)}`);
    else if (num(p.duration) > 0) parts.push(`${termText(num(p.duration), p.tenure)} term`);
    parts.push(`৳${Math.round(num(p.unitInvestmentValue)).toLocaleString('en-IN')} per unit`);
    if (p.remainingUnits !== null && p.remainingUnits !== undefined) parts.push(`${p.remainingUnits} unit${p.remainingUnits === 1 ? '' : 's'} left`);
    return {
        title: (opts.weekly ? `Project of the week: ${name}` : `Invest in ${name}`).slice(0, TITLE_MAX),
        body: `${parts.join(' · ')}. Tap to see the project.`.slice(0, BODY_MAX),
    };
}

/** Open projects, with their photo and when each was last promoted. */
export async function promotableProjects(): Promise<PromoProject[]> {
    const open = await openProjects();
    if (!open.length) return [];
    const ids = open.map((p) => p.idProjects);
    const images = await sequelize.query<{ id: number; fileName: string }>(
        `SELECT ref_id AS id, file_name AS fileName FROM files
          WHERE ref_type = 'project-main-image' AND ref_id IN (:ids) ORDER BY id_files`,
        { type: QueryTypes.SELECT, replacements: { ids } },
    );
    const imageOf = new Map<number, string>();
    for (const r of images) if (r.fileName) imageOf.set(num(r.id), String(r.fileName));
    let last: { id: number; at: string }[] = [];
    try {
        last = await sequelize.query<{ id: number; at: string }>(
            `SELECT id_projects AS id, MAX(created_at) AS at FROM project_promotions WHERE status = 'sent' GROUP BY id_projects`,
            { type: QueryTypes.SELECT },
        );
    } catch (e) {
        if (!/project_promotions/.test((e as Error).message)) throw e;
    }
    const lastOf = new Map(last.map((r) => [num(r.id), iso(r.at)]));
    return open.map((p) => ({
        ...p,
        imageUrl: imageOf.has(p.idProjects) ? `${S3_URL}project-main-image/${p.idProjects}/${encodeURIComponent(imageOf.get(p.idProjects) as string)}` : null,
        lastPromotedAt: lastOf.get(p.idProjects) ?? null,
    }));
}

/** The weekly pick: never promoted first (newest first), then the one promoted longest ago. */
export function pickWeekly(projects: PromoProject[]): PromoProject | null {
    if (!projects.length) return null;
    return [...projects].sort((a, b) => {
        if (!a.lastPromotedAt && !b.lastPromotedAt) return b.idProjects - a.idProjects;
        if (!a.lastPromotedAt) return -1;
        if (!b.lastPromotedAt) return 1;
        return a.lastPromotedAt.localeCompare(b.lastPromotedAt);
    })[0];
}

const AUDIENCE_SQL = `FROM app_fcm_tokens t JOIN users u ON u.id_users = t.id_users
                      WHERE u.user_type = 'investor' AND u.status = 'active'`;

/** Who a promotion reaches: active investors with the app, and their devices. */
export async function promotionAudience(): Promise<{ users: number; devices: number; sandbox: { users: number[]; devices: number } | null }> {
    const [row] = await sequelize.query<{ users: number; devices: number }>(
        `SELECT COUNT(DISTINCT t.id_users) AS users, COUNT(*) AS devices ${AUDIENCE_SQL}`,
        { type: QueryTypes.SELECT },
    );
    const allowed = sandboxPushUsers();
    let sandbox: { users: number[]; devices: number } | null = null;
    if (allowed) {
        const users = Array.from(allowed);
        const [s] = users.length
            ? await sequelize.query<{ devices: number }>(`SELECT COUNT(*) AS devices ${AUDIENCE_SQL} AND t.id_users IN (:users)`, { type: QueryTypes.SELECT, replacements: { users } })
            : [{ devices: 0 }];
        sandbox = { users, devices: num(s?.devices) };
    }
    return { users: num(row?.users), devices: num(row?.devices), sandbox };
}

async function audienceTargets() {
    const rows = await sequelize.query<{ token: string; idUsers: number }>(`SELECT t.fcm_token AS token, t.id_users AS idUsers ${AUDIENCE_SQL}`, { type: QueryTypes.SELECT });
    return rows.map((r) => ({ token: String(r.token), idUsers: num(r.idUsers) }));
}

export async function recentPromotions(limit = 10): Promise<PromotionRow[]> {
    let rows: Record<string, unknown>[] = [];
    try {
        rows = await sequelize.query<Record<string, unknown>>(
            `SELECT p.id_project_promotions AS id, p.id_projects AS idProjects, pr.project_name AS projectName, p.source, p.title, p.body,
                    p.audience_users AS audienceUsers, p.devices, p.sent, p.failed, p.removed_tokens AS removedTokens, p.held, p.status, p.error,
                    u.full_name AS createdBy, p.created_at AS createdAt
               FROM project_promotions p
               LEFT JOIN projects pr ON pr.id_projects = p.id_projects
               LEFT JOIN users u ON u.id_users = p.created_by
              ORDER BY p.id_project_promotions DESC
              LIMIT :limit`,
            { type: QueryTypes.SELECT, replacements: { limit } },
        );
    } catch (e) {
        if (/project_promotions/.test((e as Error).message)) return [];
        throw e;
    }
    return rows.map((r) => ({
        id: num(r.id),
        idProjects: num(r.idProjects),
        projectName: String(r.projectName ?? `Project #${r.idProjects}`),
        source: r.source === 'weekly' ? 'weekly' : 'admin',
        title: String(r.title ?? ''),
        body: String(r.body ?? ''),
        audienceUsers: num(r.audienceUsers),
        devices: num(r.devices),
        sent: num(r.sent),
        failed: num(r.failed),
        removedTokens: num(r.removedTokens),
        held: num(r.held),
        status: (r.status as PromotionRow['status']) ?? 'sent',
        error: (r.error as string) ?? null,
        createdBy: (r.createdBy as string) ?? null,
        createdAt: iso(r.createdAt) as string,
    }));
}

/** One promotion at a time in this process: a double click must not send twice. */
const LOCK = '__shathiPromotionLock';
async function exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const g = globalThis as unknown as Record<string, Promise<unknown> | undefined>;
    const before = g[LOCK] ?? Promise.resolve();
    let release: () => void = () => undefined;
    const mine = new Promise<void>((r) => (release = r));
    g[LOCK] = before.then(() => mine);
    await before.catch(() => undefined);
    try {
        return await fn();
    } finally {
        release();
    }
}

/**
 * A test of a promotion on one account's own devices (any account), before it
 * goes to everyone. Not recorded as a promotion, so the weekly rotation and
 * the 10-minute guard are not affected.
 */
export async function sendPromotionTest(args: { idProjects: number; title: string; body: string; idUsers: number }): Promise<PushResult> {
    const project = (await promotableProjects()).find((p) => p.idProjects === args.idProjects);
    if (!project) throw new PromotionError('This project is not open for investment (closed, completed, or no units left).');
    const rows = await sequelize.query<{ token: string; idUsers: number }>(
        'SELECT fcm_token AS token, id_users AS idUsers FROM app_fcm_tokens WHERE id_users = :id',
        { type: QueryTypes.SELECT, replacements: { id: args.idUsers } },
    );
    if (!rows.length) throw new PromotionError(`User ${args.idUsers} has no device with the app signed in, so a test cannot reach them.`);
    const result = await sendPush(
        rows.map((r) => ({ token: String(r.token), idUsers: num(r.idUsers) })),
        { title: args.title, body: args.body, data: { type: 'project', screen: 'project', idProjects: String(project.idProjects) }, imageUrl: project.imageUrl },
    );
    console.log(`[promotion] test of project ${project.idProjects} to user ${args.idUsers}: ${result.sent} sent, ${result.failed} failed, ${result.removed} removed, ${result.held} held`);
    return result;
}

export async function sendPromotion(args: {
    idProjects: number;
    title?: string | null;
    body?: string | null;
    source: 'weekly' | 'admin';
    createdBy: number | null;
}): Promise<{ promotion: PromotionRow; result: PushResult }> {
    return exclusive(async () => {
        const project = (await promotableProjects()).find((p) => p.idProjects === args.idProjects);
        if (!project) throw new PromotionError('This project is not open for investment (closed, completed, or no units left).');

        // A second click, or the weekly job twice in one week, must not send again.
        const [recent] = await sequelize.query<{ n: number }>(
            args.source === 'weekly'
                ? `SELECT COUNT(*) AS n FROM project_promotions WHERE source = 'weekly' AND status IN ('sending', 'sent') AND created_at > NOW() - INTERVAL 6 DAY`
                : `SELECT COUNT(*) AS n FROM project_promotions WHERE id_projects = :id AND status IN ('sending', 'sent') AND created_at > NOW() - INTERVAL 10 MINUTE`,
            { type: QueryTypes.SELECT, replacements: { id: args.idProjects } },
        );
        if (num(recent?.n) > 0) {
            throw new PromotionError(
                args.source === 'weekly' ? 'The weekly promotion has already gone out this week.' : 'This project was promoted a few minutes ago. Wait before sending it again.',
                409,
            );
        }

        const written = composePromotion(project, { weekly: args.source === 'weekly' });
        const title = String(args.title ?? written.title).trim();
        const body = String(args.body ?? written.body).trim();
        if (!title || !body) throw new PromotionError('Write a title and a message.');
        if (title.length > TITLE_MAX) throw new PromotionError(`The title can be at most ${TITLE_MAX} characters.`);
        if (body.length > BODY_MAX) throw new PromotionError(`The message can be at most ${BODY_MAX} characters.`);

        const targets = await audienceTargets();
        const users = new Set(targets.map((t) => t.idUsers)).size;
        if (!targets.length) throw new PromotionError('No investor has the app with notifications on yet, so there is nobody to send it to.');
        // MySQL INSERT through sequelize.query answers [insertId, affectedRows].
        const [insertId] = (await sequelize.query(
            `INSERT INTO project_promotions (id_projects, source, title, body, image_url, audience_users, devices, status, created_by)
             VALUES (:idProjects, :source, :title, :body, :imageUrl, :users, :devices, 'sending', :createdBy)`,
            {
                type: QueryTypes.INSERT,
                replacements: {
                    idProjects: project.idProjects, source: args.source, title, body, imageUrl: project.imageUrl,
                    users, devices: new Set(targets.map((t) => t.token)).size, createdBy: args.createdBy,
                },
            },
        )) as unknown as [number, number];
        const id = num(insertId);
        if (!id) throw new PromotionError('Could not record the promotion.', 500);

        let result: PushResult;
        try {
            result = await sendPush(targets, {
                title,
                body,
                data: { type: 'project', screen: 'project', idProjects: String(project.idProjects) },
                imageUrl: project.imageUrl,
            });
        } catch (error) {
            await sequelize.query(
                `UPDATE project_promotions SET status = 'failed', error = :error, finished_at = NOW() WHERE id_project_promotions = :id`,
                { replacements: { id, error: String((error as Error).message).slice(0, 240) } },
            );
            throw error;
        }
        const reachable = result.devices - result.held;
        const failed = !result.configured || (reachable > 0 && result.sent === 0);
        const error = !result.configured ? 'Push is not configured on this server (no Firebase key).' : result.firstError;
        await sequelize.query(
            `UPDATE project_promotions
                SET sent = :sent, failed = :failed, removed_tokens = :removed, held = :held,
                    status = :status, error = :error, finished_at = NOW()
              WHERE id_project_promotions = :id`,
            { replacements: { id, sent: result.sent, failed: result.failed, removed: result.removed, held: result.held, status: failed ? 'failed' : 'sent', error } },
        );
        console.log(`[promotion] #${id} ${args.source} project ${project.idProjects}: ${result.sent} sent, ${result.failed} failed, ${result.removed} removed, ${result.held} held, of ${result.devices} devices`);
        const [promotion] = (await recentPromotions(20)).filter((p) => p.id === id);
        return { promotion, result };
    });
}
