import type { Transaction } from 'sequelize';
import { ProjectInvestor } from '@/models/__associations';
import ProjectInvestorStatusEntry from '@/utils/ProjectInvestorStatusEntry';
import { LINE_LABEL, canMoveLine, isLineStatus, type LineStatus } from '@/utils/lifecycleShared';

/**
 * Every change to an investment line's status goes through `transitionLine`
 * (plan 5.3). It locks the row, checks the move against LINE_TRANSITIONS,
 * writes the status and any extra columns, and writes the history entry WITH
 * THE STATUS ACTUALLY SET. Before this, one admin route wrote whatever status
 * its request sent and always recorded "ready_for_withdrawal" in the history
 * (problem P3).
 */

export class TransitionError extends Error {
    status: number;
    code: string;
    constructor(message: string, code = 'INVALID_TRANSITION', status = 409) {
        super(message);
        this.status = status;
        this.code = code;
    }
}

export type LineChange = {
    /** History status; defaults to the new line status. */
    historyStatus?: string;
    remarks?: string;
    /** Extra columns to set on the line in the same save. */
    set?: Record<string, unknown>;
    /** Skip the history entry when nothing actually changed (status and columns). */
    quietIfUnchanged?: boolean;
};

/**
 * Move one line to `to`, inside the caller's transaction. Returns the line
 * (re-read under a row lock) and whether its status changed.
 */
export async function transitionLine(
    idProjectInvestors: number,
    to: LineStatus,
    actorId: number,
    transaction: Transaction,
    change: LineChange = {},
) {
    const line = await ProjectInvestor.findByPk(idProjectInvestors, { transaction, lock: transaction.LOCK.UPDATE });
    if (!line) throw new TransitionError('Investment not found', 'NOT_FOUND', 404);
    const from = String(line.investmentStatus);
    if (!isLineStatus(from) || !canMoveLine(from, to)) {
        throw new TransitionError(
            `This investment is ${isLineStatus(from) ? LINE_LABEL[from] : from}, so it cannot become ${LINE_LABEL[to]}.`,
        );
    }
    const changedStatus = from !== to;
    let changedColumns = false;
    for (const [key, value] of Object.entries(change.set ?? {})) {
        if ((line as any)[key] !== value) changedColumns = true;
        (line as any)[key] = value;
    }
    line.investmentStatus = to;
    if (!changedStatus && !changedColumns && change.quietIfUnchanged) return { line, changed: false };
    await line.save({ transaction });
    await ProjectInvestorStatusEntry(change.historyStatus ?? to, idProjectInvestors, actorId, (change.remarks ?? '').slice(0, 500), transaction);
    return { line, changed: changedStatus };
}
