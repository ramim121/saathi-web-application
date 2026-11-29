import { NextApiRequest, NextApiResponse } from 'next';
import Joi from 'joi';
import jwt from 'jsonwebtoken';
import { JWT_SECRET } from '@/config/constants';
import JWTPayload from '@/types/JWTPayload';
import { generateNotification } from '@/notifications';
import sequelize from '@/config/db';
import { CapacityError } from '@/utils/partnerCapacity';
import { ConfirmError, confirmBookingInTx, projectsOfBooking } from '@/utils/confirmBooking';
const schema = Joi.object({
    bookingId: Joi.number().required().messages({
        'any.required': 'Booking ID is required',
        'number.base': 'Booking ID must be a number',
    }),
    paymentMethod: Joi.object({
        value: Joi.string().required().messages({
            'string.empty': 'Payment method cannot be empty',
            'any.required': 'Payment method must be selected',
        }),
        label: Joi.any()
    }).required(),
    paymentDate: Joi.date().required().messages({
        'any.required': 'Payment date is required',
        'date.base': 'Payment date must be a date',
    }),
    paymentAmount: Joi.number().required().greater(1).messages({
        'any.required': 'Payment amount is required',
        'number.base': 'Payment amount must be a number',
        'number.greater': 'Payment amount must be greater than 1',
    }),
    transactionId: Joi.string().required().not().empty().messages({
        'any.required': 'Transaction ID is required',
        'string.base': 'Transaction ID must be a string',
        'string.empty': 'Transaction ID cannot be empty',
    }),
    collectionDate: Joi.alternatives().conditional('paymentMethod.value', {
        is: Joi.valid('cheque', 'cash'),
        then: Joi.string()
            .pattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/)
            .required()
            .messages({
                "any.required": "Collection date is required when payment method is cheque or cash",
                "string.pattern.base": "Collection date must be in the format YYYY-MM-DDTHH:mm",
            }),
        otherwise: Joi.string().optional().allow(null, ''),
    }),
    collectionLocation: Joi.alternatives().conditional('paymentMethod.value', {
        is: Joi.valid('cheque', 'cash'),
        then: Joi.string().required().messages({
            "any.required": "Collection location is required when payment method is cheque or cash",
            "string.base": "Collection location is required",
        }),
        otherwise: Joi.string().optional().allow(null, '')
    }),
    idUserBanks: Joi.alternatives().conditional('paymentMethod.value', {
        is: Joi.valid('npsb', 'rtgs', 'beftn'),
        then: Joi.string().required().messages({
            "any.required": "User bank ID is required when payment method is npsb, rtgs, or beftn",
            "string.base": "User bank ID is required",
        }),
        otherwise: Joi.string().optional().allow(null, '')
    })
}).unknown();

export default async function handler(
    req: NextApiRequest,
    res: NextApiResponse
): Promise<void> {
    if (req.method === 'PUT') {
        let tokenData = req.headers.authorization;
        let token = tokenData?.split(' ')[1];

        if (!token || jwt.verify(token, JWT_SECRET) === null) {
            res.status(401).json({ success: false, message: 'Invalid token' });
            return;
        }

        let userInfo = jwt.decode(token) as JWTPayload;
        if (userInfo.userType !== 'admin') {
            res.status(403).json({ success: false, message: 'Access denied' });
            return;
        }

        const { bookingId, paymentMethod, paymentDate, paymentAmount, transactionId, collectionDate, collectionLocation, idUserBanks } = req.body;
        // Set when the admin accepted moving units off a partner who is full.
        const rebalance = req.body.rebalance === true;

        const options = {
            abortEarly: false,
        };

        const { error } = schema.validate({ bookingId, paymentMethod, paymentDate, paymentAmount, transactionId, collectionDate, collectionLocation, idUserBanks: String(idUserBanks) }, options);
        if (error) {
            let errorMessage: string[] = [];

            error.details.forEach((e) => {
                errorMessage.push(e.message);
            });
            return res.status(400).json({ success: false, message: errorMessage.join(". <br>") });
        }

        // The projects, read before the transaction so their locks come first
        // inside it (see utils/confirmBooking.ts).
        const projectIds = await projectsOfBooking(bookingId);
        if (!projectIds) {
            return res.status(404).json({ success: false, message: 'Booking not found' });
        }

        const transaction = await sequelize.transaction();
        let committed = false;
        try {
            const { booking, investor, moves } = await confirmBookingInTx({
                bookingRef: bookingId,
                projectIds,
                payment: { method: paymentMethod.value, date: paymentDate, amount: paymentAmount, transactionId, collectionDate, collectionLocation },
                rebalance,
                actorId: userInfo.idUsers,
                transaction,
            });
            await transaction.commit();
            committed = true;

            // After the commit, so an investor is never told about a booking that rolled back.
            try {
                if (investor) await generateNotification('booking_active', { fullName: investor.fullName, bookingId: booking.bookingId }, investor);
            } catch (notifyError) {
                console.error('Booking confirmed, but its notification failed:', (notifyError as Error).message);
            }

            return res.status(200).json({ success: true, data: booking, message: 'Booking confirmed successfully', moves });
        } catch (err) {
            if (committed) return res.status(200).json({ success: true, message: 'Booking confirmed successfully' });
            await transaction.rollback().catch(() => undefined);
            if (err instanceof CapacityError || err instanceof ConfirmError) {
                return res.status(err.status).json({ success: false, code: err.code, message: err.message, details: err.details });
            }
            return res.status(400).json({ success: false, message: (err as Error).message });
        }
    } else {
        res.status(405).json({ success: false, message: 'Method not allowed' });
    }
}
