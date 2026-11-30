import { NextApiRequest, NextApiResponse } from 'next'
import { ProjectInvestor, Project, ProjectPartnerInvestor, User, ProjectPartner, ProjectInvestmentBooking } from '@/models/__associations'
import { Op, literal } from 'sequelize'
import Cors from 'micro-cors';
import jwt from 'jsonwebtoken';
import { JWT_SECRET } from '@/config/constants';
import JWTPayload from '@/types/JWTPayload';
import { safeOrder } from '@/utils/order';
import { likePattern, numberIn, searchTerm, sqlLike } from '@/utils/listSearch';
import { HOLD_FILTERS, holdFields, holdFilterSql, receiptSinceSql, type HoldFilter } from '@/utils/bookingHolds';
import { maturityDate as computeMaturity } from '@/utils/lifecycleShared';
const cors = Cors({
	origin: '*',
	allowMethods: ['GET', 'POST', 'OPTIONS', 'PUT'],
	allowHeaders: ['X-Requested-With', 'Authorization', 'Content-Type'],
});

async function handler(req: NextApiRequest, res: NextApiResponse) {
	if (req.method === 'OPTIONS') return res.status(200).end();
	if (req.method !== 'GET') return res.status(405).json({ success: false, message: 'Method not allowed' });

	const token = req.headers.authorization?.split(' ')[1];
	if (!token) return res.status(401).json({ success: false, message: 'Token missing' });

	let userInfo: JWTPayload;
	try {
		userInfo = jwt.verify(token, JWT_SECRET) as JWTPayload;
	} catch {
		return res.status(401).json({ success: false, message: 'Invalid token' });
	}

	if (userInfo.userType !== 'admin') return res.status(403).json({ success: false, message: 'Access denied' });

	const { idProjectInvestmentBookings, bookingId, investorName, paymentConfirmationStatus, cancelled, bookingType, orderBy, orderType, page, pageSize } = req.query;

	const whereClause: any = {};
	if (idProjectInvestmentBookings) whereClause.idProjectInvestmentBookings = { [Op.like]: `%${idProjectInvestmentBookings}%` };
	if (bookingId) whereClause.bookingId = { [Op.like]: `%${bookingId}%` };
	if (paymentConfirmationStatus) whereClause.paymentConfirmationStatus = { [Op.like]: `%${paymentConfirmationStatus}%` };
	if (cancelled) whereClause.cancelled = { [Op.like]: `%${cancelled}%` };
	if (bookingType === 'fresh' || bookingType === 'reinvestment') whereClause.bookingType = bookingType;

	// One box searches the booking ref, the internal number, the investor's
	// name, phone and email, and the projects in the booking.
	const term = searchTerm(req.query.q);
	if (term) {
		const n = numberIn(term);
		const like = sqlLike(term);
		whereClause[Op.and] = [{
			[Op.or]: [
				{ bookingId: { [Op.like]: likePattern(term.replace(/^#/, '')) } },
				...(n ? [{ idProjectInvestmentBookings: n }] : []),
				{ idUsers: { [Op.in]: literal(`(SELECT u.id_users FROM users AS u WHERE u.full_name LIKE ${like} OR u.phone_number LIKE ${like} OR u.email LIKE ${like})`) } },
				{ idProjectInvestmentBookings: { [Op.in]: literal(`(SELECT pi.id_project_investment_bookings FROM project_investors AS pi JOIN projects AS p ON p.id_projects = pi.id_projects WHERE p.project_name LIKE ${like})`) } },
			],
		}];
	}


	// Payment-window filters (utils/bookingHolds.ts).
	const hold = String(req.query.hold ?? '');
	if ((HOLD_FILTERS as readonly string[]).includes(hold)) {
		whereClause[Op.and] = [...(whereClause[Op.and] ?? []), literal(holdFilterSql(hold as HoldFilter, 'ProjectInvestmentBooking'))];
	}

	const limit = parseInt(pageSize as string) || 10;
	const offset = (parseInt(page as string) - 1) * limit || 0;

		try {
		const result = await ProjectInvestmentBooking.findAndCountAll({
			where: whereClause,
			// When the receipt under review was sent, for the "waiting" flag.
			// For a reinvestment, the booking its money came from.
			attributes: {
				include: [
					[literal(receiptSinceSql('ProjectInvestmentBooking')), 'receiptSubmittedAt'],
					[literal('(SELECT sb.booking_id FROM project_investors sl JOIN project_investment_bookings sb ON sb.id_project_investment_bookings = sl.id_project_investment_bookings WHERE sl.id_project_investors = `ProjectInvestmentBooking`.`id_source_project_investors`)'), 'sourceRef'],
				],
			},
			include: [
				{
					model: User,
					attributes: ['idUsers', 'fullName'],
					where: investorName ? { fullName: { [Op.like]: `%${investorName}%` } } : undefined,
				},
				{
					model: ProjectInvestor,
					include: [
						{
							model: Project,
							attributes: ['idProjects', 'projectName', 'duration', 'tenure'],
						},
						{
							model: ProjectPartnerInvestor,
							include: [
								{
									model: ProjectPartner,
									include: [
										{
											model: User,
											attributes: ['idUsers', 'fullName'],
										},
									],
								},
							],
						},
					],
				},
			],
			distinct: true,
			limit,
			offset,
			order: safeOrder(ProjectInvestmentBooking, orderBy, orderType, 'createdAt', 'ASC'),
		});

		const rowsWithMaturity = result.rows.map((booking: any) => {
			const bookingPlain = booking.get ? booking.get({ plain: true }) : booking;

			if (bookingPlain.ProjectInvestors) {
				bookingPlain.ProjectInvestors = bookingPlain.ProjectInvestors.map((projectInvestor: any) => {
					const investmentDate = bookingPlain.paymentDate
						? new Date(bookingPlain.paymentDate)
						: projectInvestor.investmentDate
							? new Date(projectInvestor.investmentDate)
							: null;

					const duration = projectInvestor.Project?.duration || 0;
					const tenure = projectInvestor.Project?.tenure || 'months';

					// One maturity rule everywhere (utils/lifecycleShared.ts).
					const projectStartDate = investmentDate && !Number.isNaN(investmentDate.getTime()) ? investmentDate.toISOString().split('T')[0] : null;
					const maturityDate = projectStartDate ? computeMaturity(projectStartDate, duration, tenure) : null;

					return {
						...projectInvestor,
						projectStartDate,
						maturityDate,
					};
				});
			}

			// The payment deadline and derived state (utils/bookingHolds.ts).
			return { ...bookingPlain, ...holdFields(bookingPlain) };
		});

		res.status(200).json({
			success: true,
			data: rowsWithMaturity,
			total: result.count,
			currentPage: page ? parseInt(page as string) : 1,
			totalPages: Math.ceil(result.count / limit),
		});
	} catch (error) {
		res.status(400).json({ success: false, message: (error as Error).message });
	}
}

export default cors(handler as any);
