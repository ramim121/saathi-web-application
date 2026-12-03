import type { NextApiRequest, NextApiResponse } from 'next';
import Joi from 'joi';
import { requireAdmin, withCors, type AuthContext } from '@/utils/auth';
import {
    BODY_MAX,
    TITLE_MAX,
    PromotionError,
    WEEKLY_PROMOTION_ON,
    WEEKLY_PROMOTION_WHEN,
    composePromotion,
    pickWeekly,
    promotableProjects,
    promotionAudience,
    recentPromotions,
    sendPromotion,
    sendPromotionTest,
} from '@/utils/projectPromotion';

/**
 * Project promotions (app push), admins only. See utils/projectPromotion.ts.
 *
 *   GET   open projects with the message written for each, how many investors
 *         and devices a promotion reaches, the weekly schedule and its next
 *         project, and the latest promotions.
 *   POST  { idProjects, title, body }: send it now.
 *   POST  { idProjects, title, body, testUserId }: send it only to that
 *         account's devices, as a test (not recorded as a promotion).
 */

const schema = Joi.object({
    idProjects: Joi.number().integer().positive().required().messages({ 'any.required': 'Choose a project' }),
    title: Joi.string().trim().min(1).max(TITLE_MAX).required().messages({ 'string.empty': 'Write a title', 'string.max': `The title can be at most ${TITLE_MAX} characters` }),
    body: Joi.string().trim().min(1).max(BODY_MAX).required().messages({ 'string.empty': 'Write a message', 'string.max': `The message can be at most ${BODY_MAX} characters` }),
    testUserId: Joi.number().integer().positive().allow(null).messages({ 'number.base': 'Enter a user ID for the test' }),
});

async function handler(req: NextApiRequest, res: NextApiResponse, auth: AuthContext) {
    try {
        if (req.method === 'GET') {
            const [projects, audience, recent] = await Promise.all([promotableProjects(), promotionAudience(), recentPromotions(10)]);
            const next = pickWeekly(projects);
            return res.status(200).json({
                success: true,
                data: {
                    projects: projects.map((p) => ({ ...p, message: composePromotion(p) })),
                    audience,
                    weekly: {
                        on: WEEKLY_PROMOTION_ON,
                        when: WEEKLY_PROMOTION_WHEN,
                        next: next ? { idProjects: next.idProjects, projectName: next.projectName, message: composePromotion(next, { weekly: true }) } : null,
                    },
                    recent,
                    limits: { title: TITLE_MAX, body: BODY_MAX },
                },
            });
        }
        if (req.method === 'POST') {
            const { error, value } = schema.validate(req.body ?? {}, { abortEarly: false });
            if (error) return res.status(400).json({ success: false, message: error.details.map((d) => d.message).join('. ') });
            if (value.testUserId) {
                const result = await sendPromotionTest({ idProjects: value.idProjects, title: value.title, body: value.body, idUsers: value.testUserId });
                return res.status(200).json({ success: true, data: { test: true, result } });
            }
            const { promotion, result } = await sendPromotion({ idProjects: value.idProjects, title: value.title, body: value.body, source: 'admin', createdBy: auth.idUsers });
            return res.status(200).json({ success: true, data: { promotion, result } });
        }
        return res.status(405).json({ success: false, message: 'Method not allowed' });
    } catch (e) {
        const status = e instanceof PromotionError ? e.status : 500;
        if (status === 500) console.error('[promotions]', (e as Error).message);
        return res.status(status).json({ success: false, message: (e as Error).message });
    }
}

export default withCors(requireAdmin(handler));
