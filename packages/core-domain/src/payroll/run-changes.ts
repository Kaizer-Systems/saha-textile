import type { PayrollRow, PayrollRun, PayrollRunChange } from '@saha-textile/contracts';

import type { PayrollRules } from './payroll-rules';
import type { PayrollSchemes } from './payroll-statutory';
import { pfBaseOf } from './pf-shares';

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

/** The payroll rules a run was worked out by, as their version holds them. */
export interface PayrollRulesUsed {
	pay: PayrollRules;
	schemes: PayrollSchemes;
}

/**
 * The wages PF was worked on, as they are compared: nothing where no PF is taken. A draft made before rows kept them
 * (`pfBasePaise`) has them worked out from what it does hold, its PF wages within the ceiling of the rules it used, so
 * only somebody whose PF would differ is named, never everybody on an older draft.
 */
function pfBaseSaid(
	slip: { pfWagesPaise?: number; pfBasePaise?: number; pfEmployeePaise: number },
	{ pay }: PayrollRulesUsed,
): number | undefined {
	const { pfWagesPaise, pfBasePaise, pfEmployeePaise } = slip;
	if (!pfEmployeePaise || pfWagesPaise === undefined) return undefined;
	return pfBaseOf({ pfWagesPaise, pfBasePaise }, pay);
}

/**
 * A row as it is compared: without what stays on hold of the person's Sales commission, which the payslip only names
 * and every new sale moves, and without what the year's tax was worked from, whose result is compared; neither changes
 * anything the run pays or takes.
 */
function comparable(row: PayrollRow, used: PayrollRulesUsed): unknown {
	const { commission, tax, byRules, ...others } = row;
	const rest = {
		...others,
		pfBasePaise: pfBaseSaid(row, used),
		...(byRules ? { byRules: { ...byRules, pfBasePaise: pfBaseSaid(byRules, used) } } : {}),
		...(tax ? { tax: { ...tax, input: undefined } } : {}),
	};
	if (!commission || !(commission.duePaise || commission.takeBacks.length)) return rest;
	const { onHold: _, ...settled } = commission;
	return { ...rest, commission: settled };
}

/** The rules a run used without their first day and the PF ceiling, which each row's own PF answers for. */
function besidePfCeiling({ pay, schemes, ...others }: PayrollRulesUsed): string {
	const { from: _payFrom, pfWageCapPaise: _cap, epsCapPaise: _epsCap, ...rates } = pay;
	const { from: _schemesFrom, ...figures } = schemes;
	return said({ ...others, from: undefined, pfCeilings: undefined, rates, figures });
}

/** The run's own figures and lists beside its rows. */
const ofRun = (run: PayrollRun) => ({
	pfAdminPaise: run.pfAdminPaise,
	edliPaise: run.edliPaise,
	statesMissing: run.statesMissing,
	paidBeyondEmployment: run.paidBeyondEmployment,
	schemesOff: run.schemesOff,
	switchedOff: run.switchedOff,
});

/**
 * The people whose row would differ if the run were prepared now, with the net pay kept and the net pay now (null for
 * someone on only one of the two); empty when only the run's own figures differ; null while nothing does. `rules` are
 * those each of the two was worked out by: a version that starts since with nothing new but a PF ceiling that no row's
 * PF is touched by leaves the draft as it is.
 */
export function payrollRunChanges(
	kept: PayrollRun,
	now: PayrollRun,
	rules: { kept: PayrollRulesUsed; now: PayrollRulesUsed },
): PayrollRunChange[] | null {
	const fresh = new Map(now.rows.map((row) => [row.employeeId, row]));
	const before = new Set(kept.rows.map((row) => row.employeeId));
	const people = [
		...kept.rows.flatMap((row): PayrollRunChange[] => {
			const made = fresh.get(row.employeeId);
			if (made && said(comparable(made, rules.now)) === said(comparable(row, rules.kept))) return [];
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
	const same = said(ofRun(kept)) === said(ofRun(now)) && besidePfCeiling(rules.kept) === besidePfCeiling(rules.now);
	return same ? null : [];
}
