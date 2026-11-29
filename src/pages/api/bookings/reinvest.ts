import type { NextApiRequest, NextApiResponse } from 'next';
import { withCors } from '@/utils/auth';

/**
 * RETIRED (problem P10): the legacy PUT api/bookings/reinvest.
 *
 * It confirmed a reinvestment booking even when a top-up was still unpaid,
 * skipped every capacity check, took the partner split from the client, and
 * wrote no booking history. Nothing calls it: not the admin panel, the app
 * (checked through its git history) or the website. Reinvestments go through
 * POST api/bookings/reinvestment, which does all of that properly.
 *
 * Answers 410 Gone so that any forgotten caller fails loudly rather than
 * quietly creating a booking.
 */
function handler(_req: NextApiRequest, res: NextApiResponse) {
    return res.status(410).json({
        success: false,
        code: 'GONE',
        message: 'This endpoint was retired. Use POST /api/bookings/reinvestment.',
    });
}

export default withCors(handler);
