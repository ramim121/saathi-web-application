import type admin from 'firebase-admin';
import { Op } from 'sequelize';
import AppFcmToken from '@/models/AppFcmToken';
import { messaging } from '@/config/fcm';
import { allowDevicePush } from '@/utils/notifySandbox';

/**
 * Push to app devices, one place for every sender (booking messages, project
 * promotions).
 *
 *  - Each device gets the message once, however many times its token is
 *    listed. (Booking messages used to queue one push per device of the
 *    investor, and each of those went to all of their devices: someone with
 *    eight tokens got eight copies.)
 *  - Sent in batches of 500 (Firebase's limit) and awaited, so the result is
 *    real: how many Firebase accepted, how many failed and why.
 *  - Tokens Firebase says are gone (app removed, token replaced) are deleted
 *    at once.
 *  - iPhone: sound and high priority. Android: the app's channel. An image is
 *    shown where the phone supports it.
 *  - `data` travels with the push, so the app can open the right screen when
 *    it is tapped (for example { type: 'project', idProjects: '48' }). Values
 *    must be strings.
 *  - On staging (NOTIFY_ALLOWLIST) only the devices of accounts listed as
 *    `user:<id>` receive anything (utils/notifySandbox.ts).
 */

export type PushMessage = {
    title: string;
    body: string;
    data?: Record<string, string>;
    imageUrl?: string | null;
};

export type PushTarget = { token: string; idUsers: number };

export type PushResult = {
    /** Distinct devices targeted. */
    devices: number;
    sent: number;
    failed: number;
    /** Dead tokens deleted. */
    removed: number;
    /** Held back by the staging sandbox. */
    held: number;
    /** False when no Firebase key is configured: nothing was sent. */
    configured: boolean;
    /** The first failure that was not a dead token, for the log. */
    firstError: string | null;
};

const BATCH = 500;
const DEAD = new Set(['messaging/invalid-registration-token', 'messaging/registration-token-not-registered']);
const CHANNEL = 'saathi-app-001';

/** Firebase data values must be strings. */
function cleanData(data: Record<string, unknown> | undefined): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(data ?? {})) {
        if (v === undefined || v === null) continue;
        out[k] = String(v);
    }
    return out;
}

export async function sendPush(targets: PushTarget[], message: PushMessage): Promise<PushResult> {
    // One entry per device; the last account named for a token wins (a token belongs to one account).
    const unique = new Map<string, PushTarget>();
    for (const t of targets) if (t?.token) unique.set(t.token, t);
    const result: PushResult = { devices: unique.size, sent: 0, failed: 0, removed: 0, held: 0, configured: true, firstError: null };

    const allowed: string[] = [];
    unique.forEach((t) => {
        if (allowDevicePush(t.token, t.idUsers)) allowed.push(t.token);
        else result.held += 1;
    });
    if (!allowed.length) return result;

    const fcm = messaging();
    if (!fcm) return { ...result, configured: false };

    const image = message.imageUrl || undefined;
    const base: Omit<admin.messaging.MulticastMessage, 'tokens'> = {
        notification: { title: message.title, body: message.body, ...(image ? { imageUrl: image } : {}) },
        data: cleanData(message.data),
        android: {
            priority: 'high',
            notification: { channelId: CHANNEL, icon: '@mipmap/ic_launcher', sound: 'default', ...(image ? { imageUrl: image } : {}) },
        },
        apns: {
            headers: { 'apns-priority': '10' },
            payload: { aps: { sound: 'default' } },
            ...(image ? { fcmOptions: { imageUrl: image } } : {}),
        },
    };

    const dead: string[] = [];
    for (let i = 0; i < allowed.length; i += BATCH) {
        const tokens = allowed.slice(i, i + BATCH);
        try {
            const answer = await fcm.sendEachForMulticast({ ...base, tokens });
            answer.responses.forEach((r, j) => {
                if (r.success) {
                    result.sent += 1;
                    return;
                }
                result.failed += 1;
                const code = r.error?.code ?? 'unknown';
                if (DEAD.has(code)) dead.push(tokens[j]);
                else if (!result.firstError) result.firstError = `${code}: ${r.error?.message ?? ''}`.slice(0, 240);
            });
        } catch (error) {
            // The whole batch failed (network, bad key): count it, keep going.
            result.failed += tokens.length;
            if (!result.firstError) result.firstError = String((error as Error).message || error).slice(0, 240);
        }
    }

    if (dead.length) {
        result.removed = await AppFcmToken.destroy({ where: { fcmToken: { [Op.in]: dead } } });
    }
    if (result.firstError) console.error(`[push] ${result.failed} of ${allowed.length} failed (first: ${result.firstError})`);
    return result;
}

/** One account's devices. */
export async function pushToUser(idUsers: number, message: PushMessage): Promise<PushResult> {
    const rows = (await AppFcmToken.findAll({ where: { idUsers }, attributes: ['fcmToken', 'idUsers'] })) as any[];
    return sendPush(rows.map((r) => ({ token: String(r.fcmToken), idUsers: Number(r.idUsers) })), message);
}
