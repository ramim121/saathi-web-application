import { useState } from 'react';
import Link from 'next/link';
import { CircleAlert, CircleCheck, Loader2 } from 'lucide-react';
import { API_URL } from '@/config/public';
import { putRequestOptions } from '@/utils/Fetch';
import { date } from '@/ui/format';
import { Card, cx } from '@/ui/primitives';
import { Button } from '@/ui/controls';
import type { MoneyIssue } from '@/utils/moneyIssues';

/**
 * Money questions an admin still has to resolve (migration 020): what the
 * records say, what the evidence shows, what is needed, and "Mark resolved"
 * with a note on what was done. Resolved ones stay listed, folded, as a record.
 */

const KIND: Record<MoneyIssue['kind'], string> = {
    payment: 'Payment',
    payout: 'Payout',
    profit: 'Profit',
    account: 'Bank account',
    bank_entry: 'Bank entry',
    accounting: 'Accounting',
};

/** "To resolve" on a booking row. */
export function IssueBadge({ count }: { count: number }) {
    if (!count) return null;
    return (
        <span className="tw-inline-flex tw-items-center tw-gap-1 tw-whitespace-nowrap tw-rounded-full tw-bg-rose-50 tw-px-2 tw-py-0.5 tw-text-[11px] tw-font-semibold tw-text-rose-700 tw-ring-1 tw-ring-inset tw-ring-rose-600/20">
            <CircleAlert className="tw-h-3 tw-w-3" aria-hidden />
            To resolve{count > 1 ? ` (${count})` : ''}
        </span>
    );
}

function IssueItem({ issue, onSaved, showInvestor }: { issue: MoneyIssue; onSaved: (i: MoneyIssue) => void; showInvestor?: boolean }) {
    const [open, setOpen] = useState(false);
    const [note, setNote] = useState('');
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const resolved = issue.status === 'resolved';

    const save = async (action: 'resolve' | 'reopen') => {
        setSaving(true);
        setError(null);
        try {
            const res = await fetch(`${API_URL}api/money-issues/${issue.id}`, putRequestOptions(action === 'resolve' ? { action, note } : { action }));
            const body = await res.json();
            if (!res.ok) {
                setError(String(body.message || 'Could not save.'));
                return;
            }
            onSaved(body.data);
            setOpen(false);
            setNote('');
        } catch {
            setError('Could not reach the server. Nothing was saved.');
        } finally {
            setSaving(false);
        }
    };

    return (
        <li className={cx('tw-rounded-xl tw-border tw-px-4 tw-py-3', resolved ? 'tw-border-slate-200 tw-bg-slate-50/60' : 'tw-border-rose-200 tw-bg-rose-50/40')}>
            <div className="tw-flex tw-flex-wrap tw-items-start tw-justify-between tw-gap-2">
                <div className="tw-min-w-0">
                    <p className="tw-flex tw-flex-wrap tw-items-center tw-gap-x-2 tw-text-sm tw-font-semibold tw-text-slate-900">
                        {resolved ? <CircleCheck className="tw-h-4 tw-w-4 tw-text-emerald-600" aria-hidden /> : <CircleAlert className="tw-h-4 tw-w-4 tw-text-rose-600" aria-hidden />}
                        {issue.title}
                    </p>
                    <p className="tw-mt-0.5 tw-text-xs tw-text-slate-500">
                        {KIND[issue.kind]}
                        {showInvestor && issue.investor && issue.idUsers && (
                            <>
                                {' · '}
                                <Link href={`/reports/investors?id=${issue.idUsers}`} className="tw-font-medium tw-text-slate-700 hover:tw-text-brand-700">
                                    {issue.investor}
                                </Link>
                            </>
                        )}
                        {issue.bookingRef && issue.idBooking && (
                            <>
                                {' · '}
                                <Link href={`/bookings/details/${issue.idBooking}`} className="tw-font-medium tw-tabular-nums tw-text-slate-700 hover:tw-text-brand-700">
                                    #{issue.bookingRef}
                                </Link>
                            </>
                        )}
                    </p>
                </div>
                {!resolved && !open && (
                    <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>
                        Mark resolved
                    </Button>
                )}
                {resolved && (
                    <Button size="sm" variant="ghost" onClick={() => save('reopen')} disabled={saving}>
                        Open again
                    </Button>
                )}
            </div>
            <p className="tw-mt-2 tw-text-[13px] tw-leading-5 tw-text-slate-700">{issue.detail}</p>
            <p className="tw-mt-1 tw-text-[13px] tw-leading-5 tw-text-slate-700">
                <span className="tw-font-medium tw-text-slate-900">Needed: </span>
                {issue.needed}
            </p>
            {resolved && (
                <p className="tw-mt-2 tw-rounded-lg tw-bg-white tw-px-3 tw-py-2 tw-text-[13px] tw-text-slate-700 tw-ring-1 tw-ring-slate-200">
                    <span className="tw-font-medium tw-text-emerald-700">Resolved</span>
                    {issue.resolvedAt ? ` ${date(issue.resolvedAt)}` : ''}
                    {issue.resolvedBy ? ` by ${issue.resolvedBy}` : ''}: {issue.resolution}
                </p>
            )}
            {open && (
                <div className="tw-mt-3 tw-space-y-2">
                    <textarea
                        value={note}
                        onChange={(e) => setNote(e.target.value)}
                        rows={2}
                        maxLength={500}
                        placeholder="What was done (for example: payout of 72,000 recorded, bank ref 1234; profit corrected to 12,000)"
                        className="tw-w-full tw-rounded-lg tw-border tw-border-slate-300 tw-px-3 tw-py-2 tw-text-sm focus:tw-border-brand-500 focus:tw-outline-none focus:tw-ring-2 focus:tw-ring-brand-500/20"
                        aria-label="What was done"
                    />
                    {error && <p className="tw-text-sm tw-text-rose-700">{error}</p>}
                    <div className="tw-flex tw-gap-2">
                        <Button size="sm" variant="primary" onClick={() => save('resolve')} disabled={saving || note.trim().length < 3}>
                            {saving && <Loader2 className="tw-h-3.5 tw-w-3.5 tw-animate-spin" aria-hidden />} Save as resolved
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setOpen(false)} disabled={saving}>
                            Cancel
                        </Button>
                    </div>
                </div>
            )}
        </li>
    );
}

/** The issues of one investor, or every open one on the overview. */
export function IssuesCard({ issues: initial, title, note, showInvestor, onChange }: { issues: MoneyIssue[]; title: string; note?: string; showInvestor?: boolean; onChange?: (issues: MoneyIssue[]) => void }) {
    const [issues, setIssues] = useState(initial);
    const [showResolved, setShowResolved] = useState(false);
    if (!issues.length) return null;
    const open = issues.filter((i) => i.status === 'open');
    const resolved = issues.filter((i) => i.status === 'resolved');
    const saved = (next: MoneyIssue) => {
        const list = issues.map((i) => (i.id === next.id ? next : i));
        setIssues(list);
        onChange?.(list);
    };
    return (
        <Card className="tw-p-5">
            <div className="tw-flex tw-flex-wrap tw-items-baseline tw-justify-between tw-gap-2">
                <h3 className="tw-flex tw-items-center tw-gap-2 tw-text-sm tw-font-semibold tw-text-slate-900">
                    {title}
                    {open.length > 0 && <span className="tw-rounded-full tw-bg-rose-100 tw-px-2 tw-py-0.5 tw-text-xs tw-font-semibold tw-text-rose-700">{open.length} to resolve</span>}
                </h3>
                {note && <p className="tw-text-xs tw-text-slate-500">{note}</p>}
            </div>
            {open.length > 0 ? (
                <ul className="tw-mt-3 tw-space-y-2">
                    {open.map((i) => (
                        <IssueItem key={i.id} issue={i} onSaved={saved} showInvestor={showInvestor} />
                    ))}
                </ul>
            ) : (
                <p className="tw-mt-2 tw-text-sm tw-text-emerald-700">Nothing left to resolve.</p>
            )}
            {resolved.length > 0 && (
                <div className="tw-mt-3">
                    <button type="button" onClick={() => setShowResolved((v) => !v)} className="tw-text-xs tw-font-semibold tw-text-slate-500 hover:tw-text-slate-800">
                        {showResolved ? 'Hide' : 'Show'} {resolved.length} resolved
                    </button>
                    {showResolved && (
                        <ul className="tw-mt-2 tw-space-y-2">
                            {resolved.map((i) => (
                                <IssueItem key={i.id} issue={i} onSaved={saved} showInvestor={showInvestor} />
                            ))}
                        </ul>
                    )}
                </div>
            )}
        </Card>
    );
}
