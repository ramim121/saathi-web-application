import type { NextApiRequest, NextApiResponse } from 'next';
import Joi from 'joi';
import sequelize from '@/config/db';
import { ProjectInvestmentBooking, ProjectInvestor } from '@/models/__associations';
import { requireAdmin, withCors, type AuthContext } from '@/utils/auth';
import { TransitionError, transitionLine } from '@/utils/lifecycle';

/**
 * PUT api/bookings/mark-paid-out — a matured line was paid out to the investor
 * (problem P7: nothing could set `withdrawn`, so payout-due lines never left
 * the payout queue unless they were reinvested).
 *
 *   { idProjectInvestors, paidOn: 'YYYY-MM-DD', amount, reference }
 *
 * Payout due or payout requested → Paid out (`withdrawn`), with the date, the
 * amount sent and the bank reference stored on the line (migration 018) and
 * in its history. The booking must be confirmed and not cancelled.
 */

const schema = Joi.object({
    idProjectInvestors: Joi.number().integer().positive().required(),
    paidOn: Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/).required().messages({ 'string.pattern.base': 'Enter the payout date', 'any.required': 'Enter the payout date' }),
    amount: Joi.number().greater(0).max(1_000_000_000).required().messages({ 'number.greater': 'Enter the amount paid', 'any.required': 'Enter the amount paid' }),
    reference: Joi.string().trim().min(2).max(100).required().messages({ 'any.required': 'Enter the bank or transaction reference', 'string.empty': 'Enter the bank or transaction reference', 'string.min': 'Enter the bank or transaction reference' }),
});

async function handler(req: NextApiRequest, res: NextApiResponse, auth: AuthContext) {
    if (req.method !== 'PUT') return res.status(405).json({ success: false, message: 'Method not allowed' });
    const { error, value } = schema.validate(req.body ?? {}, { abortEarly: false });
    if (error) return res.status(400).json({ success: false, message: error.details.map((d) => d.message).join('. <br>') });
    const input = value as { idProjectInvestors: number; paidOn: string; amount: number; reference: string };

    // Not in the future (Dhaka date), not absurdly old.
    const todayDhaka = new Date(Date.now() + 6 * 3600 * 1000).toISOString().slice(0, 10);
    if (input.paidOn > todayDhaka) return res.status(400).json({ success: false, message: 'The payout date cannot be in the future.' });
    if (input.paidOn < '2020-01-01') return res.status(400).json({ success: false, message: 'Check the payout date.' });

    const transaction = await sequelize.transaction();
    try {
        const current = await ProjectInvestor.findByPk(input.idProjectInvestors, { include: [ProjectInvestmentBooking], transaction });
        if (!current) {
            await transaction.rollback();
            return res.status(404).json({ success: false, message: 'Investment not found' });
        }
        const booking = (current as any).ProjectInvestmentBooking;
        if (!booking || booking.cancelled === 'yes' || booking.paymentConfirmationStatus !== 'confirmed') {
            await transaction.rollback();
            return res.status(409).json({ success: false, code: 'BOOKING_NOT_CONFIRMED', message: 'Only an investment in a confirmed booking can be paid out.' });
        }
        const amount = Math.round(input.amount * 100) / 100;
        const { line } = await transitionLine(input.idProjectInvestors, 'withdrawn', auth.idUsers, transaction, {
            set: { paidOutAt: input.paidOn, paidOutAmount: amount, paidOutReference: input.reference },
            remarks: `Paid out BDT ${amount.toLocaleString('en-IN')} on ${input.paidOn}, reference ${input.reference}`,
        });
        await transaction.commit();
        return res.status(200).json({ success: true, message: 'Marked paid out', data: line });
    } catch (err) {
        await transaction.rollback().catch(() => undefined);
        if (err instanceof TransitionError) {
            return res.status(err.status).json({
                success: false,
                code: err.code,
                message: err.code === 'INVALID_TRANSITION' ? `${err.message} Only a payout-due or payout-requested investment can be marked paid out.` : err.message,
            });
        }
        return res.status(400).json({ success: false, message: (err as Error).message });
    }
}

export default withCors(requireAdmin(handler));
