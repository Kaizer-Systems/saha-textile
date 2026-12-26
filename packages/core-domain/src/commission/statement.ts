import type { CommissionEntry, CommissionEntryStatus } from '@saha-textile/contracts';

import { financialYearOf } from '../payroll/income-tax';
import { roundMoney } from '../pricing/money';
import { istDay } from '../purchasing/fiscal-year';
import { payrollMonthOf } from './pay';
import { takeBackLeftINR } from './run';
import { monthEnd } from '../days/days';

/**
 * Payroll › Sales commission and the statements (pictures d1, d2; My commission, S12): where each entry stands for a
 * payroll month, and each person's figures. A month whose run is approved has taken what was due, so what falls due in
 * it waits for the next run.
 */

export interface CommissionStanding {
	standing: CommissionEntryStatus;
	/** The payroll month it reaches or reached; null when it never will (cut to nothing before payout). */
	payrollMonth: string | null;
}

export function commissionStanding(
	entry: CommissionEntry,
	month: string,
	approvedMonths: ReadonlySet<string>,
): CommissionStanding {
	if (entry.kind === 'takeBack') {
		const last = entry.recovered.at(-1)?.month ?? null;
		return {
			standing: 'takenBack',
			payrollMonth: takeBackLeftINR(entry) === 0 ? last : payrollMonthOf(entry.payDate, approvedMonths),
		};
	}
	if (entry.status === 'cancelled') return { standing: 'takenBack', payrollMonth: null };
	if (entry.paidMonth !== null) return { standing: 'paid', payrollMonth: entry.paidMonth };
	const reaches = payrollMonthOf(entry.payDate, approvedMonths);
	return { standing: reaches <= month ? 'due' : 'onHold', payrollMonth: reaches };
}

export interface CommissionFigures {
	earnedThisYearINR: number;
	onHoldINR: number;
	dueINR: number;
	paidINR: number;
	takenBackINR: number;
}

export const NO_COMMISSION: CommissionFigures = {
	earnedThisYearINR: 0,
	onHoldINR: 0,
	dueINR: 0,
	paidINR: 0,
	takenBackINR: 0,
};

/**
 * One person's figures for a payroll month (d1's row): earned this financial year, on hold, due in the month (less
 * the take-backs it will recover), paid this year, and taken back this year (cuts before payout and minus lines).
 */
export function commissionFigures(
	entries: readonly CommissionEntry[],
	month: string,
	approvedMonths: ReadonlySet<string>,
): CommissionFigures {
	const year = financialYearOf(month);
	const inYear = (day: string | null): boolean =>
		!!day && financialYearOf(day.slice(0, 7)) === year && day.slice(0, 7) <= month;
	const figures = { ...NO_COMMISSION };
	for (const entry of entries) {
		const { standing } = commissionStanding(entry, month, approvedMonths);
		if (entry.kind === 'earned') {
			if (inYear(entry.saleDate)) figures.earnedThisYearINR += entry.earnedINR;
			for (const cut of entry.cuts) if (inYear(istDay(cut.at))) figures.takenBackINR += cut.amountINR;
			if (entry.status !== 'open') continue;
			if (standing === 'onHold') figures.onHoldINR += entry.amountINR;
			else if (standing === 'due') figures.dueINR += entry.amountINR;
			else if (inYear(entry.paidMonth)) figures.paidINR += entry.amountINR;
			continue;
		}
		// A minus line dropped since (its credit note was cancelled) took nothing back.
		if (entry.status === 'cancelled') continue;
		if (inYear(entry.payDate)) figures.takenBackINR += -entry.amountINR;
		if (entry.status === 'open' && entry.payDate <= monthEnd(month)) figures.dueINR -= takeBackLeftINR(entry);
	}
	return {
		earnedThisYearINR: roundMoney(figures.earnedThisYearINR),
		onHoldINR: roundMoney(figures.onHoldINR),
		dueINR: roundMoney(figures.dueINR),
		paidINR: roundMoney(figures.paidINR),
		takenBackINR: roundMoney(figures.takenBackINR),
	};
}

/** Adds up people's figures (d1's Total row). */
export function sumCommissionFigures(rows: readonly CommissionFigures[]): CommissionFigures {
	const keys = Object.keys(NO_COMMISSION) as Array<keyof CommissionFigures>;
	return Object.fromEntries(
		keys.map((key) => [key, roundMoney(rows.reduce((s, row) => s + row[key], 0))]),
	) as unknown as CommissionFigures;
}
