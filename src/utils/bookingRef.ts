import type { Transaction } from 'sequelize';
import { ProjectInvestmentBooking } from '@/models/__associations';

/**
 * Booking references (`booking_id`, e.g. "000204") are MAX + 1. The routes that
 * make bookings lock the booking's PROJECTS, so two bookings in different
 * projects at the same moment could read the same maximum and get the same
 * reference (problem P15).
 *
 * Migration 018 makes `booking_id` unique, so the second insert fails. This
 * tries the next number instead of failing the booking. It does not re-read
 * the maximum: inside the transaction that read would return the same stale
 * snapshot. A duplicate-key error rolls back only the failed INSERT in MySQL,
 * so the transaction carries on.
 */

const MAX_TRIES = 5;

export function isDuplicateBookingRef(err: unknown): boolean {
    const e = err as { name?: string; message?: string; original?: { code?: string; sqlMessage?: string }; fields?: Record<string, unknown> };
    if (!e) return false;
    const text = `${e.message ?? ''} ${e.original?.sqlMessage ?? ''}`;
    const duplicate = e.name === 'SequelizeUniqueConstraintError' || e.original?.code === 'ER_DUP_ENTRY';
    return duplicate && (/uq_booking_ref|booking_id/.test(text) || Boolean(e.fields && 'booking_id' in e.fields));
}

const pad = (n: number) => String(n).padStart(6, '0');

/** The next reference after the current maximum (as read in this transaction). */
export async function nextBookingRef(transaction?: Transaction): Promise<string> {
    const max = await (ProjectInvestmentBooking as any).max('bookingId', { transaction });
    return pad(max ? parseInt(String(max), 10) + 1 : 1);
}

/**
 * Runs `create(ref)` with the next reference, moving on to the following
 * number when another booking took it first. Returns what `create` returned
 * and the reference it used.
 */
export async function createWithBookingRef<T>(
    transaction: Transaction,
    create: (ref: string) => Promise<T>,
): Promise<{ ref: string; result: T }> {
    let n = parseInt(await nextBookingRef(transaction), 10);
    for (let attempt = 1; ; attempt++) {
        const ref = pad(n);
        try {
            return { ref, result: await create(ref) };
        } catch (err) {
            if (!isDuplicateBookingRef(err) || attempt >= MAX_TRIES) throw err;
            n += 1;
        }
    }
}
