import type { NextApiRequest, NextApiResponse } from 'next';
import * as formidable from 'formidable';
import fs from 'fs';
import Joi from 'joi';
import { DeleteObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import sequelize from '@/config/db';
import { S3_BUCKET_ACCESS_KEY, S3_BUCKET_NAME, S3_BUCKET_REGION, S3_BUCKET_SECRET_KEY } from '@/config/constants';
import { ProjectInvestmentBooking } from '@/models/__associations';
import { generateNotification } from '@/notifications';
import { requireAdmin, withCors, type AuthContext } from '@/utils/auth';
import BookingStatusEntry from '@/utils/BookingStatusEntry';
import { generateHash } from '@/utils/GenerateHash';
import { CapacityError } from '@/utils/partnerCapacity';
import { ConfirmError, confirmBookingInTx, projectsOfBooking } from '@/utils/confirmBooking';
import { receiptBlocked } from '@/utils/receiptGuard';

/**
 * POST api/bookings/record-payment (multipart) — an admin records a payment
 * that came in outside the app: attaches the receipt and confirms the booking
 * in ONE step (decision 8). Before, that took two: upload the receipt
 * ("proof submitted"), then Confirm payment.
 *
 * Fields as for Confirm payment (bookingId = the booking reference,
 * paymentMethod, paymentDate, paymentAmount, transactionId, collectionDate,
 * collectionLocation, rebalance) plus the file `proofOfPayment` (JPEG, PNG or
 * PDF, at most 10 MB).
 *
 * The same rules as both steps apply: the receipt guard of the upload routes
 * (no receipt on a cancelled, confirmed or expired booking) and every check of
 * the confirmation (utils/confirmBooking.ts). The file is uploaded first; if
 * the confirmation then fails, it is deleted again.
 */

const s3 = new S3Client({ region: S3_BUCKET_REGION, credentials: { accessKeyId: S3_BUCKET_ACCESS_KEY, secretAccessKey: S3_BUCKET_SECRET_KEY } });

const schema = Joi.object({
    bookingId: Joi.string().pattern(/^\d+$/).required().messages({ 'any.required': 'Booking reference is required' }),
    paymentMethod: Joi.string().valid('beftn', 'rtgs', 'npsb', 'cash', 'cheque').required().messages({ 'any.only': 'Payment method must be selected', 'any.required': 'Payment method must be selected' }),
    paymentDate: Joi.date().required().messages({ 'any.required': 'Payment date is required', 'date.base': 'Payment date must be a date' }),
    paymentAmount: Joi.number().greater(1).required().messages({ 'any.required': 'Payment amount is required', 'number.greater': 'Payment amount must be greater than 1' }),
    transactionId: Joi.string().trim().min(1).max(250).required().messages({ 'any.required': 'Transaction ID is required', 'string.empty': 'Transaction ID cannot be empty' }),
    collectionDate: Joi.alternatives().conditional('paymentMethod', {
        is: Joi.valid('cheque', 'cash'),
        then: Joi.string().pattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/).required().messages({
            'any.required': 'Collection date is required when payment method is cheque or cash',
            'string.pattern.base': 'Collection date must be in the format YYYY-MM-DDTHH:mm',
        }),
        otherwise: Joi.string().allow(null, '').optional(),
    }),
    collectionLocation: Joi.alternatives().conditional('paymentMethod', {
        is: Joi.valid('cheque', 'cash'),
        then: Joi.string().required().messages({ 'any.required': 'Collection location is required when payment method is cheque or cash' }),
        otherwise: Joi.string().allow(null, '').optional(),
    }),
    rebalance: Joi.string().valid('true', 'false').optional(),
}).unknown();

const first = (v: string[] | string | undefined) => (Array.isArray(v) ? v[0] : v);

async function handler(req: NextApiRequest, res: NextApiResponse, auth: AuthContext) {
    if (req.method !== 'POST') return res.status(405).json({ success: false, message: 'Method not allowed' });

    let fields: formidable.Fields;
    let files: formidable.Files;
    try {
        [fields, files] = await new formidable.IncomingForm({ maxFileSize: 10 * 1024 * 1024 }).parse(req);
    } catch (err) {
        return res.status(400).json({ success: false, message: (err as Error).message });
    }
    const data = {
        bookingId: first(fields.bookingId),
        paymentMethod: first(fields.paymentMethod),
        paymentDate: first(fields.paymentDate),
        paymentAmount: first(fields.paymentAmount),
        transactionId: first(fields.transactionId),
        collectionDate: first(fields.collectionDate) || null,
        collectionLocation: first(fields.collectionLocation) || null,
        rebalance: first(fields.rebalance),
    };
    const { error, value } = schema.validate(data, { abortEarly: false });
    if (error) return res.status(400).json({ success: false, message: error.details.map((d) => d.message).join('. <br>') });
    const input = value as typeof data & { paymentAmount: number };

    const file = (files.proofOfPayment as formidable.File[] | undefined)?.[0];
    if (!file) return res.status(400).json({ success: false, message: 'Attach the receipt' });
    if (!['image/jpeg', 'image/png', 'application/pdf'].includes(String(file.mimetype))) {
        return res.status(400).json({ success: false, message: `Invalid file type: ${file.mimetype}. Only JPEG, PNG and PDF files are allowed.` });
    }

    const projectIds = await projectsOfBooking(input.bookingId!);
    if (!projectIds) return res.status(404).json({ success: false, message: 'Booking not found' });

    // Refuse before uploading anything when the booking cannot take a receipt.
    const before = await ProjectInvestmentBooking.findOne({ where: { bookingId: input.bookingId } });
    const blocked = before ? receiptBlocked(before as any) : null;
    if (blocked) return res.status(409).json({ success: false, ...blocked });

    const ext = String(file.originalFilename ?? '').split('.').pop() || (file.mimetype === 'application/pdf' ? 'pdf' : 'jpg');
    const fileName = `${generateHash(Date.now() + String(input.bookingId) + String(file.originalFilename ?? ''))}.${ext}`;
    const key = `proof-of-payment/${fileName}`;
    try {
        // No public ACL: receipts are read through api/files/proof-of-payment, which checks access.
        await new Upload({ client: s3, params: { Bucket: S3_BUCKET_NAME, Key: key, ContentType: file.mimetype!, Body: fs.createReadStream(file.filepath) } as any }).done();
    } catch (err) {
        return res.status(400).json({ success: false, message: (err as Error).message });
    }

    const transaction = await sequelize.transaction();
    let committed = false;
    try {
        const { booking, investor, moves } = await confirmBookingInTx({
            bookingRef: input.bookingId!,
            projectIds,
            payment: {
                method: input.paymentMethod!,
                date: input.paymentDate!,
                amount: Number(input.paymentAmount),
                transactionId: input.transactionId!,
                collectionDate: input.collectionDate,
                collectionLocation: input.collectionLocation,
            },
            rebalance: input.rebalance === 'true',
            actorId: auth.idUsers,
            transaction,
            beforeConfirm: async (locked) => {
                // Re-checked under the row lock: it may have changed while the file uploaded.
                const late = receiptBlocked(locked);
                if (late) throw new ConfirmError(late.message, 409, late.code);
                locked.proofOfPayment = fileName;
                await BookingStatusEntry('proof_of_payment_uploaded', locked.idProjectInvestmentBookings, auth.idUsers, 'Receipt recorded by an admin together with the payment', transaction);
            },
        });
        await transaction.commit();
        committed = true;
        try {
            if (investor) await generateNotification('booking_active', { fullName: investor.fullName, bookingId: booking.bookingId }, investor);
        } catch (notifyError) {
            console.error('Payment recorded, but its notification failed:', (notifyError as Error).message);
        }
        return res.status(200).json({ success: true, data: booking, message: 'Payment recorded and booking confirmed', moves });
    } catch (err) {
        if (committed) return res.status(200).json({ success: true, message: 'Payment recorded and booking confirmed' });
        await transaction.rollback().catch(() => undefined);
        // Nothing points at the uploaded file now: remove it.
        await s3.send(new DeleteObjectCommand({ Bucket: S3_BUCKET_NAME, Key: key })).catch(() => undefined);
        if (err instanceof CapacityError || err instanceof ConfirmError) {
            return res.status(err.status).json({ success: false, code: err.code, message: err.message, details: err.details });
        }
        return res.status(400).json({ success: false, message: (err as Error).message });
    }
}

export const config = { api: { bodyParser: false } };

export default withCors(requireAdmin(handler));
