import { maturityDate as computeMaturity } from '@/utils/lifecycleShared';
/**
 * Reinvesting a matured investment: the arithmetic, in one place.
 *
 * Used twice with the same inputs: the admin dialog previews the plan as the
 * admin edits it, and the API recomputes it from the database before saving,
 * so what was shown is what is recorded. No server-only imports here.
 *
 * The new booking can put the money into several projects, one line each (as
 * an investor's booking in the app can). What counts is the total: the sum of
 * units x unit price over the projects.
 *
 * Money is handled in whole paisa (integers) and returned in taka.
 *
 *   capital_only    Up to the capital is reinvested. The profit, plus any
 *                   capital not placed, is owed to the investor (paid out).
 *   capital_profit  Up to capital + profit (+ the investor's balance, if
 *                   chosen). What is not placed is kept in the investor's
 *                   balance.
 *   top_up          More than capital + profit (+ balance). The investor pays
 *                   the difference; its receipt is recorded with the
 *                   reinvestment.
 */

export type ReinvestMode = 'capital_only' | 'capital_profit' | 'top_up';

export const REINVEST_MODES: ReinvestMode[] = ['capital_only', 'capital_profit', 'top_up'];

/** Projects one reinvestment can be split across. */
export const MAX_REINVEST_LINES = 5;

/** One project of the new booking. */
export type ReinvestLine = {
    /** Price of one unit of the project. */
    unitValue: number;
    units: number;
};

export type ReinvestInput = {
    mode: ReinvestMode;
    /** The money originally invested in the matured line (its recorded allocations). */
    capital: number;
    /** Actual profit on the matured line. */
    profit: number;
    /** What the investor already has in their balance (only positive amounts can be used). */
    balance: number;
    useBalance: boolean;
    lines: ReinvestLine[];
};

export type ReinvestPlan = {
    mode: ReinvestMode;
    /** Each project's amount (units x unit value), in the order given. */
    lines: { unitValue: number; units: number; amount: number }[];
    /** The new investment: the sum of the lines. */
    investment: number;
    /** What this option places without new money: the capital (capital_only), or capital + profit (+ balance). */
    available: number;
    fromCapital: number;
    fromProfit: number;
    fromBalance: number;
    /** Carried over from the matured investment (and balance): no new money. */
    reinvested: number;
    /** New money the investor pays. */
    topUp: number;
    /** Owed to the investor and to be paid out (capital_only). */
    payout: number;
    /** Added to the investor's balance (capital_profit). */
    kept: number;
    /** Why the plan cannot be saved, in plain words; null when it can. */
    problem: string | null;
};

const toPaisa = (taka: number) => Math.round((Number(taka) || 0) * 100);
const toTaka = (paisa: number) => paisa / 100;
const words = (paisa: number) => toTaka(paisa).toLocaleString('en-IN');

function measure(input: ReinvestInput) {
    const C = toPaisa(input.capital);
    const P = toPaisa(input.profit);
    const B = input.useBalance && input.mode !== 'capital_only' ? Math.max(0, toPaisa(input.balance)) : 0;
    const lines = (input.lines ?? []).map((l) => {
        const V = toPaisa(l.unitValue);
        const units = Math.max(0, Math.floor(Number(l.units) || 0));
        return { V, units, amount: V * units };
    });
    const investment = lines.reduce((s, l) => s + l.amount, 0);
    const available = input.mode === 'capital_only' ? C : C + P + B;
    return { C, P, B, lines, investment, available };
}

export function planReinvestment(input: ReinvestInput): ReinvestPlan {
    const { C, P, B, lines, investment, available } = measure(input);
    const single = lines.length === 1;
    const balanceWord = B > 0 ? ' and the balance' : '';

    let problem: string | null = null;
    if (!lines.length) problem = 'Add a project.';
    else if (lines.some((l) => l.V <= 0)) problem = 'A project has no unit price.';
    else if (C <= 0) problem = 'The matured investment has no recorded capital.';
    else if (P < 0) problem = 'Profit cannot be negative here. Settle a loss with “Mark ready for withdrawal”.';
    else if (lines.some((l) => l.units < 1)) problem = single ? 'Choose at least 1 unit.' : 'Give each project at least 1 unit, or remove it.';
    else if (input.mode === 'capital_only' && investment > C) {
        problem =
            single && lines[0].V > C
                ? `The capital (${words(C)}) is less than one unit of this project.`
                : `The projects add up to ${words(investment)}, more than the capital (${words(C)}). Use fewer units, or reinvest with a top-up.`;
    } else if (input.mode === 'capital_profit' && investment > available) {
        problem =
            single && lines[0].V > available
                ? `Capital and profit${balanceWord} together are less than one unit of this project.`
                : `The projects add up to ${words(investment)}, more than capital and profit${balanceWord} (${words(available)}). Use fewer units, or reinvest with a top-up.`;
    } else if (input.mode === 'top_up' && investment <= available) {
        problem = `Capital and profit${balanceWord} (${words(available)}) already cover ${words(investment)}. Add units or a project for a top-up, or choose “Reinvest capital + profit”.`;
    }

    // The money only when the inputs themselves make sense.
    const sane = lines.length > 0 && C > 0 && P >= 0 && lines.every((l) => l.V > 0);
    let fromCapital = 0;
    let fromProfit = 0;
    let fromBalance = 0;
    let topUp = 0;
    let payout = 0;
    let kept = 0;
    if (sane) {
        if (input.mode === 'capital_only') {
            fromCapital = Math.min(investment, C);
            payout = P + (C - fromCapital);
        } else if (input.mode === 'capital_profit') {
            fromCapital = Math.min(C, investment);
            fromProfit = Math.min(P, investment - fromCapital);
            fromBalance = Math.min(B, investment - fromCapital - fromProfit);
            // Whatever of capital + profit was not invested stays with the investor.
            kept = C + P - fromCapital - fromProfit;
        } else {
            // top_up: everything available goes in, and the investor adds the rest.
            fromCapital = C;
            fromProfit = P;
            fromBalance = B;
            topUp = Math.max(0, investment - available);
        }
    }

    return {
        mode: input.mode,
        lines: lines.map((l) => ({ unitValue: toTaka(l.V), units: l.units, amount: toTaka(l.amount) })),
        investment: toTaka(investment),
        available: toTaka(available),
        fromCapital: toTaka(fromCapital),
        fromProfit: toTaka(fromProfit),
        fromBalance: toTaka(fromBalance),
        reinvested: toTaka(fromCapital + fromProfit + fromBalance),
        topUp: toTaka(topUp),
        payout: toTaka(payout),
        kept: toTaka(kept),
        problem,
    };
}

/**
 * Units line `index` can take with the other lines as they are: at most this
 * many for the capital options (max), at least this many for a top-up (min).
 */
export function lineBounds(input: ReinvestInput, index: number): { min: number; max: number | null } {
    const { lines, available } = measure(input);
    const line = lines[index];
    if (!line || line.V <= 0) return { min: 1, max: null };
    const others = lines.reduce((s, l, i) => (i === index ? s : s + l.amount), 0);
    const room = available - others;
    if (input.mode === 'top_up') return { min: Math.max(1, Math.floor(room / line.V) + 1), max: null };
    return { min: 1, max: Math.max(0, Math.floor(room / line.V)) };
}

/** Units a line starts with: all that fits (capital options), or just enough for a top-up. */
export function suggestedUnits(input: ReinvestInput, index: number): number {
    const b = lineBounds(input, index);
    if (input.mode === 'top_up') return b.min;
    return Math.max(1, b.max ?? 1);
}

/** `YYYY-MM-DD` plus a project term, in UTC (the arithmetic the reports use). */
export function addTerm(start: string, duration: number, tenure: string | null | undefined): string {
    // One maturity rule everywhere (utils/lifecycleShared.ts).
    return computeMaturity(start.slice(0, 10), duration, tenure) ?? start.slice(0, 10);
}
