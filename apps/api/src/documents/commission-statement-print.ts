import type { CommissionStatement, CommissionStatementRow } from '@saha-textile/contracts';
import { istDay } from '@saha-textile/core-domain';

import { longDate } from '../purchasing/purchase-order-document';
import type { DocumentData, DocumentRow } from './document-data';
import { money } from './record-prints';

/**
 * A person's sales commission statement as every commission statement format reads it (Salesman and commission brief,
 * pictures d1 and d2; owner, 23 Dec 2026). Every figure is the statement's own, as Payroll › Sales commission shows it
 * for the payroll month: nothing is worked out here. A statement tells what the books hold on the day it is printed,
 * so it carries that day and no number of its own.
 */

/** "May 2026". */
const monthName = (month: string): string =>
	new Date(`${month}-01T00:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
/** "May". */
const monthOnly = (month: string): string =>
	new Date(`${month}-01T00:00:00Z`).toLocaleDateString('en-IN', { month: 'long', timeZone: 'UTC' });

/** "₹1,914.29", a minus line "−₹20.00". */
const signed = (amountINR: number): string => `${amountINR < 0 ? '−' : ''}${money(Math.abs(amountINR))}`;

/** What a statement line prints of its entry. */
export type CommissionStatementLine = Pick<
	CommissionStatementRow,
	| 'kind'
	| 'orderNumber'
	| 'invoiceNumber'
	| 'itemTitle'
	| 'saleDate'
	| 'taxableINR'
	| 'amountINR'
	| 'earnedINR'
	| 'ruleSetName'
	| 'ruleSetVersion'
	| 'trace'
	| 'payDate'
	| 'cuts'
	| 'takesBack'
	| 'standing'
	| 'payrollMonth'
>;

/** A line that earned on its bill and was cut to nothing before it was paid (a return, a changed salesman). */
const cutToNothing = (row: CommissionStatementLine): boolean =>
	row.kind === 'earned' && row.amountINR === 0 && row.earnedINR > 0;

/** The bill: the tax invoice (the order's number on a bill without one), or the credit note of a minus line. */
const billOf = (row: CommissionStatementLine): string =>
	(row.kind === 'takeBack' ? row.takesBack?.creditNoteNumber : null) ?? row.invoiceNumber ?? row.orderNumber;

/** The piece; "…, returned 9 Apr 2026" once a return cut it; "Return of TI/…" on a minus line. */
function itemOf(row: CommissionStatementLine): string {
	const bill = row.invoiceNumber ?? row.orderNumber;
	if (row.kind === 'takeBack')
		return row.takesBack?.reason === 'salesmanChanged' ? `Salesman changed on ${bill}` : `Return of ${bill}`;
	const cut = row.cuts.at(-1);
	if (!cut) return row.itemTitle;
	const on = longDate(istDay(cut.at));
	return cut.reason === 'return' ? `${row.itemTitle}, returned ${on}` : `${row.itemTitle}, salesman changed ${on}`;
}

/** "V1 · band 3 · 2.5% · 90 days"; a minus line says when what it takes back was paid. */
function ruleOf(row: CommissionStatementLine): string {
	if (row.kind === 'takeBack') {
		const paid = row.takesBack?.paidMonth;
		return paid ? `paid in ${monthOnly(paid)}` : '';
	}
	const trace = row.trace;
	const parts: string[] = [];
	if (row.ruleSetVersion !== null) parts.push(`V${row.ruleSetVersion}`);
	if (trace?.band) parts.push(`band ${trace.band}`);
	else if (trace?.otherwise) parts.push('otherwise');
	if (trace?.result === 'percent' && trace.percent !== null) parts.push(`${trace.percent}%`);
	if (trace?.result === 'amount' && trace.unitAmountINR !== null) parts.push(money(trace.unitAmountINR));
	if (trace?.delayDays) parts.push(`${trace.delayDays} days`);
	return parts.length ? parts.join(' · ') : row.ruleSetName;
}

function standingOf(row: CommissionStatementLine, month: string): string {
	if (row.standing === 'due') return `Due in ${monthOnly(month)}`;
	if (row.standing === 'onHold') return 'On hold';
	return row.standing === 'paid' ? 'Paid' : 'Taken back';
}

function rowOf(row: CommissionStatementLine, month: string): DocumentRow {
	const gone = cutToNothing(row);
	return {
		kind: 'line',
		depth: 0,
		cells: {
			// A minus line's day is the day of the return that took it back.
			saleDate: longDate(row.kind === 'takeBack' ? row.payDate : row.saleDate),
			bill: billOf(row),
			commissionItem: itemOf(row),
			taxable: signed(row.taxableINR),
			commissionRule: ruleOf(row),
			// What it earned is still said on a line cut to nothing: the screen strikes it through.
			amount: gone ? `${signed(0)} (was ${signed(row.earnedINR)})` : signed(row.amountINR),
			payDate: gone ? '' : longDate(row.payDate),
			payrollMonth: row.payrollMonth ? monthName(row.payrollMonth) : 'not paid',
			standing: standingOf(row, month),
		},
	};
}

export interface CommissionStatementInput {
	seller: DocumentData['seller'];
	statement: Pick<CommissionStatement, 'month' | 'employee' | 'figures'> & {
		rows: readonly CommissionStatementLine[];
	};
	/** The India day it is printed on, `YYYY-MM-DD`. */
	printedOn: string;
}

export function commissionStatementData(input: CommissionStatementInput): DocumentData {
	const { statement } = input;
	const { employee, figures, month } = statement;
	const monthWords = monthName(month);
	return {
		doc: 'commissionStatement',
		title: 'Sales commission statement',
		// The title block prints a document's number and date: the payroll month and the day it is printed stand there.
		number: `Payroll month ${monthWords}`,
		date: `As on ${longDate(input.printedOn)}`,
		seller: input.seller,
		values: {
			month: monthWords,
			employeeName: employee.name,
			employeeCode: employee.code,
			designation: employee.designation,
			location: employee.locationName,
			commissionRuleSet: employee.ruleSetName ?? '',
		},
		parties: {},
		rows: statement.rows.map((row) => rowOf(row, month)),
		totals: {
			// The last row closes the box: what reaches the month's payslip.
			totals: [
				{ label: 'Earned this year', value: signed(figures.earnedThisYearINR) },
				{ label: 'Paid this year', value: signed(figures.paidINR) },
				{ label: 'Taken back this year', value: signed(figures.takenBackINR) },
				{ label: 'On hold for later months', value: signed(figures.onHoldINR) },
				{ label: `Due in ${monthWords}`, value: signed(figures.dueINR) },
			],
		},
		signatures: {},
	};
}
