import type { NextApiRequest, NextApiResponse } from 'next';
import { requireCron, withCors } from '@/utils/auth';
import { PromotionError, WEEKLY_PROMOTION_ON, composePromotion, pickWeekly, promotableProjects, promotionAudience, sendPromotion } from '@/utils/projectPromotion';

/**
 * POST api/cron/project-promotion — the weekly project promotion (app push to
 * every investor with the app). Started by the server's crontab with the
 * CRON_SECRET (deploy/project-promotion.sh), once a week.
 *
 *   ?dryRun=1   say which project would go out, with the message and the
 *               audience, and send nothing.
 *
 * Off unless PROMOTION_WEEKLY=on in .env, so a server without it (staging)
 * never promotes on its own. A second run in the same week sends nothing
 * (utils/projectPromotion.ts).
 */

async function handler(req: NextApiRequest, res: NextApiResponse) {
    if (req.method !== 'POST') return res.status(405).json({ success: false, message: 'Method not allowed' });
    const dryRun = req.query.dryRun === '1' || req.query.dryRun === 'true';
    try {
        const next = pickWeekly(await promotableProjects());
        if (!next) return res.status(200).json({ success: true, data: { skipped: 'No project is open for investment.' } });
        if (dryRun) {
            return res.status(200).json({
                success: true,
                data: { dryRun: true, on: WEEKLY_PROMOTION_ON, project: { idProjects: next.idProjects, projectName: next.projectName, lastPromotedAt: next.lastPromotedAt }, message: composePromotion(next, { weekly: true }), audience: await promotionAudience() },
            });
        }
        if (!WEEKLY_PROMOTION_ON) return res.status(200).json({ success: true, data: { skipped: 'Weekly promotion is off on this server (PROMOTION_WEEKLY).' } });
        const { promotion, result } = await sendPromotion({ idProjects: next.idProjects, source: 'weekly', createdBy: null });
        return res.status(200).json({ success: true, data: { promotion, result } });
    } catch (e) {
        if (e instanceof PromotionError && e.status === 409) return res.status(200).json({ success: true, data: { skipped: e.message } });
        console.error('[promotion weekly]', (e as Error).message);
        return res.status(e instanceof PromotionError ? e.status : 500).json({ success: false, message: (e as Error).message });
    }
}

export default withCors(requireCron(handler));
