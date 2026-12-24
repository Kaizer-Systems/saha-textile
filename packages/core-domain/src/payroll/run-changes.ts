import type { PayrollRow, PayrollRun, PayrollRunChange } from '@saha-textile/contracts';

/**
 * Whether a draft payroll still says what it would say if it were prepared now. Pure.
 *
 * A draft is worked out from the month's locked attendance, each person's record (salary and its dated revisions,
 * joining and leaving dates, ticks, tax declarations, the advance due), the payroll rules in force, the Feature
 * switches, the work locations' States, the earlier runs (the year's tax, professional tax by period, arrears),
 * Sales commission and staff claims. Any of them may change while the run is a draft, so the draft is compared with
 * a fresh working figure by figure, never by a list of sources: whatever a working reads later is noticed as well.
 */

/** Nothing, nil, no and an empty list or object are all "not there", as a saved run and a fresh one differ in them. */
function said(value: unknown): string {
	if (Array.isArray(value)) {
		const items = value.map(said).filter(Boolean).sort();
		return items.length ? `[${items.join(',')}]` : '';
	}
	if (value && typeof value === 'object') {
		const parts = Object.entries(value)
			.map(([key, inner]) => [key, said(inner)] as const)
			.filter(([, text]) => text)
			.sort(([a], [b]) => a.localeCompare(b))
			.map(([key, text]) => `${key}:${text}`);
		return parts.length ? `{${parts.join(',')}}` : '';
	}
	return value ? JSON.stringify(value) : '';
}

/**
 * A row as it is compared: without what stays on hold of the person's Sales commission, which the payslip only names
 * and every new sale moves, and without what the year's tax was worked from, whose result is compared; neither changes
 * anything the run pays or takes.
 */
function comparable(row: PayrollRow): unknown {
	const { commission, tax, ...others } = row;
	const rest = tax ? { ...others, tax: { ...tax, input: undefined } } : others;
	if (!commission || !(commission.duePaise || commission.takeBacks.length)) return rest;
	const { onHold: _, ...settled } = commission;
	return { ...rest, commission: settled };
}

/** The run's own figures and lists beside its rows. */
const ofRun = (run: PayrollRun) => ({
	rulesFrom: run.rulesFrom,
	schemesFrom: run.schemesFrom,
	pfAdminPaise: run.pfAdminPaise,
	edliPaise: run.edliPaise,
	statesMissing: run.statesMissing,
	paidBeyondEmployment: run.paidBeyondEmployment,
	schemesOff: run.schemesOff,
	switchedOff: run.switchedOff,
});

/**
 * The people whose row would differ if the run were prepared now, with the net pay kept and the net pay now (null for
 * someone on only one of the two); empty when only the run's own figures differ; null while nothing does.
 */
export function payrollRunChanges(kept: PayrollRun, now: PayrollRun): PayrollRunChange[] | null {
	const fresh = new Map(now.rows.map((row) => [row.employeeId, row]));
	const before = new Set(kept.rows.map((row) => row.employeeId));
	const people = [
		...kept.rows.flatMap((row): PayrollRunChange[] => {
			const made = fresh.get(row.employeeId);
			if (made && said(comparable(made)) === said(comparable(row))) return [];
			return [
				{
					employeeId: row.employeeId,
					name: row.name,
					netPaise: row.netPaise,
					netNowPaise: made?.netPaise ?? null,
				},
			];
		}),
		...now.rows
			.filter((row) => !before.has(row.employeeId))
			.map((row) => ({ employeeId: row.employeeId, name: row.name, netPaise: null, netNowPaise: row.netPaise })),
	];
	if (people.length) return people;
	return said(ofRun(kept)) === said(ofRun(now)) ? null : [];
}
