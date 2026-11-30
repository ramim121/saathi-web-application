import type { ReactNode } from 'react';
import Link from 'next/link';
import { ArrowDownRight, ArrowUpRight, Banknote, Equal, Hourglass, Plus, Repeat, TrendingUp, Wallet, type LucideIcon } from 'lucide-react';
import { bdt, date } from '@/ui/format';
import { Card, cx } from '@/ui/primitives';
import type { BookingTrail, InKind, MoneyPart, MoneySummary, OutKind } from '@/utils/moneyTrailShared';

/**
 * Where an investor's money came from and where it went. Every figure comes
 * from utils/moneyTrailShared.ts, so the report, the booking page and the app
 * show the same amounts.
 */

const IN: Record<InKind, { label: string; icon: LucideIcon; tone: string }> = {
    new_money: { label: 'new money', icon: ArrowDownRight, tone: 'tw-text-emerald-700' },
    carried_over: { label: 'carried over', icon: Repeat, tone: 'tw-text-violet-700' },
    balance_used: { label: 'profit reinvested', icon: Repeat, tone: 'tw-text-violet-700' },
};

const OUT: Record<OutKind, { label: string; icon: LucideIcon; tone: string }> = {
    invested: { label: 'invested now', icon: TrendingUp, tone: 'tw-text-brand-700' },
    rolled_over: { label: 'rolled over', icon: Repeat, tone: 'tw-text-violet-700' },
    used_for_booking: { label: 'used toward a booking', icon: Repeat, tone: 'tw-text-violet-700' },
    paid_out: { label: 'paid to the investor', icon: Banknote, tone: 'tw-text-slate-700' },
    owed: { label: 'to be paid', icon: Hourglass, tone: 'tw-text-sky-700' },
};

/** "90,000 capital + 10,000 profit", only when it is a mix. */
function split(p: MoneyPart): string | null {
    if (!p.capital || !p.profit || p.capital < 0.5 || p.profit < 0.5) return null;
    return `${bdt(p.capital)} capital + ${bdt(p.profit)} profit`;
}

function Part({ p, side }: { p: MoneyPart; side: 'in' | 'out' }) {
    const look = side === 'in' ? IN[p.kind as InKind] : OUT[p.kind as OutKind];
    const Icon = look.icon;
    const detail = split(p);
    const when = p.kind === 'paid_out' ? (p.recorded ? p.on && `on ${date(p.on)}` : 'no payment date on file') : p.on && `on ${date(p.on)}`;
    return (
        <li className="tw-flex tw-items-start tw-gap-2 tw-text-[13px] tw-leading-5">
            <Icon className={cx('tw-mt-0.5 tw-h-3.5 tw-w-3.5 tw-shrink-0', look.tone)} aria-hidden />
            <span className="tw-min-w-0">
                <span className="tw-font-semibold tw-tabular-nums tw-text-slate-900">{bdt(p.amount)}</span>{' '}
                <span className={look.tone}>{look.label}</span>
                {p.bookingRef && p.bookingId && (
                    <>
                        {side === 'in' ? ' from ' : p.kind === 'rolled_over' ? ' into ' : ' '}
                        <Link href={`/bookings/details/${p.bookingId}`} className="tw-font-medium tw-tabular-nums tw-text-slate-800 tw-underline tw-decoration-slate-300 tw-underline-offset-2 hover:tw-text-brand-700">
                            #{p.bookingRef}
                        </Link>
                        {p.projects.length > 0 && <span className="tw-text-slate-500"> {p.projects.join(', ')}</span>}
                    </>
                )}
                {p.kind === 'paid_out' && (p.profit ?? 0) > 0.5 && (p.capital ?? 0) < 0.5 && <span className="tw-text-slate-500"> (profit)</span>}
                {detail && <span className="tw-text-slate-500"> ({detail})</span>}
                {when && <span className={cx('tw-whitespace-nowrap', p.kind === 'paid_out' && !p.recorded ? 'tw-text-amber-700' : 'tw-text-slate-500')}> · {when}</span>}
                {p.reference && <span className="tw-break-words tw-text-slate-500"> · ref {p.reference}</span>}
            </span>
        </li>
    );
}

function Side({ title, children }: { title: string; children: ReactNode }) {
    return (
        <div className="tw-min-w-0">
            <p className="tw-text-[11px] tw-font-semibold tw-uppercase tw-tracking-wider tw-text-slate-500">{title}</p>
            <div className="tw-mt-1.5">{children}</div>
        </div>
    );
}

/** One booking: what paid for it, and what became of each line. */
export function BookingMoney({ trail }: { trail: BookingTrail }) {
    if (!trail.in.length && !trail.lines.some((l) => l.out.length)) return null;
    const many = trail.lines.length > 1;
    return (
        <div className="tw-grid tw-grid-cols-1 tw-gap-x-8 tw-gap-y-4 md:tw-grid-cols-2">
            <Side title={trail.confirmed ? 'Came from' : 'Will come from'}>
                <ul className="tw-space-y-1.5">
                    {trail.in.map((p, i) => (
                        <Part key={i} p={p} side="in" />
                    ))}
                </ul>
            </Side>
            <Side title="Went to">
                <div className="tw-space-y-3">
                    {trail.lines.map((l) => (
                        <div key={l.idLine}>
                            {many && <p className="tw-mb-1 tw-text-[13px] tw-font-medium tw-text-slate-700">{l.project}</p>}
                            {l.out.length ? (
                                <ul className="tw-space-y-1.5">
                                    {l.out.map((p, i) => (
                                        <Part key={i} p={p} side="out" />
                                    ))}
                                </ul>
                            ) : (
                                <p className="tw-text-[13px] tw-text-slate-500">Not paid yet</p>
                            )}
                            {l.profit === null && l.out.some((p) => p.kind === 'rolled_over' || p.kind === 'paid_out') && (
                                <p className="tw-mt-1 tw-text-xs tw-text-amber-700">No profit is recorded for this investment.</p>
                            )}
                        </div>
                    ))}
                </div>
            </Side>
        </div>
    );
}

function Figure({ icon: Icon, label, value, hint, tone, sign }: { icon: LucideIcon; label: string; value: string; hint?: ReactNode; tone?: string; sign?: LucideIcon }) {
    const Sign = sign;
    return (
        <div className="tw-relative tw-min-w-0">
            {Sign && <Sign className="tw-absolute -tw-left-5 tw-top-6 tw-hidden tw-h-3.5 tw-w-3.5 tw-text-slate-300 lg:tw-block print:tw-block" aria-hidden />}
            <p className="tw-flex tw-items-center tw-gap-1.5 tw-text-xs tw-font-medium tw-text-slate-500">
                <Icon className={cx('tw-h-3.5 tw-w-3.5 tw-shrink-0', tone ?? 'tw-text-slate-400')} aria-hidden />
                {label}
            </p>
            <p className="tw-mt-1 tw-text-lg tw-font-semibold tw-tabular-nums tw-tracking-tight tw-text-slate-900">{value}</p>
            {hint && <p className="tw-mt-0.5 tw-text-xs tw-text-slate-500">{hint}</p>}
        </div>
    );
}

/** Put in + profit = invested now + paid to them + to be paid. */
export function MoneySummaryCard({ summary: s }: { summary: MoneySummary }) {
    if (s.putIn <= 0 && s.rolledOver <= 0) return null;
    const unrecorded = s.paidOut - s.paidOutRecorded;
    return (
        <Card className="tw-p-5">
            <div className="tw-flex tw-flex-wrap tw-items-baseline tw-justify-between tw-gap-2">
                <h3 className="tw-text-sm tw-font-semibold tw-text-slate-900">Where the money went</h3>
                <p className="tw-text-xs tw-text-slate-500">
                    {s.rolledOver > 0 && (
                        <>
                            <span className="tw-font-medium tw-tabular-nums tw-text-slate-700">{bdt(s.rolledOver)}</span> moved from one booking into the next, counted once here
                        </>
                    )}
                </p>
            </div>
            <div className="tw-mt-4 tw-grid tw-grid-cols-2 tw-gap-x-8 tw-gap-y-4 lg:tw-grid-cols-5 print:tw-grid-cols-5">
                <Figure icon={Wallet} tone="tw-text-emerald-600" label="Put in" value={bdt(s.putIn)} hint="new money received" />
                <Figure
                    sign={Plus}
                    icon={TrendingUp}
                    tone="tw-text-emerald-600"
                    label="Profit earned"
                    value={bdt(s.profit)}
                    hint={s.profitMissing > 0 ? <span className="tw-text-amber-700">not recorded on {s.profitMissing} finished</span> : 'recorded at maturity'}
                />
                <Figure sign={Equal} icon={TrendingUp} tone="tw-text-brand-600" label="Invested now" value={bdt(s.investedNow)} />
                <Figure
                    sign={Plus}
                    icon={ArrowUpRight}
                    label="Paid to them"
                    value={bdt(s.paidOut)}
                    hint={unrecorded > 0.5 ? <span className="tw-text-amber-700">{bdt(unrecorded)} has no payment date on file</span> : s.paidOut > 0 ? 'all with a payment date' : undefined}
                />
                <Figure sign={Plus} icon={Hourglass} tone="tw-text-sky-600" label="To be paid" value={bdt(s.owed)} hint={s.owed > 0 ? 'payout due or held for them' : undefined} />
            </div>
            {!s.balanced && (
                <p className="tw-mt-4 tw-rounded-lg tw-bg-amber-50 tw-px-3 tw-py-2 tw-text-sm tw-text-amber-800">
                    These figures do not add up: some records of this investor contradict each other and need checking.
                </p>
            )}
        </Card>
    );
}
