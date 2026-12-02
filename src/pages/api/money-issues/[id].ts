import type { NextApiRequest, NextApiResponse } from 'next';
import Joi from 'joi';
import sequelize from '@/config/db';
import { requireAdmin, withCors, type AuthContext } from '@/utils/auth';
import { loadIssue } from '@/utils/moneyIssues';

/**
 * PUT api/money-issues/{id} — mark a money issue resolved (with a note on what
 * was done) or open again. Admins only (migration 020).
 *
 *   { action: 'resolve', note }   note required
 *   { action: 'reopen' }
 */
const schema = Joi.object({
    action: Joi.string().valid('resolve', 'reopen').required(),
    note: Joi.when('action', {
        is: 'resolve',
        then: Joi.string().trim().min(3).max(500).required().messages({ 'any.required': 'Say what was done', 'string.empty': 'Say what was done', 'string.min': 'Say what was done' }),
        otherwise: Joi.any().strip(),
    }),
});

async function handler(req: NextApiRequest, res: NextApiResponse, auth: AuthContext) {
    if (req.method !== 'PUT') return res.status(405).json({ success: false, message: 'Method not allowed' });
    const id = Number(req.query.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ success: false, message: 'Invalid issue' });
    const { error, value } = schema.validate(req.body ?? {});
    if (error) return res.status(400).json({ success: false, message: error.details.map((d) => d.message).join('. ') });

    const [result] = (await sequelize.query(
        value.action === 'resolve'
            ? `UPDATE money_issues SET status = 'resolved', resolution = :note, resolved_by = :by, resolved_at = UTC_TIMESTAMP() WHERE id_money_issues = :id`
            : `UPDATE money_issues SET status = 'open', resolution = NULL, resolved_by = NULL, resolved_at = NULL WHERE id_money_issues = :id`,
        { replacements: { id, note: value.note ?? null, by: auth.idUsers } },
    )) as [{ affectedRows?: number }, unknown];
    if (!result?.affectedRows) return res.status(404).json({ success: false, message: 'Issue not found' });
    return res.status(200).json({ success: true, data: await loadIssue(id) });
}

export default withCors(requireAdmin(handler));
