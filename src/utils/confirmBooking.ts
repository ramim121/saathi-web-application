import { Op, type Transaction } from 'sequelize';
import { Project, ProjectInvestmentBooking, ProjectInvestor, User } from '@/models/__associations';
import BookingStatusEntry from '@/utils/BookingStatusEntry';
import { lockProjects, settleLinePartners, unitsUsed, type PartnerMove } from '@/utils/partnerCapacity';
import { transitionLine } from '@/utils/lifecycle';

/**
 * Confirming a booking's payment, shared by PUT api/bookings/confirm (a
 * receipt already under review) and POST api/bookings/record-payment (an admin
 * attaches the receipt and confirms in one step). One copy of the rules:
 *
 *   - the booking row is locked, then its projects, before any plain read
 *     (under REPEATABLE READ an earlier plain read would fix a stale snapshot);
 *   - not cancelled, not already confirmed; a reinvestment's amount is the
 *     whole booking;
 *   - each booked line must fit: paid units plus OTHER bookings' live holds
 *     (a booking within its payment window always fits), the per-investor
 *     limit, and each partner's room (settleLinePartners, which can move
 *     units to partners with room when `rebalance` is set);
 *   - lines become confirmed through transitionLine; the booking history
 *     gets "confirmed".
 *
 * Runs inside the caller's transaction; the caller commits and notifies.
 */

export class ConfirmError extends Error {
    status: number;
    code?: string;
    details?: unknown;
    constructor(message: string, status = 400, code?: string, details?: unknown) {
        super(message);
        this.status = status;
        this.code = code;
        this.details = details;
    }
}

export type PaymentInput = {
    method: string;
    date: string | Date;
    amount: number;
    transactionId: string;
    collectionDate?: string | null;
    collectionLocation?: string | null;
};

/** The booking's project ids, read OUTSIDE the transaction so their locks can come first inside it. */
export async function projectsOfBooking(bookingRef: string): Promise<number[] | null> {
    const found = await ProjectInvestmentBooking.findOne({ where: { bookingId: bookingRef }, attributes: ['idProjectInvestmentBookings'] });
    if (!found) return null;
    const lines = await ProjectInvestor.findAll({ where: { idProjectInvestmentBookings: found.idProjectInvestmentBookings! }, attributes: ['idProjects'] });
    return lines.map((l) => Number(l.idProjects));
}

export async function confirmBookingInTx(args: {
    bookingRef: string;
    projectIds: number[];
    payment: PaymentInput;
    rebalance: boolean;
    actorId: number;
    transaction: Transaction;
    /** Runs after the booking is locked and checked, before the payment is written (record-payment attaches the receipt here). */
    beforeConfirm?: (booking: any) => Promise<void>;
}) {
    const { bookingRef, payment, rebalance, actorId, transaction } = args;
    const booking = (await ProjectInvestmentBooking.findOne({ where: { bookingId: bookingRef }, transaction, lock: transaction.LOCK.UPDATE })) as any;
    if (!booking) throw new ConfirmError('Booking not found', 404);
    await lockProjects(args.projectIds, transaction);

    // A reinvestment's amount is the whole booking: what was carried over
    // from the matured investment plus the top-up received. Typing only the
    // top-up here would understate the investment.
    const reinvested = Number(booking.reinvestedAmount) || 0;
    if (booking.bookingType === 'reinvestment' && Number(payment.amount) + 0.004 < reinvested) {
        throw new ConfirmError(`This is a reinvestment: enter the whole booking amount, BDT ${reinvested.toLocaleString('en-IN')} carried over plus the top-up received, not the top-up alone.`);
    }
    // Two admins pressing confirm, or a cancelled booking, must not pass.
    if (booking.cancelled === 'yes') throw new ConfirmError('This booking is cancelled.');
    if (booking.paymentConfirmationStatus === 'confirmed') throw new ConfirmError('This booking is already confirmed.');

    if (args.beforeConfirm) await args.beforeConfirm(booking);

    const investor = await User.findOne({ where: { idUsers: booking.idUsers }, transaction });

    const cashOrCheque = payment.method === 'cheque' || payment.method === 'cash';
    booking.paymentMethod = payment.method;
    booking.paymentDate = payment.date;
    booking.paymentAmount = payment.amount;
    booking.transactionId = payment.transactionId;
    booking.paymentConfirmationStatus = 'confirmed';
    booking.collectionRequired = cashOrCheque ? 'yes' : 'no';
    // A cheque or cash collection already marked "collected" stays collected:
    // confirming used to reset it to "pending", so a cheque picked up before
    // the funds cleared showed as still to collect after confirmation.
    booking.collectionStatus = cashOrCheque ? (booking.collectionStatus === 'collected' ? 'collected' : 'pending') : null;
    const collectionDateTime = cashOrCheque && payment.collectionDate ? new Date(payment.collectionDate) : null;
    if (collectionDateTime) {
        collectionDateTime.setHours(collectionDateTime.getHours() + 12);
        booking.collectionDate = collectionDateTime.toISOString().replace('T', ' ').substring(0, 19);
    } else {
        booking.collectionDate = null;
    }
    booking.collectionLocation = cashOrCheque ? payment.collectionLocation : null;
    await booking.save({ transaction });

    const lines = await ProjectInvestor.findAll({ where: { idProjectInvestmentBookings: booking.idProjectInvestmentBookings }, transaction });
    const moves: PartnerMove[] = [];
    // Units of this booking confirmed so far in this loop, per project.
    const confirmedHere = new Map<number, number>();

    for (const line of lines) {
        // Only lines still waiting: one already cancelled stays cancelled.
        if (line.investmentStatus !== 'booked') continue;
        const project = await Project.findOne({
            where: { idProjects: line.idProjects },
            attributes: ['totalAvailableUnits', 'investorUnitCapacity', 'projectName'],
            transaction,
        });

        // Paid units plus the live holds of OTHER bookings: a booking within
        // its payment window always fits (its units were held for it); one
        // past its deadline needs genuinely free room.
        const idProjects = Number(line.idProjects);
        if (project && Number(project.totalAvailableUnits) !== 0) {
            const others = await unitsUsed({ idProjects, excludeBooking: booking.idProjectInvestmentBookings }, transaction);
            const total = Number(project.totalAvailableUnits);
            const mine = (confirmedHere.get(idProjects) ?? 0) + Number(line.unitPurchased);
            if (others + mine > total) {
                throw new ConfirmError(
                    `Total available units exceeded: ${project.projectName} has ${Math.max(0, total - others - (confirmedHere.get(idProjects) ?? 0))} unit(s) free for this booking (paid units and other bookings' holds count), and it needs ${Number(line.unitPurchased)}.`,
                    400,
                    'PROJECT_CAPACITY',
                );
            }
        }

        // Units this investor has PAID for in the project right now, apart
        // from this line: only confirmed lines (finished cycles, cancelled and
        // rolled-over lines do not count). 0 or NULL means no limit.
        const activeUnits = await ProjectInvestor.sum('unitPurchased', {
            where: {
                idUsers: line.idUsers,
                idProjects: line.idProjects,
                investmentStatus: 'confirmed',
                idProjectInvestors: { [Op.not]: line.idProjectInvestors },
            },
            transaction,
        });
        const investorCap = Number(project?.investorUnitCapacity) || 0;
        if (project && investorCap > 0) {
            const held = Number(activeUnits) || 0;
            const adding = Number(line.unitPurchased);
            if (held + adding > investorCap) {
                throw new ConfirmError(`Investor unit capacity exceeded: this investor holds ${held} active unit(s) in ${project.projectName}, and ${adding} more would pass the limit of ${investorCap} per investor.`);
            }
        }

        const moved = await settleLinePartners(
            {
                idProjectInvestors: line.idProjectInvestors!,
                idProjects,
                unitPurchased: Number(line.unitPurchased),
                idProjectInvestmentBookings: booking.idProjectInvestmentBookings,
            },
            project?.projectName ?? 'This project',
            rebalance,
            transaction,
        );
        if (moved) moves.push(...moved);

        await transitionLine(line.idProjectInvestors!, 'confirmed', actorId, transaction, { remarks: 'Payment confirmed' });
        confirmedHere.set(idProjects, (confirmedHere.get(idProjects) ?? 0) + Number(line.unitPurchased));
    }

    await BookingStatusEntry(
        'confirmed',
        booking.idProjectInvestmentBookings,
        actorId,
        moves.length ? moves.map((m) => `${m.units} unit(s) moved from ${m.from} to ${m.to}`).join('; ').slice(0, 250) : '',
        transaction,
    );
    return { booking, investor, moves };
}
