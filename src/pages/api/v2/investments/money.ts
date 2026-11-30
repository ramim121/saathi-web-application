import type { NextApiRequest, NextApiResponse } from 'next';
import { withCors, requireUser, type AuthContext } from '@/utils/auth';
import { loadMoneyTrail } from '@/utils/moneyTrail';

/**
 * GET api/v2/investments/money — the signed-in investor's money: what they put
 * in, what it earned, and where every taka is now (utils/moneyTrailShared.ts).
 * The user comes from the token, so there is no id to tamper with.
 */
async function handler(req: NextApiRequest, res: NextApiResponse, auth: AuthContext) {
    if (req.method !== 'GET') return res.status(405).json({ success: false, message: 'Method not allowed' });
    try {
        const data = await loadMoneyTrail(auth.idUsers);
        res.setHeader('Cache-Control', 'no-store');
        return res.status(200).json({ success: true, data });
    } catch (error) {
        console.error('money trail failed:', (error as Error).message);
        return res.status(500).json({ success: false, message: 'Could not load your money history. Please try again.' });
    }
}

export default withCors(requireUser(handler));
