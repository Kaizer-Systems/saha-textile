/** Staff expense claims paid back with a salary: which run pays which claim. Pure. */

import type { ExpenseClaim } from '@saha-textile/contracts';

/** A claim on a month's run: what it pays back, and the place whose books owe it. */
export interface RunClaim {
	claimId: string;
	number: string;
	headName: string;
	locationId: string;
	paise: number;
}

/**
 * The approved claims a month's run pays back to a person, beside their wages: those approved to go with a salary in
 * that month or an earlier one that no run has taken, less the ones an earlier month's draft already holds (it is
 * approved first). A claim approved once its month's run had left draft therefore goes with the next.
 */
export function claimsForMonth(
	employeeId: string,
	month: string,
	waiting: readonly ExpenseClaim[],
	runs: readonly {
		month: string;
		status: string;
		rows: readonly { claims?: readonly { claimId: string }[] }[];
	}[],
): RunClaim[] {
	const held = new Set(
		runs
			.filter((run) => run.status === 'draft' && run.month < month)
			.flatMap((run) => run.rows.flatMap((row) => (row.claims ?? []).map((claim) => claim.claimId))),
	);
	return waiting
		.filter((claim) => claim.employeeId === employeeId && !claim.payrollRunId && !held.has(claim.id))
		.filter((claim) => claim.payrollMonth !== null && claim.payrollMonth <= month)
		.map((claim) => ({
			claimId: claim.id,
			number: claim.number,
			headName: claim.headName,
			locationId: claim.locationId,
			paise: claim.amountPaise,
		}));
}
