import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Swal from 'sweetalert2';
import { CalendarClock, Loader2, Megaphone, RotateCcw, Send, Smartphone } from 'lucide-react';
import { API_URL } from '@/config/public';
import { getRequestOptions, postRequestOptions } from '@/utils/Fetch';
import { bdtExact, date } from '@/ui/format';
import { Card, Pill, Skeleton, cx } from '@/ui/primitives';
import { Button, Field, Input, Select, Textarea } from '@/ui/controls';

/**
 * Promote a project by app push (api/promotions). Choose an open project, its
 * message is written in the boxes (change it if you like), see how many
 * investors will get it, send. Tapping the push opens the project in the app.
 * The weekly promotion (api/cron/project-promotion) uses the same message.
 */

type PromoProject = {
    idProjects: number;
    projectName: string;
    unitInvestmentValue: number;
    duration: number;
    tenure: string;
    returnRangeMin: number;
    returnRangeMax: number;
    remainingUnits: number | null;
    imageUrl: string | null;
    lastPromotedAt: string | null;
    message: { title: string; body: string };
};

type Promotion = {
    id: number;
    idProjects: number;
    projectName: string;
    source: 'weekly' | 'admin';
    title: string;
    body: string;
    audienceUsers: number;
    devices: number;
    sent: number;
    failed: number;
    removedTokens: number;
    held: number;
    status: 'sending' | 'sent' | 'failed';
    error: string | null;
    createdBy: string | null;
    createdAt: string;
};

type Data = {
    projects: PromoProject[];
    audience: { users: number; devices: number; sandbox: { users: number[]; devices: number } | null };
    weekly: { on: boolean; when: string; next: { idProjects: number; projectName: string; message: { title: string; body: string } } | null };
    recent: Promotion[];
    limits: { title: number; body: number };
};

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-IN')} ${n === 1 ? one : many}`;
const when = (iso: string) => {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
};

export default function PromoteProject() {
    const [data, setData] = useState<Data | null>(null);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [idProjects, setIdProjects] = useState<number | ''>('');
    const [title, setTitle] = useState('');
    const [body, setBody] = useState('');
    const [sending, setSending] = useState(false);
    const [testUser, setTestUser] = useState('');
    const [testing, setTesting] = useState(false);

    const load = useCallback(async () => {
        try {
            const res = await fetch('/api/promotions', getRequestOptions());
            const json = await res.json();
            if (!res.ok) throw new Error(json.message || 'Could not load the projects.');
            setData(json.data as Data);
            setLoadError(null);
        } catch (e) {
            setLoadError((e as Error).message);
        }
    }, []);

    useEffect(() => {
        load();
    }, [load]);

    const project = useMemo(() => data?.projects.find((p) => p.idProjects === idProjects) ?? null, [data, idProjects]);

    // A project chosen: its message goes into the boxes.
    const choose = (id: number | '') => {
        setIdProjects(id);
        const p = data?.projects.find((x) => x.idProjects === id);
        setTitle(p ? p.message.title : '');
        setBody(p ? p.message.body : '');
    };

    const limits = data?.limits ?? { title: 100, body: 300 };
    const audience = data?.audience;
    const reach = audience ? (audience.sandbox ? audience.sandbox.devices : audience.devices) : 0;
    const problem = !project
        ? 'Choose a project.'
        : !title.trim() || !body.trim()
          ? 'Write a title and a message.'
          : title.length > limits.title || body.length > limits.body
            ? 'The title or the message is too long.'
            : reach === 0
              ? 'No investor has the app with notifications on yet.'
              : null;

    /** The same push, only to one account's devices: see it on your own phone first. */
    const sendTest = async () => {
        const id = Math.floor(Number(testUser));
        if (!project || !title.trim() || !body.trim() || !Number.isInteger(id) || id <= 0) return;
        setTesting(true);
        try {
            const res = await fetch(API_URL + 'api/promotions', postRequestOptions({ idProjects: project.idProjects, title: title.trim(), body: body.trim(), testUserId: id }));
            const json = await res.json();
            if (!res.ok) {
                Swal.fire({ icon: 'error', title: 'Test not sent', text: json.message || 'Could not send the test.' });
                return;
            }
            const r = json.data.result as { devices: number; sent: number; failed: number; removed: number; held: number; configured: boolean };
            Swal.fire({
                icon: r.sent > 0 ? 'success' : 'warning',
                title: r.sent > 0 ? `Test sent to ${plural(r.sent, 'device')} of user ${id}` : `The test reached no device of user ${id}`,
                text: !r.configured
                    ? 'Push is not set up on this server.'
                    : [r.failed ? `${plural(r.failed, 'device')} did not take it${r.removed ? ` (${r.removed} no longer had the app and were removed)` : ''}.` : '', r.held ? `${plural(r.held, 'device')} held back by the staging sandbox.` : '']
                          .filter(Boolean)
                          .join(' ') || 'Not counted as a promotion.',
            });
        } catch {
            Swal.fire({ icon: 'error', title: 'Test not sent', text: 'Could not reach the server.' });
        } finally {
            setTesting(false);
        }
    };

    const send = async () => {
        if (!project || problem || !audience) return;
        const answer = await Swal.fire({
            icon: 'question',
            title: 'Send this promotion?',
            html: `<b>${escapeHtml(title)}</b><br>${escapeHtml(body)}<br><br>To <b>${plural(audience.users, 'investor')}</b> on ${plural(audience.devices, 'device')}${
                audience.sandbox ? ` (staging: only the ${plural(audience.sandbox.devices, 'device')} of test account${audience.sandbox.users.length === 1 ? '' : 's'} ${audience.sandbox.users.join(', ')})` : ''
            }.`,
            showCancelButton: true,
            confirmButtonText: 'Send now',
            cancelButtonText: 'Not yet',
        });
        if (!answer.isConfirmed) return;
        setSending(true);
        try {
            const res = await fetch(API_URL + 'api/promotions', postRequestOptions({ idProjects: project.idProjects, title: title.trim(), body: body.trim() }));
            const json = await res.json();
            if (!res.ok) {
                Swal.fire({ icon: 'error', title: 'Not sent', text: json.message || 'Could not send the promotion.' });
                return;
            }
            const r = json.data.result as { devices: number; sent: number; failed: number; removed: number; held: number; configured: boolean };
            Swal.fire({
                icon: r.configured && r.sent > 0 ? 'success' : 'warning',
                title: r.configured ? `Sent to ${plural(r.sent, 'device')}` : 'Push is not set up on this server',
                text: [
                    r.failed ? `${plural(r.failed, 'device')} did not take it${r.removed ? ` (${r.removed} no longer had the app and were removed)` : ''}.` : '',
                    r.held ? `${plural(r.held, 'device')} held back by the staging sandbox.` : '',
                ]
                    .filter(Boolean)
                    .join(' '),
            });
            choose('');
            load();
        } catch {
            Swal.fire({ icon: 'error', title: 'Not sent', text: 'Could not reach the server. Nothing was sent.' });
        } finally {
            setSending(false);
        }
    };

    return (
        <Card className="tw-mb-6 tw-p-5">
            <div className="tw-flex tw-flex-wrap tw-items-start tw-justify-between tw-gap-3">
                <div>
                    <h2 className="tw-flex tw-items-center tw-gap-2 tw-text-base tw-font-semibold tw-text-slate-900">
                        <Megaphone className="tw-h-4 tw-w-4 tw-text-brand-700" aria-hidden /> Promote a project
                    </h2>
                    <p className="tw-mt-0.5 tw-text-sm tw-text-slate-500">App push to every investor with the app. Tapping it opens the project.</p>
                </div>
                {data && (
                    <p className="tw-flex tw-items-center tw-gap-1.5 tw-text-xs tw-text-slate-600">
                        <CalendarClock className="tw-h-3.5 tw-w-3.5 tw-text-slate-400" aria-hidden />
                        {data.weekly.on ? (
                            <>
                                Weekly: {data.weekly.when}
                                {data.weekly.next ? (
                                    <>
                                        {' '}
                                        · next <strong className="tw-font-semibold tw-text-slate-800">{data.weekly.next.projectName}</strong>
                                    </>
                                ) : (
                                    ' · no open project'
                                )}
                            </>
                        ) : (
                            'Weekly promotion is off on this server'
                        )}
                    </p>
                )}
            </div>

            {loadError && <p className="tw-mt-4 tw-rounded-xl tw-bg-rose-50 tw-px-4 tw-py-3 tw-text-sm tw-text-rose-800">{loadError}</p>}
            {!data && !loadError && (
                <div className="tw-mt-4 tw-space-y-2">
                    <Skeleton className="tw-h-9 tw-w-full" />
                    <Skeleton className="tw-h-20 tw-w-full" />
                </div>
            )}

            {data && (
                <div className="tw-mt-4 tw-grid tw-gap-6 lg:tw-grid-cols-[minmax(0,1fr)_20rem]">
                    <div className="tw-space-y-4">
                        <Field label="Project">
                            <Select value={idProjects} onChange={(e) => choose(Number(e.target.value) || '')}>
                                <option value="">{data.projects.length ? 'Choose a project…' : 'No project is open for investment'}</option>
                                {data.projects.map((p) => (
                                    <option key={p.idProjects} value={p.idProjects}>
                                        {p.projectName} · {bdtExact(p.unitInvestmentValue)}/unit · {p.returnRangeMin}–{p.returnRangeMax}%
                                        {p.remainingUnits !== null ? ` · ${p.remainingUnits} left` : ''} · {p.lastPromotedAt ? `last promoted ${date(p.lastPromotedAt)}` : 'never promoted'}
                                    </option>
                                ))}
                            </Select>
                        </Field>
                        <Field label="Title" hint={`${title.length}/${limits.title}`}>
                            <Input value={title} maxLength={limits.title} onChange={(e) => setTitle(e.target.value)} disabled={!project} placeholder="Written for you when you choose a project" />
                        </Field>
                        <Field label="Message" hint={`${body.length}/${limits.body}`}>
                            <Textarea rows={3} value={body} maxLength={limits.body} onChange={(e) => setBody(e.target.value)} disabled={!project} />
                        </Field>
                        {project && (title !== project.message.title || body !== project.message.body) && (
                            <button type="button" onClick={() => choose(project.idProjects)} className="tw-inline-flex tw-items-center tw-gap-1 tw-text-xs tw-font-semibold tw-text-brand-700 hover:tw-text-brand-600">
                                <RotateCcw className="tw-h-3 tw-w-3" aria-hidden /> Use the written message again
                            </button>
                        )}
                    </div>

                    <div className="tw-space-y-3">
                        <p className="tw-text-xs tw-font-medium tw-text-slate-600">How it looks on a phone</p>
                        <div className="tw-rounded-2xl tw-bg-slate-100 tw-p-3">
                            <div className="tw-flex tw-gap-3 tw-rounded-xl tw-bg-white tw-p-3 tw-shadow-sm">
                                <span className="tw-inline-flex tw-h-8 tw-w-8 tw-shrink-0 tw-items-center tw-justify-center tw-rounded-lg tw-bg-brand-700 tw-text-white">
                                    <Smartphone className="tw-h-4 tw-w-4" aria-hidden />
                                </span>
                                <div className="tw-min-w-0 tw-flex-1">
                                    <p className="tw-text-[11px] tw-text-slate-400">Shathi · now</p>
                                    <p className="tw-truncate tw-text-sm tw-font-semibold tw-text-slate-900">{title || 'Title'}</p>
                                    <p className="tw-line-clamp-3 tw-text-xs tw-leading-5 tw-text-slate-600">{body || 'Message'}</p>
                                </div>
                                {project?.imageUrl && (
                                    // eslint-disable-next-line @next/next/no-img-element
                                    <img src={project.imageUrl} alt="" className="tw-h-12 tw-w-12 tw-shrink-0 tw-rounded-lg tw-object-cover" />
                                )}
                            </div>
                        </div>
                        <dl className="tw-space-y-1.5 tw-text-sm">
                            <div className="tw-flex tw-justify-between tw-gap-3">
                                <dt className="tw-text-slate-500">Goes to</dt>
                                <dd className="tw-text-right tw-font-semibold tw-text-slate-900">{audience ? plural(audience.users, 'investor') : '—'}</dd>
                            </div>
                            <div className="tw-flex tw-justify-between tw-gap-3">
                                <dt className="tw-text-slate-500">On</dt>
                                <dd className="tw-text-right tw-text-slate-900">{audience ? plural(audience.devices, 'device') : '—'}</dd>
                            </div>
                            {audience?.sandbox && (
                                <p className="tw-rounded-lg tw-bg-amber-50 tw-px-2.5 tw-py-1.5 tw-text-xs tw-text-amber-900">
                                    Staging: only the {plural(audience.sandbox.devices, 'device')} of test account{audience.sandbox.users.length === 1 ? '' : 's'} {audience.sandbox.users.join(', ') || '(none)'} will get it.
                                </p>
                            )}
                        </dl>
                        <Button variant="primary" className="tw-w-full" onClick={send} disabled={sending || Boolean(problem)}>
                            {sending ? <Loader2 className="tw-h-4 tw-w-4 tw-animate-spin" aria-hidden /> : <Send className="tw-h-4 tw-w-4" aria-hidden />}
                            {sending ? 'Sending…' : audience ? `Send to ${plural(audience.users, 'investor')}` : 'Send'}
                        </Button>
                        {problem && project && <p className="tw-text-center tw-text-xs tw-text-slate-500">{problem}</p>}
                        <div className="tw-flex tw-items-center tw-gap-2 tw-border-t tw-border-slate-100 tw-pt-3">
                            <div className="tw-w-28">
                                <Input type="number" min={1} step={1} value={testUser} onChange={(e) => setTestUser(e.target.value)} placeholder="User ID" aria-label="User ID to send a test to" />
                            </div>
                            <Button size="sm" variant="secondary" onClick={sendTest} disabled={testing || !project || !title.trim() || !body.trim() || !(Number(testUser) > 0)}>
                                {testing ? <Loader2 className="tw-h-3.5 tw-w-3.5 tw-animate-spin" aria-hidden /> : <Smartphone className="tw-h-3.5 tw-w-3.5" aria-hidden />} Send a test
                            </Button>
                        </div>
                        <p className="tw-text-xs tw-text-slate-500">A test goes only to that user’s phones and is not counted as a promotion.</p>
                    </div>
                </div>
            )}

            {data && data.recent.length > 0 && (
                <div className="tw-mt-6 tw-border-t tw-border-slate-100 tw-pt-4">
                    <p className="tw-text-xs tw-font-semibold tw-uppercase tw-tracking-wider tw-text-slate-500">Recent promotions</p>
                    <ul className="tw-mt-2 tw-divide-y tw-divide-slate-100">
                        {data.recent.map((p) => (
                            <li key={p.id} className="tw-flex tw-flex-wrap tw-items-baseline tw-justify-between tw-gap-x-4 tw-gap-y-1 tw-py-2 tw-text-sm">
                                <span className="tw-min-w-0">
                                    <span className="tw-font-medium tw-text-slate-900">{p.projectName}</span>
                                    <span className="tw-ml-2 tw-text-xs tw-text-slate-500">
                                        {when(p.createdAt)} · {p.source === 'weekly' ? 'weekly' : `by ${p.createdBy ?? 'an admin'}`}
                                    </span>
                                </span>
                                <span className="tw-flex tw-items-center tw-gap-2 tw-text-xs tw-tabular-nums tw-text-slate-600">
                                    {p.status === 'sent' ? (
                                        <Pill tone="green" dot={false}>
                                            {p.sent}/{p.devices} devices
                                        </Pill>
                                    ) : p.status === 'failed' ? (
                                        <Pill tone="rose" dot={false}>
                                            Failed
                                        </Pill>
                                    ) : (
                                        <Pill tone="amber" dot={false}>
                                            Sending
                                        </Pill>
                                    )}
                                    {p.failed > 0 && <span className={cx(p.status === 'failed' && 'tw-text-rose-700')}>{p.failed} failed</span>}
                                    {p.held > 0 && <span className="tw-text-amber-700">{p.held} held</span>}
                                </span>
                                {p.error && <span className="tw-w-full tw-text-xs tw-text-rose-700">{p.error}</span>}
                            </li>
                        ))}
                    </ul>
                </div>
            )}
        </Card>
    );
}

function escapeHtml(s: string) {
    return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
}
