import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { Modal } from 'react-bootstrap';
import { ArrowLeft, ArrowRight, BadgeCheck, CheckCircle2, Coins, FileText, Loader2, Minus, PiggyBank, Plus, Repeat, TriangleAlert, X } from 'lucide-react';
import { API_URL } from '@/config/public';
import { getRequestOptions, postRequestOptions } from '@/utils/Fetch';
import { getCookie } from '@/utils/GetCookie';
import { addTerm, lineBounds, MAX_REINVEST_LINES, planReinvestment, suggestedUnits, type ReinvestInput, type ReinvestMode, type ReinvestPlan } from '@/utils/reinvestment';
import { bdtExact, date } from '@/ui/format';
import { Pill, Skeleton, cx } from '@/ui/primitives';
import { Button, Field, FileInput, Input, Select } from '@/ui/controls';

/**
 * Reinvest a matured investment line, step by step:
 *   1. What matured: capital and the actual profit.
 *   2. How to reinvest it (three options) and where the money goes: one or
 *      more projects, each with its units and its partners. With a top-up,
 *      the investor's receipt is recorded here too.
 *   3. Review, then create the new booking on the investor's account.
 * The figures come from src/utils/reinvestment.ts, the same code the API
 * uses to save, so what is shown is what is recorded.
 *
 * Several projects go into ONE booking, one line each (as an investor's
 * booking in the app). The lines must add up: up to the capital, up to
 * capital + profit, or more than that with a top-up whose receipt amount is
 * exactly the difference.
 *
 * Partners are not chosen by hand: each project's units go round robin across
 * its partners (api/bookings/reinvestment/allocation previews the same
 * planReinvestAllocation the save uses). When they do not have room for all
 * the units, the admin can make room right here: raise partners' capacity
 * and/or assign another partner to the project. Both are saved with the
 * reinvestment.
 */

type ProjectOption = {
    idProjects: number;
    projectName: string;
    unitInvestmentValue: number;
    duration: number;
    tenure: string;
    returnRangeMin: number;
    returnRangeMax: number;
    remainingUnits: number | null;
};

type Options = {
    source: {
        idProjectInvestors: number;
        idProjectInvestmentBookings: number | null;
        bookingRef: string | null;
        units: number;
        capital: number;
        /** The matured line's partner (its first allocation). */
        idProjectPartners: number | null;
        status: string;
        maturityDate: string | null;
        profitRecorded: boolean;
        actualProfit: number | null;
        actualProfitPercentage: number | null;
        expectedProfit: { min: number; max: number };
        eligible: boolean;
        reason: string | null;
        /** What stands behind the money carried over. */
        receipt?: { onFile: boolean; check: { result: string; method: string } | null };
        project: { idProjects: number; projectName: string; unitInvestmentValue: number; returnRangeMin: number; returnRangeMax: number };
        investor: { idUsers: number; fullName: string | null; phoneNumber: string | null; email: string | null; channels: { sms: boolean; email: boolean } };
    };
    balance: number;
    projects: ProjectOption[];
};

type AllocPartner = {
    idProjectPartners: number;
    fullName: string;
    capacity: number;
    plannedCapacity: number;
    confirmed: number;
    pending: number;
    left: number | null;
    units: number;
    isNew?: boolean;
    idUsers?: number;
};

type Candidate = { idUsers: number; fullName: string; location: string | null };
type NewPartnerRow = { idUsers: number; fullName: string; capacity: string };

type AllocPlan = {
    partners: AllocPartner[];
    allocations: { idProjectPartners: number; units: number }[];
    shortfall: number;
    projectLeft: number | null;
    projectTotal: { from: number; to: number } | null;
    problem: string | null;
    code: 'partner_capacity' | 'project_total' | 'investor_cap' | 'no_partners' | 'bad_raise' | null;
};

/** One project of the new booking, as the admin is setting it up. */
type LineDraft = {
    key: number;
    idProjects: number | null;
    units: number;
    /** Capacity typed per partner (raw input), keyed by idProjectPartners. */
    raises: Record<number, string>;
    /** Partners to assign to the project with this reinvestment. */
    newPartners: NewPartnerRow[];
};

/** The server's partner split for a line. */
type LineLive = { alloc: AllocPlan | null; loading: boolean };

type PayMethod = '' | 'beftn' | 'rtgs' | 'npsb' | 'cash' | 'cheque';

type TopUpForm = {
    file: File | null;
    /** What the receipt says, typed by the admin: it must equal the top-up. */
    amount: string;
    method: PayMethod;
    date: string;
    transactionId: string;
    collectionDate: string;
    collectionLocation: string;
};

type ResultLine = {
    idProjects: number;
    projectName: string;
    units: number;
    amount: number;
    maturityDate: string | null;
    allocations: { idProjectPartners: number; fullName: string; units: number }[];
};

type Result = {
    newBookingId: number;
    newBookingRef: string;
    topUp: number;
    investment: number;
    payout: number;
    payoutDoneNow: boolean;
    kept: number;
    fromBalance: number;
    startDate: string | null;
    maturityDate: string | null;
    projectName: string;
    notified: boolean;
    lines?: ResultLine[];
    capacityRaised?: boolean;
};

type Step = 'profit' | 'plan' | 'review' | 'done';

const MODE_TEXT: Record<ReinvestMode, { title: string; line: string; icon: typeof Repeat }> = {
    capital_only: { title: 'Reinvest the capital', line: 'The profit is paid out to the investor.', icon: Coins },
    capital_profit: { title: 'Reinvest capital + profit', line: 'What is not placed stays in the investor’s balance.', icon: Repeat },
    top_up: { title: 'Reinvest with a top-up', line: 'Invest more: the investor pays the difference.', icon: PiggyBank },
};

const METHODS: { value: Exclude<PayMethod, ''>; label: string }[] = [
    { value: 'beftn', label: 'BEFTN' },
    { value: 'npsb', label: 'NPSB' },
    { value: 'rtgs', label: 'RTGS' },
    { value: 'cheque', label: 'Cheque' },
    { value: 'cash', label: 'Cash' },
];
const RECEIPT_TYPES = ['image/jpeg', 'image/png', 'application/pdf'];
const MAX_RECEIPT_BYTES = 10 * 1024 * 1024;

const todayIso = () => new Date().toISOString().slice(0, 10);
const money = (n: number) => bdtExact(Math.round(n * 100) / 100);
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
const emptyTopUp = (): TopUpForm => ({ file: null, amount: '', method: '', date: todayIso(), transactionId: '', collectionDate: '', collectionLocation: '' });
const blankAlloc = (units: number, problem: string): AllocPlan => ({ partners: [], allocations: [], shortfall: units, projectLeft: null, projectTotal: null, problem, code: null });

/** Capacity raises worth sending for a line: whole numbers above the partner's saved capacity. */
function raisesOf(draft: LineDraft, alloc: AllocPlan | null) {
    return Object.entries(draft.raises)
        .map(([id, v]) => ({ idProjectPartners: Number(id), capacity: Math.floor(Number(v)) }))
        .filter((r) => {
            const p = alloc?.partners.find((x) => x.idProjectPartners === r.idProjectPartners);
            return Number.isFinite(r.capacity) && p !== undefined && p.capacity > 0 && r.capacity > p.capacity;
        });
}

function newPartnersOf(draft: LineDraft) {
    return draft.newPartners
        .map((r) => ({ idUsers: r.idUsers, capacity: Math.floor(Number(r.capacity)) }))
        .filter((r) => Number.isFinite(r.capacity) && r.capacity >= 1);
}

function Row({ label, value, strong, tone, sub }: { label: React.ReactNode; value: React.ReactNode; strong?: boolean; tone?: 'brand' | 'amber' | 'sky'; sub?: boolean }) {
    return (
        <div className={cx('tw-flex tw-items-baseline tw-justify-between tw-gap-4', sub ? 'tw-py-0.5 tw-pl-3' : 'tw-py-1.5', strong && 'tw-font-semibold')}>
            <dt className={cx(sub ? 'tw-text-xs tw-text-slate-500' : 'tw-text-sm', !sub && (strong ? 'tw-text-slate-900' : 'tw-text-slate-600'))}>{label}</dt>
            <dd
                className={cx(
                    'tw-whitespace-nowrap tw-tabular-nums',
                    sub ? 'tw-text-xs tw-text-slate-600' : 'tw-text-sm',
                    tone === 'brand' ? 'tw-font-semibold tw-text-brand-700' : tone === 'amber' ? 'tw-font-semibold tw-text-amber-700' : tone === 'sky' ? 'tw-font-semibold tw-text-sky-700' : !sub && 'tw-text-slate-900',
                )}
            >
                {value}
            </dd>
        </div>
    );
}

export function ReinvestDialog({ idProjectInvestors, onClose, onDone }: { idProjectInvestors: number | null; onClose: () => void; onDone: () => void }) {
    const open = idProjectInvestors !== null;
    const [options, setOptions] = useState<Options | null>(null);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [step, setStep] = useState<Step>('profit');
    const [profitPct, setProfitPct] = useState('');
    const [profitAmount, setProfitAmount] = useState('');
    const [mode, setMode] = useState<ReinvestMode>('capital_profit');
    const [lines, setLines] = useState<LineDraft[]>([]);
    const [live, setLive] = useState<Record<number, LineLive>>({});
    const keyRef = useRef(1);
    const [useBalance, setUseBalance] = useState(true);
    const [startDate, setStartDate] = useState(todayIso());
    const [topUpForm, setTopUpForm] = useState<TopUpForm>(emptyTopUp);
    const [payoutDoneNow, setPayoutDoneNow] = useState(false);
    const [notify, setNotify] = useState(true);
    const [saving, setSaving] = useState(false);
    const [saveError, setSaveError] = useState<string | null>(null);
    const [result, setResult] = useState<Result | null>(null);

    // Load (or reset) whenever the dialog opens for a line.
    useEffect(() => {
        if (!open) return;
        let alive = true;
        setOptions(null);
        setLoadError(null);
        setStep('profit');
        setResult(null);
        setSaveError(null);
        setPayoutDoneNow(false);
        setNotify(true);
        setStartDate(todayIso());
        setTopUpForm(emptyTopUp());
        setLive({});
        setLines([]);
        fetch(`/api/bookings/reinvestment/options?idProjectInvestors=${idProjectInvestors}`, getRequestOptions())
            .then(async (r) => ({ ok: r.ok, body: await r.json() }))
            .then(({ ok, body }) => {
                if (!alive) return;
                if (!ok) return setLoadError(body.message || 'Could not load this investment.');
                const o = body.data as Options;
                setOptions(o);
                if (o.source.profitRecorded && o.source.actualProfit !== null) {
                    setProfitAmount(String(o.source.actualProfit));
                    setProfitPct(o.source.actualProfitPercentage !== null ? String(o.source.actualProfitPercentage) : '');
                } else {
                    setProfitAmount('');
                    setProfitPct('');
                }
                // The same project if it is still open; otherwise the first open
                // project the capital buys at least one unit of.
                const same = o.projects.find((p) => p.idProjects === o.source.project.idProjects);
                const fits = o.projects.find((p) => p.unitInvestmentValue > 0 && p.unitInvestmentValue <= o.source.capital);
                const first = (same ?? fits ?? o.projects[0])?.idProjects ?? null;
                setLines([{ key: keyRef.current++, idProjects: first, units: 0, raises: {}, newPartners: [] }]);
                setUseBalance(o.balance > 0);
                setMode('capital_profit');
            })
            .catch(() => alive && setLoadError('Could not load this investment.'));
        return () => {
            alive = false;
        };
    }, [open, idProjectInvestors]);

    const projectById = useMemo(() => new Map((options?.projects ?? []).map((p) => [p.idProjects, p])), [options]);
    const capital = options?.source.capital ?? 0;
    const profit = Number(profitAmount);
    const profitValid = profitAmount.trim() !== '' && Number.isFinite(profit) && profit >= 0;
    const balance = options?.balance ?? 0;

    const inputFor = useCallback(
        (ls: LineDraft[], m: ReinvestMode = mode): ReinvestInput => ({
            mode: m,
            capital,
            profit: profitValid ? profit : 0,
            balance,
            useBalance,
            lines: ls.map((l) => ({ unitValue: (l.idProjects !== null && projectById.get(l.idProjects)?.unitInvestmentValue) || 0, units: l.units })),
        }),
        [mode, capital, profitValid, profit, balance, useBalance, projectById],
    );

    // A new option or profit starts a one-project plan from that option's
    // natural number of units (the profit is typed digit by digit on step 1,
    // so it must count). Several projects are left as the admin set them.
    useEffect(() => {
        if (!profitValid) return;
        setLines((ls) => (ls.length === 1 && ls[0].idProjects !== null ? [{ ...ls[0], units: suggestedUnits(inputFor(ls), 0) }] : ls));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [mode, profitValid, profit, useBalance, options]);

    /* ------------------------------------------------------------ lines -- */

    const updateLine = useCallback((key: number, fn: (d: LineDraft) => Partial<LineDraft>) => {
        setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...fn(l) } : l)));
    }, []);

    /** A different project starts over: no capacity changes, no old split, its natural units. */
    const setLineProject = (key: number, idProjects: number | null) => {
        setLines((ls) => {
            const next = ls.map((l) => (l.key === key ? { ...l, idProjects, raises: {}, newPartners: [] } : l));
            const i = next.findIndex((l) => l.key === key);
            if (i >= 0 && profitValid && idProjects !== null) next[i] = { ...next[i], units: suggestedUnits(inputFor(next), i) };
            return next;
        });
        setLive((v) => ({ ...v, [key]: { alloc: null, loading: false } }));
    };

    const addLine = (idProjects?: number, units?: number) => {
        setLines((ls) => {
            if (ls.length >= MAX_REINVEST_LINES) return ls;
            const taken = new Set(ls.map((l) => l.idProjects));
            const pick = idProjects ?? options?.projects.find((p) => !taken.has(p.idProjects))?.idProjects ?? null;
            const next = [...ls, { key: keyRef.current++, idProjects: pick, units: 1, raises: {}, newPartners: [] }];
            const i = next.length - 1;
            next[i] = { ...next[i], units: units ?? (profitValid && pick !== null ? suggestedUnits(inputFor(next), i) : 1) };
            return next;
        });
    };

    const removeLine = (key: number) => {
        setLines((ls) => (ls.length > 1 ? ls.filter((l) => l.key !== key) : ls));
        setLive((v) => {
            const next = { ...v };
            delete next[key];
            return next;
        });
    };

    const onLive = useCallback((key: number, value: LineLive) => setLive((v) => ({ ...v, [key]: value })), []);

    /* ------------------------------------------------------------- plan -- */

    const plan = useMemo<ReinvestPlan | null>(() => (options && profitValid && lines.length ? planReinvestment(inputFor(lines)) : null), [options, profitValid, lines, inputFor]);
    const missingProject = lines.some((l) => l.idProjects === null || !projectById.has(l.idProjects));
    const allocIssue = (() => {
        for (const l of lines) {
            const x = live[l.key];
            if (x?.alloc?.problem && !x.loading) {
                const name = l.idProjects !== null ? projectById.get(l.idProjects)?.projectName : null;
                return lines.length > 1 && name ? `${name}: ${x.alloc.problem}` : x.alloc.problem;
            }
        }
        return null;
    })();
    const planProblem = missingProject ? (lines.length > 1 ? 'Choose a project for each line.' : 'Choose a project.') : plan?.problem ?? allocIssue;
    const allocReady = lines.length > 0 && lines.every((l) => Boolean(live[l.key]?.alloc) && !live[l.key]?.loading);
    const topUpDue = mode === 'top_up' && (plan?.topUp ?? 0) > 0;
    const start = mode === 'top_up' ? topUpForm.date || todayIso() : startDate;

    // The top-up's receipt: everything Record payment asks for, and the amount must be the top-up.
    const paymentProblem = useMemo(() => {
        if (mode !== 'top_up' || !plan || plan.problem) return null;
        const f = topUpForm;
        if (!f.file) return 'Attach the investor’s top-up receipt.';
        if (!RECEIPT_TYPES.includes(f.file.type)) return 'The receipt must be a JPEG, PNG or PDF.';
        if (f.file.size > MAX_RECEIPT_BYTES) return 'The receipt must be at most 10 MB.';
        const amount = Number(f.amount);
        if (f.amount.trim() === '' || !Number.isFinite(amount) || amount <= 0) return 'Enter the amount on the receipt.';
        if (Math.round(amount * 100) !== Math.round(plan.topUp * 100)) return `The receipt says ${money(amount)}, but the top-up is ${money(plan.topUp)}. They must match: check the receipt, or change the units.`;
        if (!f.method) return 'Choose how the top-up was paid.';
        if (!f.date) return 'Enter the date the top-up was paid.';
        if (f.date > todayIso()) return 'The payment date cannot be in the future.';
        if (!f.transactionId.trim()) return 'Enter the transaction ID or reference.';
        if ((f.method === 'cash' || f.method === 'cheque') && (!f.collectionDate || !f.collectionLocation.trim())) return 'Enter when and where the cash or cheque was collected.';
        return null;
    }, [mode, plan, topUpForm]);

    const maturityOf = (l: LineDraft) => {
        const p = l.idProjects !== null ? projectById.get(l.idProjects) : undefined;
        return p && p.duration ? addTerm(start, p.duration, p.tenure) : null;
    };

    const setPct = (v: string) => {
        setProfitPct(v);
        const n = Number(v);
        setProfitAmount(v.trim() !== '' && Number.isFinite(n) ? String(Math.round(capital * n) / 100) : '');
    };
    const setAmount = (v: string) => {
        setProfitAmount(v);
        const n = Number(v);
        setProfitPct(v.trim() !== '' && Number.isFinite(n) && capital > 0 ? String(Math.round((n / capital) * 10000) / 100) : '');
    };

    const submit = async () => {
        if (!options || !plan || planProblem || paymentProblem) return;
        setSaving(true);
        setSaveError(null);
        try {
            const cashOrCheque = topUpForm.method === 'cash' || topUpForm.method === 'cheque';
            const payload = {
                idProjectInvestors: options.source.idProjectInvestors,
                mode,
                profitAmount: profit,
                profitPercentage: profitPct.trim() === '' ? null : Number(profitPct),
                lines: lines.map((l) => ({ idProjects: l.idProjects, units: l.units, raises: raisesOf(l, live[l.key]?.alloc ?? null), newPartners: newPartnersOf(l) })),
                useBalance: mode !== 'capital_only' && useBalance && balance > 0,
                startDate: mode === 'top_up' ? null : startDate,
                payoutDoneNow: mode === 'capital_only' && payoutDoneNow,
                notify,
                topUpPayment:
                    mode === 'top_up'
                        ? {
                              amount: Number(topUpForm.amount),
                              method: topUpForm.method,
                              date: topUpForm.date,
                              transactionId: topUpForm.transactionId.trim(),
                              ...(cashOrCheque ? { collectionDate: topUpForm.collectionDate, collectionLocation: topUpForm.collectionLocation.trim() } : {}),
                          }
                        : null,
            };
            // Multipart, so the top-up's receipt travels with the reinvestment.
            const fd = new FormData();
            fd.append('payload', JSON.stringify(payload));
            if (mode === 'top_up' && topUpForm.file) fd.append('proofOfPayment', topUpForm.file);
            const res = await fetch(API_URL + 'api/bookings/reinvestment', { method: 'POST', headers: { Authorization: 'Bearer ' + getCookie('saathi-token') }, body: fd });
            const body = await res.json();
            if (!res.ok) {
                setSaveError(String(body.message || 'Could not create the reinvestment.').replace(/<br>/g, ' '));
                // A project's partners filled up meanwhile: show its new split on the plan step.
                if (body.allocation && Number.isInteger(body.line) && lines[body.line]) {
                    onLive(lines[body.line].key, { alloc: body.allocation as AllocPlan, loading: false });
                    setStep('plan');
                }
                return;
            }
            setResult(body.data);
            setStep('done');
            onDone();
        } catch {
            setSaveError('Could not reach the server. Nothing was saved.');
        } finally {
            setSaving(false);
        }
    };

    const src = options?.source;
    const stepIndex = { profit: 0, plan: 1, review: 2, done: 3 }[step];
    const canReview = !planProblem && !paymentProblem && allocReady;

    return (
        <Modal show={open} onHide={onClose} size="xl" backdrop={saving ? 'static' : true} keyboard={!saving} aria-labelledby="reinvest-title">
            <div className="ui">
                <div className="tw-flex tw-items-start tw-justify-between tw-gap-4 tw-border-b tw-border-slate-100 tw-px-6 tw-py-4">
                    <div className="tw-min-w-0">
                        <h2 id="reinvest-title" className="tw-text-lg tw-font-semibold tw-text-slate-900">
                            Reinvest {src?.bookingRef ? `booking #${src.bookingRef}` : 'matured investment'}
                        </h2>
                        <p className="tw-mt-0.5 tw-text-sm tw-text-slate-500">
                            {src ? `${src.investor.fullName || 'Investor'} · ${src.project.projectName} · ${plural(src.units, 'unit')}` : ' '}
                        </p>
                    </div>
                    <button type="button" onClick={onClose} disabled={saving} className="tw-rounded-lg tw-p-1.5 tw-text-slate-400 hover:tw-bg-slate-100 hover:tw-text-slate-600" aria-label="Close">
                        <X className="tw-h-5 tw-w-5" aria-hidden />
                    </button>
                </div>

                {step !== 'done' && src?.eligible && (
                    <ol className="tw-flex tw-items-center tw-gap-2 tw-border-b tw-border-slate-100 tw-bg-slate-50/60 tw-px-6 tw-py-2.5 tw-text-xs tw-font-medium" aria-label="Steps">
                        {['What matured', 'How to reinvest', 'Review'].map((label, i) => (
                            <li key={label} className="tw-flex tw-items-center tw-gap-2">
                                {i > 0 && <span className="tw-h-px tw-w-6 tw-bg-slate-300" aria-hidden />}
                                <span
                                    className={cx(
                                        'tw-inline-flex tw-h-5 tw-w-5 tw-items-center tw-justify-center tw-rounded-full tw-text-[11px]',
                                        i === stepIndex ? 'tw-bg-brand-700 tw-text-white' : i < stepIndex ? 'tw-bg-brand-100 tw-text-brand-800' : 'tw-bg-slate-200 tw-text-slate-500',
                                    )}
                                >
                                    {i + 1}
                                </span>
                                <span className={i === stepIndex ? 'tw-text-slate-900' : 'tw-text-slate-500'} aria-current={i === stepIndex ? 'step' : undefined}>
                                    {label}
                                </span>
                            </li>
                        ))}
                    </ol>
                )}

                <div className="tw-px-6 tw-py-5">
                    {loadError && <p className="tw-rounded-xl tw-bg-rose-50 tw-px-4 tw-py-3 tw-text-sm tw-text-rose-800">{loadError}</p>}
                    {!options && !loadError && (
                        <div className="tw-space-y-3" aria-busy="true">
                            <Skeleton className="tw-h-5 tw-w-1/3" />
                            <Skeleton className="tw-h-24 tw-w-full" />
                        </div>
                    )}

                    {src && !src.eligible && (
                        <div className="tw-flex tw-gap-3 tw-rounded-xl tw-bg-amber-50 tw-px-4 tw-py-3 tw-text-sm tw-text-amber-900">
                            <TriangleAlert className="tw-mt-0.5 tw-h-4 tw-w-4 tw-shrink-0" aria-hidden />
                            <p>{src.reason}</p>
                        </div>
                    )}

                    {/* ---------------------------------------------------- step 1 */}
                    {src?.eligible && step === 'profit' && (
                        <div className="tw-grid tw-gap-6 md:tw-grid-cols-[minmax(0,1fr)_18rem]">
                            <div className="tw-space-y-5">
                                <div>
                                    <h3 className="tw-text-sm tw-font-semibold tw-text-slate-900">What matured</h3>
                                    <p className="tw-mt-0.5 tw-text-sm tw-text-slate-500">
                                        {src.maturityDate ? `Matured on ${date(src.maturityDate)}.` : 'Matured.'} The capital is what was recorded when it was booked.
                                    </p>
                                </div>
                                <div className="tw-grid tw-gap-4 sm:tw-grid-cols-2">
                                    <Field label="Actual profit (%)" hint={`Expected ${src.project.returnRangeMin}–${src.project.returnRangeMax}%: ${money(src.expectedProfit.min)}–${money(src.expectedProfit.max)}`}>
                                        <Input type="number" inputMode="decimal" min={0} step="any" placeholder="e.g. 8.25" value={profitPct} onChange={(e) => setPct(e.target.value)} autoFocus={!src.profitRecorded} />
                                    </Field>
                                    <Field label="Actual profit (BDT)" hint={src.profitRecorded ? 'Recorded when it was marked ready for withdrawal. Change it only to correct it.' : 'Fills in from the %, or type the exact amount.'}>
                                        <Input type="number" inputMode="decimal" min={0} step="any" placeholder="e.g. 16500" value={profitAmount} onChange={(e) => setAmount(e.target.value)} />
                                    </Field>
                                </div>
                                {profitAmount.trim() !== '' && !profitValid && <p className="tw-text-sm tw-text-rose-600">Enter a profit of 0 or more. A loss is settled with “Mark ready for withdrawal”, not here.</p>}
                            </div>
                            <dl className="tw-rounded-2xl tw-border tw-border-slate-200 tw-bg-slate-50/60 tw-p-4">
                                <Row label="Capital" value={money(capital)} />
                                <Row label="Profit" value={profitValid ? money(profit) : '—'} />
                                <div className="tw-my-1 tw-border-t tw-border-slate-200" />
                                <Row label="Total at maturity" value={profitValid ? money(capital + profit) : '—'} strong />
                                {balance !== 0 && <Row label="Already held for the investor" value={money(balance)} tone={balance > 0 ? 'sky' : 'amber'} />}
                            </dl>
                        </div>
                    )}

                    {/* ---------------------------------------------------- step 2 */}
                    {src?.eligible && step === 'plan' && options && (
                        <div className="tw-grid tw-gap-6 lg:tw-grid-cols-[minmax(0,1fr)_20rem]">
                            <div className="tw-space-y-5">
                                <div role="radiogroup" aria-label="How to reinvest" className="tw-grid tw-gap-3 md:tw-grid-cols-3">
                                    {(['capital_only', 'capital_profit', 'top_up'] as ReinvestMode[]).map((m) => {
                                        const t = MODE_TEXT[m];
                                        const Icon = t.icon;
                                        const active = mode === m;
                                        const modePool = capital + (profitValid ? profit : 0) + (m !== 'capital_only' && useBalance && balance > 0 ? balance : 0);
                                        return (
                                            <button
                                                key={m}
                                                type="button"
                                                role="radio"
                                                aria-checked={active}
                                                onClick={() => setMode(m)}
                                                className={cx(
                                                    'tw-flex tw-flex-col tw-gap-2 tw-rounded-2xl tw-border tw-p-4 tw-text-left tw-transition focus-visible:tw-outline-none focus-visible:tw-ring-2 focus-visible:tw-ring-brand-500',
                                                    active ? 'tw-border-brand-600 tw-bg-brand-50/60 tw-ring-1 tw-ring-brand-600' : 'tw-border-slate-200 tw-bg-white hover:tw-border-slate-300',
                                                )}
                                            >
                                                <span className="tw-flex tw-items-center tw-gap-2">
                                                    <span className={cx('tw-inline-flex tw-h-7 tw-w-7 tw-items-center tw-justify-center tw-rounded-lg', active ? 'tw-bg-brand-700 tw-text-white' : 'tw-bg-slate-100 tw-text-slate-500')}>
                                                        <Icon className="tw-h-4 tw-w-4" aria-hidden />
                                                    </span>
                                                    <span className="tw-text-sm tw-font-semibold tw-text-slate-900">{t.title}</span>
                                                </span>
                                                <span className="tw-text-xs tw-leading-5 tw-text-slate-500">{t.line}</span>
                                                <span className="tw-mt-auto tw-text-xs tw-font-medium tw-text-slate-700">
                                                    {m === 'capital_only' && (
                                                        <>
                                                            Places up to {money(capital)} · profit <span className="tw-text-amber-700">{money(profitValid ? profit : 0)}</span> paid out
                                                        </>
                                                    )}
                                                    {m === 'capital_profit' && <>Places up to {money(modePool)}</>}
                                                    {m === 'top_up' && (
                                                        <>
                                                            Places more than {money(modePool)} · <span className="tw-text-brand-700">investor pays the rest</span>
                                                        </>
                                                    )}
                                                </span>
                                            </button>
                                        );
                                    })}
                                </div>

                                <section className="tw-space-y-3" aria-label="Where the money goes">
                                    <div className="tw-flex tw-flex-wrap tw-items-end tw-justify-between tw-gap-2">
                                        <div>
                                            <h3 className="tw-text-sm tw-font-semibold tw-text-slate-900">Where the money goes</h3>
                                            <p className="tw-text-xs tw-text-slate-500">One booking; add a project when one alone does not fit the money.</p>
                                        </div>
                                        <PlacedMeter plan={plan} mode={mode} />
                                    </div>

                                    {lines.map((l, i) => (
                                        <ProjectLine
                                            key={l.key}
                                            draft={l}
                                            index={i}
                                            count={lines.length}
                                            projects={options.projects}
                                            taken={new Set(lines.filter((x) => x.key !== l.key).map((x) => x.idProjects))}
                                            sourceProjectId={src.project.idProjects}
                                            idProjectInvestors={src.idProjectInvestors}
                                            bounds={profitValid && l.idProjects !== null ? lineBounds(inputFor(lines), i) : null}
                                            mode={mode}
                                            live={live[l.key]}
                                            onLive={(v) => onLive(l.key, v)}
                                            onUpdate={(fn) => updateLine(l.key, fn)}
                                            onProject={(id) => setLineProject(l.key, id)}
                                            onRemove={() => removeLine(l.key)}
                                        />
                                    ))}

                                    <AddProject plan={plan} mode={mode} lines={lines} projects={options.projects} onAdd={addLine} />
                                </section>

                                <PaidBy
                                    src={src}
                                    plan={plan}
                                    mode={mode}
                                    form={topUpForm}
                                    setForm={setTopUpForm}
                                    problem={paymentProblem}
                                    startDate={startDate}
                                    setStartDate={setStartDate}
                                />

                                <div className="tw-space-y-2.5">
                                    {mode !== 'capital_only' && balance > 0 && (
                                        <label className="tw-flex tw-items-start tw-gap-2.5 tw-text-sm tw-text-slate-700">
                                            <input type="checkbox" className="tw-mt-0.5 tw-h-4 tw-w-4 tw-accent-brand-700" checked={useBalance} onChange={(e) => setUseBalance(e.target.checked)} />
                                            <span>
                                                Use the investor’s balance of <strong className="tw-font-semibold">{money(balance)}</strong> toward this investment
                                            </span>
                                        </label>
                                    )}
                                    {mode === 'capital_only' && plan && plan.payout > 0 && (
                                        <label className="tw-flex tw-items-start tw-gap-2.5 tw-text-sm tw-text-slate-700">
                                            <input type="checkbox" className="tw-mt-0.5 tw-h-4 tw-w-4 tw-accent-brand-700" checked={payoutDoneNow} onChange={(e) => setPayoutDoneNow(e.target.checked)} />
                                            <span>
                                                The {money(plan.payout)} has already been paid to the investor
                                                <span className="tw-block tw-text-xs tw-text-slate-500">Leave unticked to keep it in their balance as owed, and record the payout later.</span>
                                            </span>
                                        </label>
                                    )}
                                </div>
                            </div>

                            <PlanSummary
                                plan={plan}
                                lines={lines}
                                projectById={projectById}
                                problem={planProblem ?? paymentProblem}
                                topUpDue={topUpDue}
                                receiptReady={topUpDue && !paymentProblem}
                                start={start}
                                maturityOf={maturityOf}
                                payoutDoneNow={payoutDoneNow}
                            />
                        </div>
                    )}

                    {/* ---------------------------------------------------- step 3 */}
                    {src?.eligible && step === 'review' && plan && (
                        <ReviewStep
                            src={src}
                            plan={plan}
                            profit={profit}
                            lines={lines}
                            live={live}
                            projectById={projectById}
                            topUpDue={topUpDue}
                            form={topUpForm}
                            start={start}
                            maturityOf={maturityOf}
                            payoutDoneNow={payoutDoneNow}
                            notify={notify}
                            setNotify={setNotify}
                            saveError={saveError}
                            summary={
                                <PlanSummary
                                    plan={plan}
                                    lines={lines}
                                    projectById={projectById}
                                    problem={planProblem ?? paymentProblem}
                                    topUpDue={topUpDue}
                                    receiptReady={topUpDue && !paymentProblem}
                                    start={start}
                                    maturityOf={maturityOf}
                                    payoutDoneNow={payoutDoneNow}
                                />
                            }
                        />
                    )}

                    {/* ---------------------------------------------------- done */}
                    {step === 'done' && result && <DoneStep result={result} />}
                </div>

                <div className="tw-flex tw-items-center tw-justify-between tw-gap-3 tw-border-t tw-border-slate-100 tw-bg-slate-50/60 tw-px-6 tw-py-3">
                    <div>
                        {(step === 'plan' || step === 'review') && (
                            <Button variant="ghost" onClick={() => setStep(step === 'review' ? 'plan' : 'profit')} disabled={saving}>
                                <ArrowLeft className="tw-h-4 tw-w-4" aria-hidden /> Back
                            </Button>
                        )}
                    </div>
                    <div className="tw-flex tw-gap-2">
                        {step === 'done' && result ? (
                            <>
                                <Button variant="secondary" onClick={onClose}>
                                    Close
                                </Button>
                                <Link href={`/bookings/details/${result.newBookingId}`} className="tw-inline-flex tw-items-center tw-gap-2 tw-rounded-xl tw-bg-brand-700 tw-px-4 tw-py-2 tw-text-sm tw-font-semibold tw-text-white hover:tw-bg-brand-600" onClick={onClose}>
                                    Open booking #{result.newBookingRef} <ArrowRight className="tw-h-4 tw-w-4" aria-hidden />
                                </Link>
                            </>
                        ) : (
                            <>
                                <Button variant="secondary" onClick={onClose} disabled={saving}>
                                    Cancel
                                </Button>
                                {src?.eligible && step === 'profit' && (
                                    <Button variant="primary" onClick={() => setStep('plan')} disabled={!profitValid}>
                                        Next <ArrowRight className="tw-h-4 tw-w-4" aria-hidden />
                                    </Button>
                                )}
                                {src?.eligible && step === 'plan' && (
                                    <Button variant="primary" onClick={() => setStep('review')} disabled={!canReview}>
                                        Review <ArrowRight className="tw-h-4 tw-w-4" aria-hidden />
                                    </Button>
                                )}
                                {src?.eligible && step === 'review' && (
                                    <Button variant="primary" onClick={submit} disabled={saving || !canReview}>
                                        {saving && <Loader2 className="tw-h-4 tw-w-4 tw-animate-spin" aria-hidden />}
                                        {topUpDue ? 'Record top-up and create booking' : 'Create reinvestment booking'}
                                    </Button>
                                )}
                            </>
                        )}
                    </div>
                </div>
            </div>
        </Modal>
    );
}

/* ================================================================ parts === */

/** How much of the money the projects use, and what is left or added. */
function PlacedMeter({ plan, mode }: { plan: ReinvestPlan | null; mode: ReinvestMode }) {
    if (!plan) return null;
    const left = Math.round((plan.available - plan.investment) * 100) / 100;
    const share = plan.available > 0 ? Math.min(100, (Math.min(plan.investment, plan.available) / plan.available) * 100) : 0;
    const over = mode === 'top_up' && plan.topUp > 0;
    return (
        <div className="tw-min-w-[14rem] tw-text-right" aria-live="polite">
            <p className="tw-text-xs tw-text-slate-600">
                Placed <strong className="tw-font-semibold tw-tabular-nums tw-text-slate-900">{money(plan.investment)}</strong>
                {mode === 'top_up' ? (
                    over ? (
                        <>
                            {' '}
                            · top-up <strong className="tw-font-semibold tw-tabular-nums tw-text-brand-700">{money(plan.topUp)}</strong>
                        </>
                    ) : (
                        <> · needs more than {money(plan.available)}</>
                    )
                ) : (
                    <>
                        {' '}
                        of {money(plan.available)}
                        {left > 0 ? (
                            <>
                                {' '}
                                · <span className={mode === 'capital_only' ? 'tw-text-amber-700' : 'tw-text-sky-700'}>{money(left)} left</span>
                            </>
                        ) : left === 0 ? (
                            <> · all placed</>
                        ) : null}
                    </>
                )}
            </p>
            <div className="tw-mt-1 tw-flex tw-h-1.5 tw-overflow-hidden tw-rounded-full tw-bg-slate-200" aria-hidden>
                <div className={cx('tw-h-full', left < 0 && mode !== 'top_up' ? 'tw-bg-rose-500' : 'tw-bg-brand-600')} style={{ width: `${over ? (plan.available / plan.investment) * 100 : share}%` }} />
                {over && <div className="tw-h-full tw-bg-brand-300" style={{ width: `${(plan.topUp / plan.investment) * 100}%` }} />}
            </div>
        </div>
    );
}

/** Add a project: a plain button, and the open projects that fit what is left. */
function AddProject({
    plan,
    mode,
    lines,
    projects,
    onAdd,
}: {
    plan: ReinvestPlan | null;
    mode: ReinvestMode;
    lines: LineDraft[];
    projects: ProjectOption[];
    onAdd: (idProjects?: number, units?: number) => void;
}) {
    const taken = new Set(lines.map((l) => l.idProjects));
    const free = projects.filter((p) => !taken.has(p.idProjects));
    const full = lines.length >= MAX_REINVEST_LINES;
    const left = plan ? Math.round((plan.available - plan.investment) * 100) / 100 : 0;

    const fits = useMemo(() => {
        if (!plan || full || left <= 0) return [];
        return free
            .map((p) => {
                const V = p.unitInvestmentValue;
                if (V <= 0) return null;
                // Capital options: as many units as fit. Top-up: just past what is covered.
                const units = mode === 'top_up' ? Math.floor(left / V) + 1 : Math.floor(left / V);
                if (units < 1 || (p.remainingUnits !== null && p.remainingUnits < units)) return null;
                const amount = units * V;
                return { p, units, amount, rest: Math.max(0, left - amount), topUp: Math.max(0, amount - left) };
            })
            .filter((x): x is NonNullable<typeof x> => x !== null)
            .sort((a, b) => (mode === 'top_up' ? a.topUp - b.topUp : a.rest - b.rest))
            .slice(0, 3);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [plan, mode, full, left, projects, lines]);

    return (
        <div className="tw-space-y-2">
            {fits.length > 0 && (
                <div className="tw-rounded-xl tw-border tw-border-dashed tw-border-slate-300 tw-bg-slate-50/60 tw-p-3">
                    <p className="tw-text-xs tw-text-slate-600">
                        {mode === 'top_up' ? (
                            <>
                                <strong className="tw-font-semibold tw-text-slate-800">{money(left)}</strong> is left before a top-up. Add a project:
                            </>
                        ) : (
                            <>
                                <strong className="tw-font-semibold tw-text-slate-800">{money(left)}</strong> is not placed yet
                                {mode === 'capital_profit' ? ' (it would stay in the investor’s balance)' : ' (it would be paid out with the profit)'}. Projects that fit:
                            </>
                        )}
                    </p>
                    <div className="tw-mt-2 tw-flex tw-flex-wrap tw-gap-2">
                        {fits.map((f) => (
                            <button
                                key={f.p.idProjects}
                                type="button"
                                onClick={() => onAdd(f.p.idProjects, f.units)}
                                className="tw-inline-flex tw-items-center tw-gap-1.5 tw-rounded-lg tw-border tw-border-slate-200 tw-bg-white tw-px-2.5 tw-py-1.5 tw-text-xs tw-text-slate-700 tw-shadow-sm hover:tw-border-brand-400 hover:tw-text-brand-800"
                            >
                                <Plus className="tw-h-3.5 tw-w-3.5" aria-hidden />
                                <span className="tw-font-semibold">{f.p.projectName}</span>
                                <span className="tw-tabular-nums">
                                    × {f.units} = {money(f.amount)}
                                </span>
                                <span className={cx('tw-tabular-nums', mode === 'top_up' ? 'tw-text-brand-700' : f.rest === 0 ? 'tw-text-emerald-700' : 'tw-text-slate-500')}>
                                    {mode === 'top_up' ? `· top-up ${money(f.topUp)}` : f.rest === 0 ? '· exact' : `· leaves ${money(f.rest)}`}
                                </span>
                            </button>
                        ))}
                    </div>
                </div>
            )}
            <Button size="sm" variant="secondary" onClick={() => onAdd()} disabled={full || free.length === 0}>
                <Plus className="tw-h-3.5 tw-w-3.5" aria-hidden /> Add another project
                {full ? ` (at most ${MAX_REINVEST_LINES})` : free.length === 0 ? ' (no other open project)' : ''}
            </Button>
        </div>
    );
}

/** One project of the new booking: project, units, amount, and its partners. */
function ProjectLine({
    draft,
    index,
    count,
    projects,
    taken,
    sourceProjectId,
    idProjectInvestors,
    bounds,
    mode,
    live,
    onLive,
    onUpdate,
    onProject,
    onRemove,
}: {
    draft: LineDraft;
    index: number;
    count: number;
    projects: ProjectOption[];
    taken: Set<number | null>;
    sourceProjectId: number;
    idProjectInvestors: number;
    bounds: { min: number; max: number | null } | null;
    mode: ReinvestMode;
    live: LineLive | undefined;
    onLive: (v: LineLive) => void;
    onUpdate: (fn: (d: LineDraft) => Partial<LineDraft>) => void;
    onProject: (id: number | null) => void;
    onRemove: () => void;
}) {
    const project = projects.find((p) => p.idProjects === draft.idProjects) ?? null;
    const alloc = live?.alloc ?? null;
    const loading = live?.loading ?? false;
    const [raiseOpen, setRaiseOpen] = useState(Object.keys(draft.raises).length > 0 || draft.newPartners.length > 0);
    const [candidates, setCandidates] = useState<Candidate[] | null>(null);

    // A different project: its own partner candidates, editor closed.
    const lastProject = useRef(draft.idProjects);
    useEffect(() => {
        if (lastProject.current === draft.idProjects) return;
        lastProject.current = draft.idProjects;
        setCandidates(null);
        setRaiseOpen(false);
    }, [draft.idProjects]);

    // Partners who could be added, fetched the first time the editor opens.
    useEffect(() => {
        if (!raiseOpen || !draft.idProjects || candidates !== null) return;
        let alive = true;
        fetch(`/api/bookings/reinvestment/candidates?idProjects=${draft.idProjects}`, getRequestOptions())
            .then((r) => r.json())
            .then((body) => alive && setCandidates(Array.isArray(body?.data) ? body.data : []))
            .catch(() => alive && setCandidates([]));
        return () => {
            alive = false;
        };
    }, [raiseOpen, draft.idProjects, candidates]);

    // `alloc` only supplies each partner's saved capacity, which does not
    // change while the project stays the same.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    const raisesList = useMemo(() => raisesOf(draft, alloc), [draft.raises, alloc?.partners.length, draft.idProjects]);
    const raisesKey = JSON.stringify(raisesList);
    // eslint-disable-next-line react-hooks/exhaustive-deps
    const newPartnersList = useMemo(() => newPartnersOf(draft), [draft.newPartners]);
    const newPartnersKey = JSON.stringify(newPartnersList);

    // How the units split across the partners, from the server (same rule as the save).
    useEffect(() => {
        if (!draft.idProjects || draft.units < 1) return;
        let alive = true;
        onLive({ alloc, loading: true });
        const timer = setTimeout(() => {
            fetch(
                API_URL + 'api/bookings/reinvestment/allocation',
                postRequestOptions({ idProjectInvestors, idProjects: draft.idProjects, units: draft.units, raises: raisesList, newPartners: newPartnersList }),
            )
                .then(async (r) => ({ ok: r.ok, body: await r.json() }))
                .then(({ ok, body }) => {
                    if (alive) onLive({ alloc: ok ? (body.data as AllocPlan) : blankAlloc(draft.units, String(body.message || 'Could not work out the partners.')), loading: false });
                })
                .catch(() => {
                    if (alive) onLive({ alloc: blankAlloc(draft.units, 'Could not reach the server to work out the partners.'), loading: false });
                });
        }, 250);
        return () => {
            alive = false;
            clearTimeout(timer);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [draft.idProjects, draft.units, raisesKey, newPartnersKey]);

    /** Adds the missing room, one unit of capacity at a time round the partners. */
    const fillShortfall = () => {
        if (!alloc) return;
        const need = Math.max(alloc.shortfall, alloc.code === 'project_total' && alloc.projectLeft !== null ? draft.units - alloc.projectLeft : 0);
        const caps = alloc.partners
            .filter((p) => p.capacity > 0)
            .map((p) => ({ id: p.idProjectPartners, cap: Math.max(p.capacity, Math.floor(Number(draft.raises[p.idProjectPartners] ?? p.plannedCapacity)) || p.capacity) }));
        if (need <= 0 || !caps.length) return;
        for (let i = 0; i < need; i += 1) caps[i % caps.length].cap += 1;
        onUpdate(() => ({ raises: Object.fromEntries(caps.map((c) => [c.id, String(c.cap)])) }));
    };

    const setRaises: React.Dispatch<React.SetStateAction<Record<number, string>>> = (v) => onUpdate((d) => ({ raises: typeof v === 'function' ? v(d.raises) : v }));
    const setNewPartners: React.Dispatch<React.SetStateAction<NewPartnerRow[]>> = (v) => onUpdate((d) => ({ newPartners: typeof v === 'function' ? v(d.newPartners) : v }));
    const amount = project ? project.unitInvestmentValue * Math.max(0, draft.units) : 0;
    const hint = bounds ? (mode === 'top_up' ? (count > 1 ? null : `At least ${bounds.min}`) : bounds.max !== null ? `Up to ${bounds.max}` : null) : null;

    return (
        <section className="tw-rounded-2xl tw-border tw-border-slate-200 tw-bg-white" aria-label={project ? `Project ${index + 1}: ${project.projectName}` : `Project ${index + 1}`}>
            <div className="tw-flex tw-flex-wrap tw-items-end tw-gap-x-4 tw-gap-y-3 tw-border-b tw-border-slate-100 tw-p-4">
                <Field label={count > 1 ? `Project ${index + 1}` : 'Project'} className="tw-min-w-[16rem] tw-flex-1">
                    <Select value={draft.idProjects ?? ''} onChange={(e) => onProject(Number(e.target.value) || null)}>
                        {projects.length === 0 && <option value="">No project is open for new money</option>}
                        {draft.idProjects === null && projects.length > 0 && <option value="">Choose a project…</option>}
                        {projects.map((p) => (
                            <option key={p.idProjects} value={p.idProjects} disabled={taken.has(p.idProjects)}>
                                {p.projectName} · {bdtExact(p.unitInvestmentValue)}/unit · {p.duration} {p.tenure} · {p.returnRangeMin}–{p.returnRangeMax}%
                                {p.remainingUnits !== null ? ` · ${p.remainingUnits} left` : ''}
                                {p.idProjects === sourceProjectId ? ' (same project)' : ''}
                                {taken.has(p.idProjects) ? ' (already added)' : ''}
                            </option>
                        ))}
                    </Select>
                </Field>
                <Field label="Units" hint={hint ?? undefined}>
                    <div className="tw-flex tw-items-center tw-gap-2">
                        <Button size="sm" variant="secondary" onClick={() => onUpdate((d) => ({ units: Math.max(1, d.units - 1) }))} aria-label="One unit less">
                            <Minus className="tw-h-3.5 tw-w-3.5" aria-hidden />
                        </Button>
                        <div className="tw-w-20">
                            <Input
                                type="number"
                                min={1}
                                step={1}
                                value={draft.units || ''}
                                onChange={(e) => {
                                    const units = Math.max(0, Math.floor(Number(e.target.value) || 0));
                                    onUpdate(() => ({ units }));
                                }}
                                className="tw-text-center"
                                aria-label={`Units of ${project?.projectName ?? 'this project'}`}
                            />
                        </div>
                        <Button size="sm" variant="secondary" onClick={() => onUpdate((d) => ({ units: d.units + 1 }))} aria-label="One unit more">
                            <Plus className="tw-h-3.5 tw-w-3.5" aria-hidden />
                        </Button>
                    </div>
                </Field>
                <div className="tw-pb-1.5 tw-text-right">
                    <p className="tw-text-xs tw-text-slate-500">{project ? `${Math.max(0, draft.units)} × ${bdtExact(project.unitInvestmentValue)}` : 'Amount'}</p>
                    <p className="tw-text-base tw-font-semibold tw-tabular-nums tw-text-slate-900">{money(amount)}</p>
                </div>
                {count > 1 && (
                    <button
                        type="button"
                        onClick={onRemove}
                        aria-label={`Remove ${project?.projectName ?? 'this project'}`}
                        className="tw-mb-1.5 tw-rounded-lg tw-p-1.5 tw-text-slate-400 hover:tw-bg-rose-50 hover:tw-text-rose-600"
                    >
                        <X className="tw-h-4 tw-w-4" aria-hidden />
                    </button>
                )}
            </div>
            {draft.idProjects !== null && (
                <div className="tw-p-4">
                    <PartnerSplit
                        alloc={alloc}
                        loading={loading}
                        raises={draft.raises}
                        setRaises={setRaises}
                        raiseOpen={raiseOpen}
                        setRaiseOpen={setRaiseOpen}
                        onFill={fillShortfall}
                        newPartners={draft.newPartners}
                        setNewPartners={setNewPartners}
                        candidates={candidates}
                        suggested={Math.max(1, alloc?.shortfall ?? 0)}
                        bare
                    />
                </div>
            )}
        </section>
    );
}

/** Where the new booking's money comes from: carried over (with its evidence) and, with a top-up, the investor's receipt. */
function PaidBy({
    src,
    plan,
    mode,
    form,
    setForm,
    problem,
    startDate,
    setStartDate,
}: {
    src: Options['source'];
    plan: ReinvestPlan | null;
    mode: ReinvestMode;
    form: TopUpForm;
    setForm: React.Dispatch<React.SetStateAction<TopUpForm>>;
    problem: string | null;
    startDate: string;
    setStartDate: (v: string) => void;
}) {
    if (!plan) return null;
    const set = (patch: Partial<TopUpForm>) => setForm((f) => ({ ...f, ...patch }));
    const cashOrCheque = form.method === 'cash' || form.method === 'cheque';
    const check = src.receipt?.check ?? null;
    const topUp = mode === 'top_up';
    const sums = topUp && plan.topUp > 0;
    return (
        <section className="tw-rounded-2xl tw-border tw-border-slate-200 tw-bg-white tw-p-4" aria-label="How it is paid">
            <h3 className="tw-text-sm tw-font-semibold tw-text-slate-900">How the {money(plan.investment)} is paid</h3>

            <div className="tw-mt-3 tw-flex tw-flex-wrap tw-items-start tw-justify-between tw-gap-3 tw-rounded-xl tw-bg-slate-50 tw-px-3 tw-py-2.5">
                <div className="tw-min-w-0 tw-text-sm">
                    <p className="tw-font-medium tw-text-slate-900">
                        <Repeat className="tw-mr-1.5 tw-inline tw-h-3.5 tw-w-3.5 tw-text-violet-600" aria-hidden />
                        Carried over from{' '}
                        {src.idProjectInvestmentBookings ? (
                            <Link href={`/bookings/details/${src.idProjectInvestmentBookings}`} target="_blank" className="tw-text-brand-700 hover:tw-text-brand-600">
                                booking #{src.bookingRef ?? src.idProjectInvestmentBookings}
                            </Link>
                        ) : (
                            'the matured investment'
                        )}
                    </p>
                    <p className="tw-mt-0.5 tw-text-xs tw-text-slate-500">
                        Capital {money(plan.fromCapital)}
                        {plan.fromProfit > 0 ? ` + profit ${money(plan.fromProfit)}` : ''}
                        {plan.fromBalance > 0 ? ` + balance ${money(plan.fromBalance)}` : ''}. No new money: the matured booking’s receipt stands for it.
                    </p>
                    <p className="tw-mt-1 tw-flex tw-flex-wrap tw-items-center tw-gap-x-3 tw-gap-y-1 tw-text-xs">
                        {src.receipt?.onFile && src.idProjectInvestmentBookings ? (
                            <a href={`/api/files/proof-of-payment/${src.idProjectInvestmentBookings}`} target="_blank" rel="noreferrer" className="tw-inline-flex tw-items-center tw-gap-1 tw-font-medium tw-text-brand-700 hover:tw-text-brand-600">
                                <FileText className="tw-h-3.5 tw-w-3.5" aria-hidden /> Receipt on file
                            </a>
                        ) : (
                            <span className="tw-text-amber-700">No receipt on file for that booking</span>
                        )}
                        {check && (
                            <span
                                className={cx(
                                    'tw-inline-flex tw-items-center tw-gap-1 tw-font-medium',
                                    check.result === 'verified' ? 'tw-text-emerald-700' : check.result === 'partial' ? 'tw-text-amber-700' : 'tw-text-rose-700',
                                )}
                            >
                                <BadgeCheck className="tw-h-3.5 tw-w-3.5" aria-hidden />
                                {check.result === 'verified' ? 'Verified' : check.result === 'partial' ? 'Partly verified' : 'Not found in the bank report'}
                                {check.result === 'verified' ? ` (${check.method.replace('_', ' ')})` : ''}
                            </span>
                        )}
                    </p>
                </div>
                <p className="tw-text-sm tw-font-semibold tw-tabular-nums tw-text-slate-900">{money(plan.reinvested)}</p>
            </div>

            {topUp ? (
                <div className="tw-mt-3 tw-rounded-xl tw-border tw-border-brand-200 tw-bg-brand-50/40 tw-px-3 tw-py-3">
                    <div className="tw-flex tw-flex-wrap tw-items-baseline tw-justify-between tw-gap-2">
                        <p className="tw-text-sm tw-font-medium tw-text-slate-900">
                            <PiggyBank className="tw-mr-1.5 tw-inline tw-h-3.5 tw-w-3.5 tw-text-brand-700" aria-hidden />
                            Top-up from the investor: attach the receipt
                        </p>
                        <p className="tw-text-sm tw-font-semibold tw-tabular-nums tw-text-brand-700">{sums ? money(plan.topUp) : '—'}</p>
                    </div>
                    <div className="tw-mt-3 tw-grid tw-gap-3 sm:tw-grid-cols-2">
                        <Field label="Receipt (JPEG, PNG or PDF, up to 10 MB)" className="sm:tw-col-span-2">
                            <FileInput accept="image/jpeg,image/png,application/pdf" onChange={(e) => set({ file: e.target.files?.[0] ?? null })} />
                        </Field>
                        <Field label="Amount on the receipt (BDT)" hint={sums ? `Must be ${money(plan.topUp)}, the top-up.` : 'The top-up shows once the projects pass what is carried over.'}>
                            <Input type="number" inputMode="decimal" min={0} step="any" value={form.amount} onChange={(e) => set({ amount: e.target.value })} placeholder={sums ? String(plan.topUp) : ''} />
                        </Field>
                        <Field label="Paid by">
                            <Select value={form.method} onChange={(e) => set({ method: e.target.value as PayMethod })}>
                                <option value="">Choose…</option>
                                {METHODS.map((m) => (
                                    <option key={m.value} value={m.value}>
                                        {m.label}
                                    </option>
                                ))}
                            </Select>
                        </Field>
                        <Field label="Paid on" hint="The new investment starts on this date.">
                            <Input type="date" max={todayIso()} value={form.date} onChange={(e) => set({ date: e.target.value })} />
                        </Field>
                        <Field label="Transaction ID or reference">
                            <Input value={form.transactionId} onChange={(e) => set({ transactionId: e.target.value })} maxLength={250} placeholder="e.g. FT2633712345" />
                        </Field>
                        {cashOrCheque && (
                            <>
                                <Field label="Collected on">
                                    <Input type="datetime-local" value={form.collectionDate} onChange={(e) => set({ collectionDate: e.target.value })} />
                                </Field>
                                <Field label="Collected at">
                                    <Input value={form.collectionLocation} onChange={(e) => set({ collectionLocation: e.target.value })} maxLength={250} placeholder="e.g. Gulshan office" />
                                </Field>
                            </>
                        )}
                    </div>
                    {sums && (
                        <p
                            className={cx(
                                'tw-mt-3 tw-flex tw-items-start tw-gap-2 tw-rounded-lg tw-px-3 tw-py-2 tw-text-xs',
                                problem ? 'tw-bg-amber-50 tw-text-amber-900' : 'tw-bg-emerald-50 tw-text-emerald-900',
                            )}
                            aria-live="polite"
                        >
                            {problem ? <TriangleAlert className="tw-mt-0.5 tw-h-3.5 tw-w-3.5 tw-shrink-0" aria-hidden /> : <CheckCircle2 className="tw-mt-0.5 tw-h-3.5 tw-w-3.5 tw-shrink-0" aria-hidden />}
                            <span>
                                {money(plan.reinvested)} carried over + {money(plan.topUp)} top-up = <strong className="tw-font-semibold">{money(plan.investment)}</strong>
                                {problem ? `. ${problem}` : ', the new booking. Recorded and confirmed together.'}
                            </span>
                        </p>
                    )}
                </div>
            ) : (
                <div className="tw-mt-3 tw-grid tw-gap-3 sm:tw-grid-cols-2">
                    <Field label="Starts on" hint="Usually today. The maturity is counted from this date.">
                        <Input type="date" max={todayIso()} value={startDate} onChange={(e) => setStartDate(e.target.value || todayIso())} />
                    </Field>
                </div>
            )}
        </section>
    );
}

function PlanSummary({
    plan,
    lines,
    projectById,
    problem,
    topUpDue,
    receiptReady,
    start,
    maturityOf,
    payoutDoneNow,
}: {
    plan: ReinvestPlan | null;
    lines: LineDraft[];
    projectById: Map<number, ProjectOption>;
    problem: string | null;
    topUpDue: boolean;
    receiptReady: boolean;
    start: string;
    maturityOf: (l: LineDraft) => string | null;
    payoutDoneNow: boolean;
}) {
    const named = lines.map((l) => ({ l, p: l.idProjects !== null ? projectById.get(l.idProjects) : undefined }));
    const maturities = Array.from(new Set(lines.map(maturityOf).filter(Boolean)));
    return (
        <aside className="tw-h-fit tw-rounded-2xl tw-border tw-border-slate-200 tw-bg-slate-50/60 tw-p-4 lg:tw-sticky lg:tw-top-0" aria-live="polite">
            <h3 className="tw-text-xs tw-font-semibold tw-uppercase tw-tracking-wider tw-text-slate-500">Summary</h3>
            {!plan ? (
                <p className="tw-mt-2 tw-text-sm tw-text-slate-500">Enter the profit first.</p>
            ) : (
                <dl className="tw-mt-2">
                    <Row label={lines.length > 1 ? `New investment (${lines.length} projects)` : 'New investment'} value={money(plan.investment)} strong />
                    {named.map(({ l, p }) => (
                        <Row key={l.key} sub label={p ? `${p.projectName} · ${Math.max(0, l.units)} × ${bdtExact(p.unitInvestmentValue)}` : 'Choose a project'} value={money(p ? p.unitInvestmentValue * Math.max(0, l.units) : 0)} />
                    ))}
                    <div className="tw-my-1 tw-border-t tw-border-slate-200" />
                    <Row label="From the capital" value={money(plan.fromCapital)} />
                    {plan.fromProfit > 0 && <Row label="From the profit" value={money(plan.fromProfit)} />}
                    {plan.fromBalance > 0 && <Row label="From the investor’s balance" value={money(plan.fromBalance)} />}
                    {topUpDue && <Row label="Investor pays (top-up)" value={money(plan.topUp)} tone="brand" />}
                    {plan.payout > 0 && <Row label={payoutDoneNow ? 'Paid out to the investor' : 'Owed to the investor (payout)'} value={money(plan.payout)} tone="amber" />}
                    {plan.kept > 0 && <Row label="Kept in the investor’s balance" value={money(plan.kept)} tone="sky" />}
                    <div className="tw-my-1 tw-border-t tw-border-slate-200" />
                    <Row label="Starts" value={date(start)} />
                    {maturities.length <= 1 ? (
                        <Row label="Matures" value={maturities[0] ? date(maturities[0] as string) : '—'} />
                    ) : (
                        <>
                            <Row label="Matures" value="" />
                            {named.map(({ l, p }) => (
                                <Row key={l.key} sub label={p?.projectName ?? 'Project'} value={maturityOf(l) ? date(maturityOf(l) as string) : '—'} />
                            ))}
                        </>
                    )}
                </dl>
            )}
            {problem && (
                <p className="tw-mt-3 tw-flex tw-gap-2 tw-rounded-xl tw-bg-amber-50 tw-px-3 tw-py-2 tw-text-xs tw-text-amber-900">
                    <TriangleAlert className="tw-mt-0.5 tw-h-3.5 tw-w-3.5 tw-shrink-0" aria-hidden />
                    {problem}
                </p>
            )}
            {plan && !problem && topUpDue && (receiptReady ? <Pill tone="green">Top-up receipt attached</Pill> : <Pill tone="amber">Attach the top-up receipt</Pill>)}
        </aside>
    );
}

function ReviewStep({
    src,
    plan,
    profit,
    lines,
    live,
    projectById,
    topUpDue,
    form,
    start,
    maturityOf,
    payoutDoneNow,
    notify,
    setNotify,
    saveError,
    summary,
}: {
    src: Options['source'];
    plan: ReinvestPlan;
    profit: number;
    lines: LineDraft[];
    live: Record<number, LineLive>;
    projectById: Map<number, ProjectOption>;
    topUpDue: boolean;
    form: TopUpForm;
    start: string;
    maturityOf: (l: LineDraft) => string | null;
    payoutDoneNow: boolean;
    notify: boolean;
    setNotify: (v: boolean) => void;
    saveError: string | null;
    summary: React.ReactNode;
}) {
    // A small preview of an image receipt, to check it against the amount once more.
    const [preview, setPreview] = useState<string | null>(null);
    useEffect(() => {
        if (!topUpDue || !form.file || !form.file.type.startsWith('image/')) {
            setPreview(null);
            return;
        }
        const url = URL.createObjectURL(form.file);
        setPreview(url);
        return () => URL.revokeObjectURL(url);
    }, [topUpDue, form.file]);
    const method = METHODS.find((m) => m.value === form.method)?.label ?? form.method;

    return (
        <div className="tw-grid tw-gap-6 lg:tw-grid-cols-[minmax(0,1fr)_20rem]">
            <div className="tw-space-y-4 tw-text-sm tw-leading-6 tw-text-slate-700">
                <h3 className="tw-text-sm tw-font-semibold tw-text-slate-900">What will happen</h3>
                <ul className="tw-list-disc tw-space-y-1.5 tw-pl-5">
                    <li>
                        Booking #{src.bookingRef} is closed as <strong>reinvested</strong>, with a profit of {money(profit)}.
                    </li>
                    <li>
                        A new booking of <strong>{money(plan.investment)}</strong> is created on {src.investor.fullName || 'the investor'}’s account
                        {lines.length > 1 ? `, in ${lines.length} projects:` : ':'}
                        <ul className="tw-mt-1 tw-list-[circle] tw-space-y-1 tw-pl-5">
                            {lines.map((l) => {
                                const p = l.idProjects !== null ? projectById.get(l.idProjects) : undefined;
                                const alloc = live[l.key]?.alloc;
                                const raises = raisesOf(l, alloc ?? null);
                                const added = newPartnersOf(l);
                                const m = maturityOf(l);
                                return (
                                    <li key={l.key}>
                                        {plural(l.units, 'unit')} of <strong>{p?.projectName}</strong> ({money((p?.unitInvestmentValue ?? 0) * l.units)}), matures {m ? date(m) : '—'}.
                                        {alloc && alloc.allocations.length > 0 && (
                                            <span className="tw-block tw-text-xs tw-text-slate-500">
                                                Partners:{' '}
                                                {alloc.partners
                                                    .filter((x) => x.units > 0)
                                                    .map((x) => `${x.fullName} (${x.units})`)
                                                    .join(', ')}
                                            </span>
                                        )}
                                        {alloc && raises.length > 0 && (
                                            <span className="tw-block tw-text-xs tw-text-slate-500">
                                                Capacity raised:{' '}
                                                {raises
                                                    .map((r) => {
                                                        const x = alloc.partners.find((y) => y.idProjectPartners === r.idProjectPartners);
                                                        return `${x?.fullName ?? 'Partner'} ${x?.capacity ?? '?'} → ${r.capacity}`;
                                                    })
                                                    .join(', ')}
                                                {alloc.projectTotal ? `; the project total goes from ${alloc.projectTotal.from} to ${alloc.projectTotal.to} units` : ''}.
                                            </span>
                                        )}
                                        {added.length > 0 && (
                                            <span className="tw-block tw-text-xs tw-text-slate-500">
                                                Assigned to {p?.projectName}: {added.map((r) => `${l.newPartners.find((x) => x.idUsers === r.idUsers)?.fullName ?? 'Partner'} (capacity ${r.capacity})`).join(', ')}.
                                            </span>
                                        )}
                                    </li>
                                );
                            })}
                        </ul>
                    </li>
                    <li>
                        Paid by {money(plan.reinvested)} carried over from booking #{src.bookingRef}
                        {topUpDue ? (
                            <>
                                {' '}
                                and a <strong>top-up of {money(plan.topUp)}</strong>: receipt {form.file?.name ? `“${form.file.name}”` : ''}, {method}, ref {form.transactionId.trim()}, paid {date(form.date)}.
                            </>
                        ) : (
                            '. No new money.'
                        )}
                    </li>
                    <li>
                        It is <strong>confirmed now</strong> and starts on {date(start)}.
                    </li>
                    {plan.payout > 0 && (
                        <li>
                            {money(plan.payout)} is owed to the investor{payoutDoneNow ? ' and recorded as paid.' : ': it stays in their balance until you record the payout.'}
                        </li>
                    )}
                    {plan.kept > 0 && <li>{money(plan.kept)} is kept in the investor’s balance, to be paid out or used toward a later investment.</li>}
                    {plan.fromBalance > 0 && <li>{money(plan.fromBalance)} of their balance is used toward this investment.</li>}
                </ul>
                {preview && (
                    <figure className="tw-w-48 tw-overflow-hidden tw-rounded-xl tw-border tw-border-slate-200 tw-bg-white">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={preview} alt="Top-up receipt" className="tw-h-40 tw-w-full tw-object-cover" />
                        <figcaption className="tw-px-2 tw-py-1 tw-text-[11px] tw-text-slate-500">Top-up receipt, {money(Number(form.amount))}</figcaption>
                    </figure>
                )}
                <label className="tw-flex tw-items-start tw-gap-2.5 tw-rounded-xl tw-border tw-border-slate-200 tw-bg-white tw-p-3">
                    <input type="checkbox" className="tw-mt-1 tw-h-4 tw-w-4 tw-accent-brand-700" checked={notify} onChange={(e) => setNotify(e.target.checked)} />
                    <span>
                        <span className="tw-font-medium tw-text-slate-900">Tell the investor</span>
                        <span className="tw-block tw-text-xs tw-text-slate-500">
                            {topUpDue ? 'They are told the reinvestment is active and the top-up was received. ' : 'They are told the reinvestment is active. '}
                            By {[src.investor.channels.sms && 'SMS', src.investor.channels.email && 'email', 'the app (if push is working)'].filter(Boolean).join(', ')}.
                        </span>
                    </span>
                </label>
                {saveError && (
                    <p className="tw-rounded-xl tw-bg-rose-50 tw-px-4 tw-py-3 tw-text-sm tw-text-rose-800" role="alert">
                        {saveError}
                    </p>
                )}
            </div>
            {summary}
        </div>
    );
}

function DoneStep({ result }: { result: Result }) {
    const lines = result.lines ?? [];
    return (
        <div className="tw-mx-auto tw-max-w-xl tw-py-4 tw-text-center">
            <CheckCircle2 className="tw-mx-auto tw-h-10 tw-w-10 tw-text-brand-600" aria-hidden />
            <h3 className="tw-mt-3 tw-text-lg tw-font-semibold tw-text-slate-900">Reinvestment booking #{result.newBookingRef} created</h3>
            <div className="tw-mt-4 tw-space-y-2 tw-text-left tw-text-sm tw-leading-6 tw-text-slate-700">
                <p className="tw-rounded-xl tw-bg-emerald-50 tw-px-4 tw-py-3 tw-text-emerald-900">
                    Active from {result.startDate ? date(result.startDate) : 'today'}
                    {result.maturityDate ? `, matures ${date(result.maturityDate)}` : ''}.{result.topUp > 0 ? ` The top-up of ${money(result.topUp)} is recorded with its receipt.` : ''}
                </p>
                {lines.length > 0 && (
                    <ul className="tw-space-y-1">
                        {lines.map((l) => (
                            <li key={l.idProjects}>
                                <strong>{l.projectName}</strong>: {plural(l.units, 'unit')} ({money(l.amount)}){lines.length > 1 && l.maturityDate ? `, matures ${date(l.maturityDate)}` : ''}
                                {l.allocations.length > 0 && <span className="tw-block tw-text-xs tw-text-slate-500">Partners: {l.allocations.map((a) => `${a.fullName} ${a.units}`).join(', ')}</span>}
                            </li>
                        ))}
                    </ul>
                )}
                {result.capacityRaised && <p className="tw-text-xs tw-text-slate-500">Partner capacity was changed as set.</p>}
                {result.payout > 0 && !result.payoutDoneNow && <p>Pay {money(result.payout)} to the investor, then record it with “Record payout” on the investor’s balance.</p>}
                {result.kept > 0 && <p>{money(result.kept)} is in the investor’s balance.</p>}
                <p className="tw-text-slate-500">{result.notified ? 'The investor has been notified.' : 'The investor was not notified.'}</p>
            </div>
        </div>
    );
}

function PartnerSplit({
    alloc,
    loading,
    raises,
    setRaises,
    raiseOpen,
    setRaiseOpen,
    onFill,
    newPartners,
    setNewPartners,
    candidates,
    suggested,
    bare,
}: {
    alloc: AllocPlan | null;
    loading: boolean;
    raises: Record<number, string>;
    setRaises: React.Dispatch<React.SetStateAction<Record<number, string>>>;
    raiseOpen: boolean;
    setRaiseOpen: (v: boolean) => void;
    onFill: () => void;
    newPartners: NewPartnerRow[];
    setNewPartners: React.Dispatch<React.SetStateAction<NewPartnerRow[]>>;
    candidates: Candidate[] | null;
    /** Capacity offered for a new partner: what is still missing. */
    suggested: number;
    /** Inside a project card: no border of its own. */
    bare?: boolean;
}) {
    const needsRoom = Boolean(alloc && (alloc.code === 'partner_capacity' || alloc.code === 'project_total'));
    const limited = (alloc?.partners ?? []).filter((p) => p.capacity > 0 && !p.isNew);
    const changed = Object.keys(raises).length > 0 || newPartners.length > 0;
    const [pick, setPick] = useState<number | ''>('');
    const [pickCap, setPickCap] = useState('');
    const available = (candidates ?? []).filter((c) => !newPartners.some((n) => n.idUsers === c.idUsers));
    const addPartner = () => {
        const c = available.find((x) => x.idUsers === pick);
        const cap = Math.floor(Number(pickCap || suggested));
        if (!c || !Number.isFinite(cap) || cap < 1) return;
        setNewPartners((rows) => [...rows, { idUsers: c.idUsers, fullName: c.fullName, capacity: String(cap) }]);
        setPick('');
        setPickCap('');
    };
    return (
        <section className={bare ? '' : 'tw-rounded-2xl tw-border tw-border-slate-200 tw-bg-white tw-p-4'} aria-live="polite" aria-busy={loading}>
            <div className="tw-flex tw-flex-wrap tw-items-baseline tw-justify-between tw-gap-2">
                <h3 className="tw-text-sm tw-font-semibold tw-text-slate-900">
                    Partners <span className="tw-font-normal tw-text-slate-500">· split automatically</span>
                </h3>
                <span className="tw-flex tw-items-center tw-gap-3">
                    {loading && (
                        <span className="tw-inline-flex tw-items-center tw-gap-1 tw-text-xs tw-text-slate-500">
                            <Loader2 className="tw-h-3 tw-w-3 tw-animate-spin" aria-hidden /> Working it out…
                        </span>
                    )}
                    {!raiseOpen && alloc && (
                        <button type="button" onClick={() => setRaiseOpen(true)} className="tw-text-xs tw-font-semibold tw-text-brand-700 hover:tw-text-brand-600">
                            Edit capacity or add a partner
                        </button>
                    )}
                </span>
            </div>
            <p className="tw-mt-0.5 tw-text-xs tw-leading-5 tw-text-slate-500">
                One unit at a time to each partner with room, least-loaded first: the same rule investors’ bookings use in the app.
            </p>

            {!alloc ? (
                <div className="tw-mt-3 tw-space-y-2">
                    <Skeleton className="tw-h-4 tw-w-full" />
                    <Skeleton className="tw-h-4 tw-w-5/6" />
                    <Skeleton className="tw-h-4 tw-w-4/6" />
                </div>
            ) : alloc.partners.length > 0 ? (
                <ul className="tw-mt-2 tw-divide-y tw-divide-slate-100">
                    {alloc.partners.map((p) => {
                        const after = p.left === null ? null : Math.max(0, p.left - p.units);
                        const raised = p.plannedCapacity > p.capacity;
                        return (
                            <li key={p.idProjectPartners} className="tw-flex tw-items-center tw-justify-between tw-gap-3 tw-py-1.5 tw-text-sm">
                                <span className="tw-min-w-0 tw-truncate tw-text-slate-800">
                                    {p.fullName}
                                    {p.isNew && <span className="tw-ml-1.5 tw-rounded-full tw-bg-emerald-50 tw-px-1.5 tw-py-0.5 tw-text-[10px] tw-font-semibold tw-text-emerald-700">New</span>}
                                </span>
                                <span className="tw-flex tw-shrink-0 tw-items-center tw-gap-4 tw-tabular-nums">
                                    <span className={cx('tw-w-14 tw-text-right tw-font-semibold', p.units ? 'tw-text-brand-700' : 'tw-text-slate-300')}>{p.units ? `+${p.units}` : '—'}</span>
                                    <span className="tw-w-36 tw-text-right tw-text-xs tw-text-slate-500">
                                        {p.plannedCapacity > 0 ? (
                                            <>
                                                {after} of {p.plannedCapacity} left after{raised && <span className="tw-ml-1 tw-font-semibold tw-text-amber-700">(raised)</span>}
                                            </>
                                        ) : (
                                            'no limit'
                                        )}
                                    </span>
                                </span>
                            </li>
                        );
                    })}
                </ul>
            ) : null}

            {alloc?.problem && (
                <div className={cx('tw-mt-3 tw-rounded-xl tw-border tw-p-3 tw-text-sm', needsRoom ? 'tw-border-amber-200 tw-bg-amber-50 tw-text-amber-900' : 'tw-border-rose-200 tw-bg-rose-50 tw-text-rose-800')}>
                    <p className="tw-flex tw-gap-2">
                        <TriangleAlert className="tw-mt-0.5 tw-h-4 tw-w-4 tw-shrink-0" aria-hidden />
                        <span>{alloc.problem}</span>
                    </p>
                    {needsRoom && !raiseOpen && (
                        <Button size="sm" variant="secondary" className="tw-mt-2" onClick={() => setRaiseOpen(true)}>
                            Raise capacity or add a partner
                        </Button>
                    )}
                </div>
            )}

            {raiseOpen && alloc && (
                <div className="tw-mt-3 tw-rounded-xl tw-border tw-border-slate-200 tw-bg-slate-50/70 tw-p-3">
                    <div className="tw-flex tw-flex-wrap tw-items-center tw-justify-between tw-gap-2">
                        <p className="tw-text-sm tw-font-semibold tw-text-slate-900">Make room for the units</p>
                        <div className="tw-flex tw-gap-2">
                            {needsRoom && limited.length > 0 && (
                                <Button size="sm" variant="secondary" onClick={onFill}>
                                    Add what’s missing
                                </Button>
                            )}
                            <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => {
                                    setRaises({});
                                    setNewPartners([]);
                                    setRaiseOpen(false);
                                }}
                            >
                                {changed ? 'Undo changes' : 'Close'}
                            </Button>
                        </div>
                    </div>
                    <p className="tw-mt-0.5 tw-text-xs tw-leading-5 tw-text-slate-500">
                        Raise a partner’s capacity (it can only go up here), or assign another partner to this project. Both are saved together with this reinvestment, and the project’s unit total follows them.
                    </p>
                    {limited.length > 0 && (
                        <table className="tw-mt-2 tw-w-full tw-text-sm">
                            <thead>
                                <tr className="tw-text-left tw-text-xs tw-text-slate-500">
                                    <th className="tw-py-1 tw-font-medium">Partner</th>
                                    <th className="tw-py-1 tw-text-right tw-font-medium">Holds</th>
                                    <th className="tw-py-1 tw-pl-3 tw-text-right tw-font-medium">Capacity</th>
                                </tr>
                            </thead>
                            <tbody>
                                {limited.map((p) => {
                                    const value = raises[p.idProjectPartners] ?? String(p.capacity);
                                    const num = Math.floor(Number(value));
                                    const invalid = value.trim() === '' || !Number.isFinite(num) || num < p.capacity;
                                    return (
                                        <tr key={p.idProjectPartners} className="tw-border-t tw-border-slate-200/70">
                                            <td className="tw-py-1.5 tw-pr-2 tw-text-slate-800">{p.fullName}</td>
                                            <td className="tw-py-1.5 tw-text-right tw-tabular-nums tw-text-slate-500">{p.confirmed + p.pending}</td>
                                            <td className="tw-py-1.5 tw-pl-3 tw-text-right">
                                                <div className="tw-ml-auto tw-w-24">
                                                    <Input
                                                        type="number"
                                                        min={p.capacity}
                                                        step={1}
                                                        value={value}
                                                        aria-label={`Capacity for ${p.fullName}`}
                                                        aria-invalid={invalid}
                                                        className={cx('tw-text-right', invalid && 'tw-border-rose-400')}
                                                        onChange={(e) => setRaises((r) => ({ ...r, [p.idProjectPartners]: e.target.value }))}
                                                    />
                                                </div>
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    )}

                    {newPartners.length > 0 && (
                        <ul className="tw-mt-2 tw-space-y-1.5">
                            {newPartners.map((row) => (
                                <li key={row.idUsers} className="tw-flex tw-items-center tw-justify-between tw-gap-3 tw-rounded-lg tw-bg-white tw-px-2 tw-py-1.5 tw-text-sm">
                                    <span className="tw-min-w-0 tw-truncate tw-text-slate-800">
                                        {row.fullName}
                                        <span className="tw-ml-1.5 tw-rounded-full tw-bg-emerald-50 tw-px-1.5 tw-py-0.5 tw-text-[10px] tw-font-semibold tw-text-emerald-700">New to project</span>
                                    </span>
                                    <span className="tw-flex tw-items-center tw-gap-2">
                                        <span className="tw-w-24">
                                            <Input
                                                type="number"
                                                min={1}
                                                step={1}
                                                value={row.capacity}
                                                aria-label={`Capacity for ${row.fullName}`}
                                                className="tw-text-right"
                                                onChange={(e) => setNewPartners((rows) => rows.map((r) => (r.idUsers === row.idUsers ? { ...r, capacity: e.target.value } : r)))}
                                            />
                                        </span>
                                        <button
                                            type="button"
                                            aria-label={`Remove ${row.fullName}`}
                                            onClick={() => setNewPartners((rows) => rows.filter((r) => r.idUsers !== row.idUsers))}
                                            className="tw-rounded-md tw-p-1 tw-text-slate-400 hover:tw-bg-slate-100 hover:tw-text-slate-600"
                                        >
                                            <X className="tw-h-4 tw-w-4" aria-hidden />
                                        </button>
                                    </span>
                                </li>
                            ))}
                        </ul>
                    )}

                    <div className="tw-mt-3 tw-border-t tw-border-slate-200 tw-pt-3">
                        <p className="tw-text-xs tw-font-semibold tw-text-slate-600">Add a partner to this project</p>
                        {candidates === null ? (
                            <p className="tw-mt-1 tw-text-xs tw-text-slate-500">Loading partners…</p>
                        ) : available.length === 0 ? (
                            <p className="tw-mt-1 tw-text-xs tw-text-slate-500">Every active project partner is already on this project.</p>
                        ) : (
                            <div className="tw-mt-1.5 tw-flex tw-flex-wrap tw-items-center tw-gap-2">
                                <div className="tw-min-w-[12rem] tw-flex-1">
                                    <Select value={pick} onChange={(e) => setPick(Number(e.target.value) || '')} aria-label="Partner to add">
                                        <option value="">Choose a partner…</option>
                                        {available.map((c) => (
                                            <option key={c.idUsers} value={c.idUsers}>
                                                {c.fullName}
                                                {c.location ? ` · ${c.location}` : ''}
                                            </option>
                                        ))}
                                    </Select>
                                </div>
                                <div className="tw-w-28">
                                    <Input type="number" min={1} step={1} placeholder={String(suggested)} value={pickCap} onChange={(e) => setPickCap(e.target.value)} aria-label="Capacity for the new partner" className="tw-text-right" />
                                </div>
                                <Button size="sm" variant="secondary" onClick={addPartner} disabled={!pick}>
                                    <Plus className="tw-h-3.5 tw-w-3.5" aria-hidden /> Add
                                </Button>
                            </div>
                        )}
                    </div>

                    {alloc.projectTotal && (
                        <p className="tw-mt-2 tw-text-xs tw-text-slate-600">
                            The project total goes from {alloc.projectTotal.from} to {alloc.projectTotal.to} units.
                        </p>
                    )}
                </div>
            )}
        </section>
    );
}
