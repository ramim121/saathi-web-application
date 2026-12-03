import type { NextApiRequest, NextApiResponse } from 'next';
import * as formidable from 'formidable';
import fs from 'fs';
import Joi from 'joi';
import { DeleteObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import sequelize from '@/config/db';
import { S3_BUCKET_ACCESS_KEY, S3_BUCKET_NAME, S3_BUCKET_REGION, S3_BUCKET_SECRET_KEY } from '@/config/constants';
import { InvestorBalanceEntry, Project, ProjectInvestmentBooking, ProjectInvestor, ProjectPartnerInvestor, User } from '@/models/__associations';
import { requireAdmin, withCors, type AuthContext } from '@/utils/auth';
import BookingStatusEntry from '@/utils/BookingStatusEntry';
import ProjectInvestorStatusEntry from '@/utils/ProjectInvestorStatusEntry';
import { generateNotification } from '@/notifications';
import { generateHash } from '@/utils/GenerateHash';
import { addTerm, MAX_REINVEST_LINES, planReinvestment, REINVEST_MODES, type ReinvestMode } from '@/utils/reinvestment';
import { balanceOf, loadReinvestSource } from '@/utils/reinvestmentServer';
import { createWithBookingRef } from '@/utils/bookingRef';
import { planReinvestAllocation, type AllocationPlan, type CapacityRaise, type NewPartner } from '@/utils/reinvestAllocation';
import { lockProjects } from '@/utils/partnerCapacity';
import { transitionLine } from '@/utils/lifecycle';
import { ConfirmError, confirmBookingInTx } from '@/utils/confirmBooking';

/**
 * POST: reinvest a matured investment line into a new booking on the
 * investor's account (the arithmetic and the three modes are in
 * src/utils/reinvestment.ts).
 *
 * The new booking can put the money into one or more projects (`lines`, one
 * per project, like an investor's booking in the app). Each line's units are
 * split round robin across that project's partners (planReinvestAllocation),
 * with any capacity raises or new partners the admin set saved with it.
 *
 * - No top-up: the booking is confirmed at once and starts on `startDate`.
 *   No new money moved, so the matured booking's receipt stands for it.
 * - Top-up: recorded together with the investor's receipt (multipart file
 *   `proofOfPayment` + `topUpPayment`), whose amount must equal the top-up.
 *   The booking is confirmed at once through the same rules as Record payment
 *   (utils/confirmBooking.ts) and starts on the top-up's payment date. The
 *   carried-over part is evidenced by the matured booking it came from
 *   (idSourceProjectInvestors); the booking's receipt is the top-up's.
 * - Money not reinvested (profit in capital-only, what is not placed) is
 *   recorded in the investor's balance (investor_balance_entries).
 *
 * Body: JSON, or multipart with the JSON in a `payload` field (needed to send
 * the receipt). The single-project shape the dialog sent before (idProjects,
 * units, raises, newPartners) is still accepted.
 *
 * Everything is one transaction; the receipt is uploaded first and deleted if
 * the reinvestment fails. The investor is notified after it commits.
 */

export const config = { api: { bodyParser: false } };

const s3 = new S3Client({ region: S3_BUCKET_REGION, credentials: { accessKeyId: S3_BUCKET_ACCESS_KEY, secretAccessKey: S3_BUCKET_SECRET_KEY } });
const RECEIPT_TYPES = ['image/jpeg', 'image/png', 'application/pdf'];
const MAX_JSON_BYTES = 256 * 1024;

const raisesSchema = Joi.array()
    .items(Joi.object({ idProjectPartners: Joi.number().integer().positive().required(), capacity: Joi.number().integer().min(0).max(1000000).required() }))
    .max(100)
    .default([]);
const newPartnersSchema = Joi.array()
    .items(Joi.object({ idUsers: Joi.number().integer().positive().required(), capacity: Joi.number().integer().min(1).max(1000000).required() }))
    .max(20)
    .default([]);

const lineSchema = Joi.object({
    idProjects: Joi.number().integer().positive().required().messages({ 'any.required': 'Choose a project for each line' }),
    units: Joi.number().integer().min(1).max(100000).required().messages({ 'number.min': 'Give each project at least 1 unit' }),
    // Capacity raised / partners added for this line's project, saved with it.
    raises: raisesSchema,
    newPartners: newPartnersSchema,
});

const paymentSchema = Joi.object({
    amount: Joi.number().greater(0).required().messages({ 'any.required': 'Enter the amount on the top-up receipt', 'number.greater': 'Enter the amount on the top-up receipt' }),
    method: Joi.string().valid('beftn', 'rtgs', 'npsb', 'cash', 'cheque').required().messages({ 'any.only': 'Choose how the top-up was paid', 'any.required': 'Choose how the top-up was paid' }),
    date: Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/).required().messages({ 'any.required': 'Enter the date the top-up was paid', 'string.pattern.base': 'Enter the date the top-up was paid' }),
    transactionId: Joi.string().trim().min(1).max(250).required().messages({ 'any.required': 'Enter the transaction ID or reference of the top-up', 'string.empty': 'Enter the transaction ID or reference of the top-up' }),
    collectionDate: Joi.when('method', {
        is: Joi.valid('cash', 'cheque'),
        then: Joi.string().pattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/).required().messages({
            'any.required': 'Collection date is required for cash or cheque',
            'string.pattern.base': 'Collection date must be in the format YYYY-MM-DDTHH:mm',
        }),
        otherwise: Joi.any().strip(),
    }),
    collectionLocation: Joi.when('method', {
        is: Joi.valid('cash', 'cheque'),
        then: Joi.string().trim().min(1).max(250).required().messages({ 'any.required': 'Collection location is required for cash or cheque', 'string.empty': 'Collection location is required for cash or cheque' }),
        otherwise: Joi.any().strip(),
    }),
});

const schema = Joi.object({
    idProjectInvestors: Joi.number().integer().positive().required(),
    mode: Joi.string().valid(...REINVEST_MODES).required(),
    profitAmount: Joi.number().min(0).required().messages({ 'number.min': 'Profit cannot be negative', 'any.required': 'Enter the actual profit' }),
    profitPercentage: Joi.number().min(0).allow(null),
    lines: Joi.array()
        .items(lineSchema)
        .min(1)
        .max(MAX_REINVEST_LINES)
        .unique('idProjects')
        .messages({
            'array.unique': 'Each project can be added once: give it more units instead.',
            'array.max': `A reinvestment can go into at most ${MAX_REINVEST_LINES} projects.`,
            'array.min': 'Choose a project',
        }),
    // One project, as the dialog sent before `lines` (still accepted).
    idProjects: Joi.number().integer().positive(),
    units: Joi.number().integer().min(1),
    // Ignored since 2026-11-26: units are split round robin across the partners.
    idProjectPartners: Joi.number().integer().positive().allow(null),
    raises: raisesSchema,
    newPartners: newPartnersSchema,
    useBalance: Joi.boolean().default(false),
    startDate: Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/).allow(null, ''),
    payoutDoneNow: Joi.boolean().default(false),
    notify: Joi.boolean().default(true),
    topUpPayment: paymentSchema.allow(null),
})
    .or('lines', 'idProjects')
    .messages({ 'object.missing': 'Choose a project' });

type Line = { idProjects: number; units: number; raises: CapacityRaise[]; newPartners: NewPartner[] };
type TopUpPayment = { amount: number; method: string; date: string; transactionId: string; collectionDate?: string; collectionLocation?: string };
type Input = {
    idProjectInvestors: number;
    mode: ReinvestMode;
    profitAmount: number;
    profitPercentage: number | null;
    lines?: Line[];
    idProjects?: number;
    units?: number;
    raises: CapacityRaise[];
    newPartners: NewPartner[];
    useBalance: boolean;
    startDate: string | null;
    payoutDoneNow: boolean;
    notify: boolean;
    topUpPayment?: TopUpPayment | null;
};

const fmt = (n: number) => Math.round(n).toLocaleString('en-IN');
const todayUtc = () => new Date().toISOString().slice(0, 10);
const fail = (message: string, status = 400, extra: Record<string, unknown> = {}) => Object.assign(new Error(message), { status, ...extra });

/** The JSON body, from a JSON request or the `payload` field of a multipart one, and the receipt file if sent. */
async function readRequest(req: NextApiRequest): Promise<{ body: unknown; file: formidable.File | null }> {
    const type = String(req.headers['content-type'] || '').toLowerCase();
    if (type.startsWith('multipart/form-data')) {
        const [fields, files] = await new formidable.IncomingForm({ maxFileSize: 10 * 1024 * 1024, maxFiles: 1, maxFields: 10 }).parse(req);
        const raw = Array.isArray(fields.payload) ? fields.payload[0] : (fields.payload as unknown as string | undefined);
        const file = (files.proofOfPayment as formidable.File[] | undefined)?.[0] ?? null;
        return { body: raw ? JSON.parse(String(raw)) : {}, file };
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req as unknown as AsyncIterable<Buffer>) {
        size += chunk.length;
        if (size > MAX_JSON_BYTES) throw fail('The request is too large.', 413);
        chunks.push(chunk);
    }
    const text = Buffer.concat(chunks).toString('utf8').trim();
    return { body: text ? JSON.parse(text) : {}, file: null };
}

async function handler(req: NextApiRequest, res: NextApiResponse, auth: AuthContext) {
    if (req.method !== 'POST') return res.status(405).json({ success: false, message: 'Method not allowed' });

    let file: formidable.File | null = null;
    try {
        let body: unknown;
        try {
            ({ body, file } = await readRequest(req));
        } catch (e) {
            return res.status((e as any).status || 400).json({ success: false, message: `Could not read the request: ${(e as Error).message}` });
        }
        return await reinvest(body, file, auth, res);
    } finally {
        // formidable leaves the upload in the temp folder.
        if (file?.filepath) fs.promises.unlink(file.filepath).catch(() => undefined);
    }
}

async function reinvest(body: unknown, file: formidable.File | null, auth: AuthContext, res: NextApiResponse) {
    const { error, value } = schema.validate(body ?? {}, { abortEarly: false });
    if (error) return res.status(400).json({ success: false, message: error.details.map((d) => d.message).join('. <br>') });
    const input = value as Input;

    const lines: Line[] = input.lines?.length
        ? input.lines
        : [{ idProjects: input.idProjects as number, units: input.units as number, raises: input.raises ?? [], newPartners: input.newPartners ?? [] }];
    if (lines.some((l) => !Number.isInteger(l.units) || l.units < 1)) return res.status(400).json({ success: false, message: 'Give each project at least 1 unit' });

    // A top-up is recorded with its receipt, there and then.
    const topUpMode = input.mode === 'top_up';
    const payment = topUpMode ? input.topUpPayment ?? null : null;
    if (topUpMode) {
        if (!payment) return res.status(400).json({ success: false, message: 'A top-up is recorded with its receipt: enter how and when it was paid.' });
        if (!file) return res.status(400).json({ success: false, message: 'Attach the top-up receipt (JPEG, PNG or PDF).' });
        if (!RECEIPT_TYPES.includes(String(file.mimetype))) {
            return res.status(400).json({ success: false, message: `Invalid file type: ${file.mimetype}. Only JPEG, PNG and PDF files are allowed.` });
        }
        if (payment.date > todayUtc()) return res.status(400).json({ success: false, message: 'The top-up payment date cannot be in the future.' });
    }

    // Upload the receipt first; it is deleted again if anything below fails.
    let receiptName: string | null = null;
    let receiptKey: string | null = null;
    if (topUpMode && file) {
        const ext = String(file.originalFilename ?? '').split('.').pop() || (file.mimetype === 'application/pdf' ? 'pdf' : 'jpg');
        receiptName = `${generateHash(Date.now() + String(input.idProjectInvestors) + String(file.originalFilename ?? ''))}.${ext}`;
        receiptKey = `proof-of-payment/${receiptName}`;
        try {
            // No public ACL: receipts are read through api/files/proof-of-payment, which checks access.
            await new Upload({ client: s3, params: { Bucket: S3_BUCKET_NAME, Key: receiptKey, ContentType: file.mimetype!, Body: fs.createReadStream(file.filepath) } as any }).done();
        } catch (err) {
            return res.status(400).json({ success: false, message: `Could not store the receipt: ${(err as Error).message}` });
        }
    }

    const transaction = await sequelize.transaction();
    let outcome: any = null;
    try {
        // The target projects' locks first, before any plain read: a snapshot
        // fixed earlier would miss units another booking committed while we
        // waited for the lock (see confirm.ts).
        await lockProjects(lines.map((l) => l.idProjects), transaction);
        // Lock the matured line: two admins must not reinvest it twice.
        await ProjectInvestor.findByPk(input.idProjectInvestors, { transaction, lock: transaction.LOCK.UPDATE });
        const source = await loadReinvestSource(input.idProjectInvestors, transaction);
        if (!source) throw fail('Investment not found', 404);
        if (!source.eligible) throw fail(source.reason || 'This investment cannot be reinvested');

        const projects = (await Project.findAll({ where: { idProjects: lines.map((l) => l.idProjects) }, transaction })) as any[];
        const projectOf = new Map(projects.map((p) => [Number(p.idProjects), p]));
        for (const l of lines) {
            const p = projectOf.get(l.idProjects);
            if (!p) throw fail('Project not found', 404);
            if (['closed', 'completed'].includes(String(p.projectStatus))) throw fail(`${p.projectName} is ${p.projectStatus}: it takes no new money.`);
        }
        const unitValueOf = (l: Line) => Number(projectOf.get(l.idProjects).unitInvestmentValue) || 0;
        const nameOf = (l: Line) => String(projectOf.get(l.idProjects).projectName);

        const idUsers = source.line.idUsers;
        const balance = await balanceOf(idUsers, transaction);
        const plan = planReinvestment({
            mode: input.mode,
            capital: source.capital,
            profit: input.profitAmount,
            balance,
            useBalance: input.useBalance,
            lines: lines.map((l) => ({ unitValue: unitValueOf(l), units: l.units })),
        });
        if (plan.problem) throw fail(plan.problem);
        const topUpDue = plan.topUp > 0;
        if (topUpDue) {
            // The receipt must account for exactly the new money.
            if (Math.round(Number(payment!.amount) * 100) !== Math.round(plan.topUp * 100)) {
                throw fail(
                    `The receipt is for BDT ${fmt(payment!.amount)}, but the top-up is BDT ${fmt(plan.topUp)} (BDT ${fmt(plan.investment)} invested, BDT ${fmt(plan.reinvested)} carried over). They must match: correct the amount, or change the units.`,
                );
            }
        }

        // Round robin across each project's partners, with any capacity raises saved here.
        const allocations: AllocationPlan[] = [];
        for (let index = 0; index < lines.length; index += 1) {
            const l = lines[index];
            const allocation = await planReinvestAllocation(
                { idProjects: l.idProjects, units: l.units, idUsers, leavingLine: input.idProjectInvestors, raises: l.raises, newPartners: l.newPartners },
                transaction,
                { apply: true },
            );
            if (allocation.problem) throw fail(lines.length > 1 ? `${nameOf(l)}: ${allocation.problem}` : allocation.problem, 400, { allocation, line: index });
            allocations.push(allocation);
        }

        const startDate = topUpDue ? payment!.date : input.startDate || todayUtc();
        if (startDate > todayUtc()) throw fail('The start date cannot be in the future.');
        const profitPct = input.profitPercentage ?? (source.capital > 0 ? Math.round((input.profitAmount / source.capital) * 10000) / 100 : 0);
        const sourceRef = source.booking?.bookingId || `line ${input.idProjectInvestors}`;

        // 1. The new booking on the investor's account. With a top-up it is
        // created waiting and confirmed below with the receipt, as Record
        // payment would; without one it is confirmed at once.
        const { ref, result: booking } = await createWithBookingRef(transaction, (nextRef): Promise<any> => (ProjectInvestmentBooking as any).create({
            idUsers,
            bookingId: nextRef,
            paymentConfirmationStatus: topUpDue ? 'pending' : 'confirmed',
            paymentDueAt: null,
            paymentAmount: plan.investment,
            paymentDate: startDate,
            cancelled: 'no',
            collectionRequired: 'no',
            bookingType: 'reinvestment',
            reinvestedAmount: plan.reinvested,
            idSourceProjectInvestors: input.idProjectInvestors,
            // No new money moved, so the matured booking's receipt stands for
            // it. A top-up's own receipt is attached when it is confirmed below.
            proofOfPayment: topUpDue ? null : source.booking?.proofOfPayment || null,
        }, { transaction }));
        const idBooking = booking.idProjectInvestmentBookings;

        // 2. The matured line is closed as reinvested, with its actual profit.
        // Before the new lines are confirmed, so its units no longer count.
        const sourceStatus = input.mode === 'capital_only' ? 'reinvested_capital' : 'reinvested_full';
        const how = input.mode === 'capital_only' ? 'capital only' : input.mode === 'capital_profit' ? 'capital and profit' : `capital and profit with a top-up of BDT ${fmt(plan.topUp)}`;
        await transitionLine(input.idProjectInvestors, sourceStatus, auth.idUsers, transaction, {
            set: { actualProfitAmount: input.profitAmount, actualProfitPercentage: profitPct },
            remarks: `Reinvested (${how}) into booking #${ref}`.slice(0, 250),
        });

        await BookingStatusEntry('placed', idBooking, auth.idUsers, `Reinvestment of booking #${sourceRef}`, transaction);
        if (!topUpDue) await BookingStatusEntry('confirmed', idBooking, auth.idUsers, 'Reinvestment with no new money: confirmed at once', transaction);

        // 3. One investment line per project, with its partner allocation.
        const created: { line: Line; idLine: number; allocation: AllocationPlan }[] = [];
        for (let index = 0; index < lines.length; index += 1) {
            const l = lines[index];
            const line = await ProjectInvestor.create({
                idProjects: l.idProjects,
                idUsers,
                idProjectInvestmentBookings: idBooking,
                unitPurchased: l.units,
                investmentStatus: topUpDue ? 'booked' : 'confirmed',
                investmentDate: startDate,
            } as any, { transaction });
            await ProjectInvestorStatusEntry(topUpDue ? 'booked' : 'confirmed', line.idProjectInvestors as number, auth.idUsers, `Reinvestment from booking #${sourceRef}`, transaction);
            const unitValue = unitValueOf(l);
            for (const a of allocations[index].allocations) {
                await (ProjectPartnerInvestor as any).create({
                    idProjectInvestors: line.idProjectInvestors,
                    idProjectPartners: a.idProjectPartners,
                    amountInvested: Math.round(unitValue * a.units * 100) / 100,
                    investedUnit: a.units,
                }, { transaction });
            }
            created.push({ line: l, idLine: line.idProjectInvestors as number, allocation: allocations[index] });
        }

        // 4. The top-up: its receipt and payment, confirmed with the same rules
        // as Record payment. The amount recorded is the whole booking (what was
        // carried over plus the top-up), as confirmation expects.
        if (topUpDue) {
            await confirmBookingInTx({
                bookingRef: ref,
                projectIds: lines.map((l) => l.idProjects),
                payment: {
                    method: payment!.method,
                    date: payment!.date,
                    amount: plan.investment,
                    transactionId: payment!.transactionId,
                    collectionDate: payment!.collectionDate ?? null,
                    collectionLocation: payment!.collectionLocation ?? null,
                },
                rebalance: false,
                actorId: auth.idUsers,
                transaction,
                beforeConfirm: async (locked) => {
                    locked.proofOfPayment = receiptName;
                    await BookingStatusEntry(
                        'proof_of_payment_uploaded',
                        locked.idProjectInvestmentBookings,
                        auth.idUsers,
                        `Top-up receipt of BDT ${fmt(plan.topUp)} recorded by an admin with the reinvestment`,
                        transaction,
                    );
                },
            });
        }

        // 5. Money that did not go into the new booking, and balance used for it.
        const entry = (amount: number, entryType: string, note: string) =>
            InvestorBalanceEntry.create({
                idUsers, amount, entryType: entryType as any, note,
                idProjectInvestors: input.idProjectInvestors, idProjectInvestmentBookings: idBooking, createdBy: auth.idUsers,
            }, { transaction });
        if (plan.payout > 0) {
            await entry(plan.payout, 'profit_payable', `Profit${plan.payout > input.profitAmount ? ' and unused capital' : ''} from booking #${sourceRef}, to pay out`);
            if (input.payoutDoneNow) await entry(-plan.payout, 'paid_out', `Paid out when booking #${sourceRef} was reinvested`);
        }
        if (plan.kept > 0) await entry(plan.kept, 'reinvest_remainder', `Left over from reinvesting booking #${sourceRef} (not placed in a project)`);
        if (plan.fromBalance > 0) await entry(-plan.fromBalance, 'applied_to_booking', `Used toward booking #${ref}`);

        await transaction.commit();

        const lineOut = created.map(({ line, idLine, allocation }) => {
            const p = projectOf.get(line.idProjects);
            const term = Number(p.duration) || 0;
            return {
                idProjectInvestors: idLine,
                idProjects: line.idProjects,
                projectName: String(p.projectName),
                units: line.units,
                amount: Math.round(unitValueOf(line) * line.units * 100) / 100,
                maturityDate: term ? addTerm(startDate, term, p.tenure) : null,
                allocations: allocation.partners.filter((x) => x.units > 0).map((x) => ({ idProjectPartners: x.idProjectPartners, fullName: x.fullName, units: x.units })),
            };
        });
        outcome = {
            newBookingId: idBooking,
            newBookingRef: ref,
            topUp: plan.topUp,
            investment: plan.investment,
            reinvested: plan.reinvested,
            payout: plan.payout,
            payoutDoneNow: input.payoutDoneNow && plan.payout > 0,
            kept: plan.kept,
            fromBalance: plan.fromBalance,
            startDate,
            lines: lineOut,
            // One-project fields, as before.
            projectName: lineOut.map((l) => l.projectName).join(', '),
            maturityDate: lineOut.length === 1 ? lineOut[0].maturityDate : null,
            allocations: lineOut.length === 1 ? lineOut[0].allocations : lineOut.flatMap((l) => l.allocations),
            capacityRaised: lines.some((l) => (l.raises ?? []).length > 0 || (l.newPartners ?? []).length > 0),
            balanceAfter: Math.round((balance + plan.payout * (input.payoutDoneNow ? 0 : 1) + plan.kept - plan.fromBalance) * 100) / 100,
        };
    } catch (err) {
        await transaction.rollback().catch(() => undefined);
        // Nothing points at the uploaded receipt now: remove it.
        if (receiptKey) await s3.send(new DeleteObjectCommand({ Bucket: S3_BUCKET_NAME, Key: receiptKey })).catch(() => undefined);
        const status = err instanceof ConfirmError ? err.status : (err as any).status || 400;
        // A partner-room problem carries the plan and its line, so the dialog can show who is full.
        return res.status(status).json({
            success: false,
            message: (err as Error).message,
            allocation: (err as any).allocation ?? undefined,
            line: (err as any).line ?? undefined,
        });
    }

    // Tell the investor (best effort: a failed notification must not undo the booking).
    let notified = false;
    if (input.notify) {
        try {
            const investor = await User.findByPk((await ProjectInvestmentBooking.findByPk(outcome.newBookingId))!.idUsers);
            if (investor) {
                const maturities = Array.from(new Set(outcome.lines.map((l: any) => l.maturityDate).filter(Boolean)));
                // Appended to the SMS text (notification_templates.sms_template ends with ${data.note}).
                const note =
                    (outcome.topUp > 0 ? ` Your top-up of BDT ${fmt(outcome.topUp)} has been received.` : '') +
                    (outcome.payout > 0 && !outcome.payoutDoneNow
                        ? ` Your profit of BDT ${fmt(outcome.payout)} will be paid to your bank account.`
                        : outcome.kept > 0
                          ? ` BDT ${fmt(outcome.kept)} is kept in your Shathi balance.`
                          : '');
                await generateNotification('reinvestment_confirmed', {
                    fullName: investor.fullName,
                    bookingId: outcome.newBookingRef,
                    projectName: outcome.projectName,
                    investment: fmt(outcome.investment),
                    startDate: outcome.startDate,
                    // One date when every project matures together; otherwise the app shows each.
                    maturityDate: maturities.length === 1 ? (maturities[0] as string) : null,
                    note,
                    investmentAmount: outcome.investment,
                    topUpAmount: outcome.topUp > 0 ? outcome.topUp : undefined,
                    payoutAmount: outcome.payout > 0 && !outcome.payoutDoneNow ? outcome.payout : null,
                    keptAmount: outcome.kept > 0 ? outcome.kept : null,
                }, investor);
                notified = true;
            }
        } catch (e) {
            console.error('Reinvestment notification failed:', (e as Error).message);
        }
    }

    return res.status(200).json({ success: true, message: 'Reinvestment created', data: { ...outcome, notified } });
}

export default withCors(requireAdmin(handler));
