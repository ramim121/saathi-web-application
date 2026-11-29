import type { NextApiRequest, NextApiResponse } from 'next';
import Joi from 'joi';
import sequelize from '@/config/db';
import { ProjectInvestmentBooking, ProjectInvestor } from '@/models/__associations';
import { requireAdmin, withCors, type AuthContext } from '@/utils/auth';
import { TransitionError, transitionLine } from '@/utils/lifecycle';

/**
 * PUT api/bookings/investment_status_change — record a matured line's actual
 * profit and mark it payout due (the admin's "Mark ready for withdrawal").
 *
 *   { idProjectInvestors, actualProfitAmount, actualProfitPercentage, investmentStatus? }
 *
 * This is the only change it makes (problem P3). It used to set ANY status
 * the request sent (an unpaid line could be made "confirmed" past every
 * confirmation check), always wrote "ready_for_withdrawal" in the history
 * whatever it had set, read the line without a lock, and notified before its
 * transaction committed. Now:
 *   - Active (confirmed) → Payout due (ready_for_withdrawal), with the profit;
 *   - on a line already payout due or payout requested, it corrects the
 *     recorded profit and leaves the status alone;
 *   - `investmentStatus`, if sent, must be "ready_for_withdrawal";
 *   - the booking must be confirmed and not cancelled;
 *   - the line is locked, and its history records what actually changed.
 * Cancelling is the cancel route's job.
 */

const schema = Joi.object({
    idProjectInvestors: Joi.number().integer().positive().required(),
    investmentStatus: Joi.string().valid('ready_for_withdrawal').optional().messages({
        'any.only': 'This action only marks an investment payout due. Use Cancel or Reinvest for anything else.',
    }),
    actualProfitAmount: Joi.number().min(0).required().messages({ 'any.required': 'Enter the actual profit amount', 'number.min': 'Profit cannot be negative' }),
    actualProfitPercentage: Joi.number().min(0).allow(null).required().messages({ 'any.required': 'Enter the actual profit percentage' }),
}).unknown();

const fmt = (n: number) => Math.round(n).toLocaleString('en-IN');

async function handler(req: NextApiRequest, res: NextApiResponse, auth: AuthContext) {
    if (req.method !== 'PUT') return res.status(405).json({ success: false, message: 'Method not allowed' });
    const { error, value } = schema.validate(req.body ?? {}, { abortEarly: false });
    if (error) return res.status(400).json({ success: false, message: error.details.map((d) => d.message).join('. <br>') });
    const input = value as { idProjectInvestors: number; actualProfitAmount: number; actualProfitPercentage: number | null };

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
            return res.status(409).json({ success: false, code: 'BOOKING_NOT_CONFIRMED', message: 'Only an investment in a confirmed, active booking can be marked payout due.' });
        }

        const from = String(current.investmentStatus);
        // Payout due or requested: correct the profit, keep the status.
        const to = from === 'request_withdrawal' ? 'request_withdrawal' : 'ready_for_withdrawal';
        const profit = `actual profit BDT ${fmt(input.actualProfitAmount)}${input.actualProfitPercentage !== null ? ` (${input.actualProfitPercentage}%)` : ''}`;
        const { line, changed } = await transitionLine(input.idProjectInvestors, to, auth.idUsers, transaction, {
            set: { actualProfitAmount: input.actualProfitAmount, actualProfitPercentage: input.actualProfitPercentage },
            historyStatus: from === 'confirmed' ? 'ready_for_withdrawal' : 'profit_updated',
            remarks: from === 'confirmed' ? `Marked payout due, ${profit}` : `Recorded profit corrected: ${profit}`,
        });
        await transaction.commit();
        return res.status(200).json({
            success: true,
            message: changed ? 'Investment marked payout due' : 'Recorded profit updated',
            data: line,
        });
    } catch (err) {
        await transaction.rollback().catch(() => undefined);
        if (err instanceof TransitionError) return res.status(err.status).json({ success: false, code: err.code, message: err.message });
        return res.status(400).json({ success: false, message: (err as Error).message });
    }
}

export default withCors(requireAdmin(handler));
