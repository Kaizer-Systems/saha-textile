import type { Employee } from '@saha-textile/contracts';
import type { TaxYearWorking } from '@saha-textile/core-domain';

import type { DocumentData } from './document-data';

/**
 * Revision 6, C6 (approved 2026-11-29): Form 16 Part B, the working of a person's salary TDS for a year, from the
 * payroll: the salary, what is exempt and deducted, the taxable income, the tax and cess, and the TDS by quarter with
 * the balance. Part A comes from the TRACES portal once the quarter's TDS return is filed; the two go to the employee
 * together. Its form number under the Income-tax Rules 2026 is confirmed with the CA before release (round 2, F11).
 */
export interface Form16Input {
	seller: DocumentData['seller'];
	employee: Pick<Employee, 'name' | 'code' | 'designation' | 'pan'>;
	employer: { pan: string | null; tan: string | null };
	year: string;
	/** The days of the year the person was employed here, joining to leaving: the period of employment it certifies. */
	employed: { from: string; to: string };
	working: TaxYearWorking;
	previousSalaryPaise: number;
	previousTdsPaise: number;
	/**
	 * TDS deducted by this employer in each return period of the year, in order: the quarters the TDS return rules
	 * (RS-TDS-DUE) give, never quarters written in code (owner lock, 12 Dec 2026).
	 */
	quarters: readonly { from: string; to: string; paise: number }[];
}

const money = (paise: number) =>
	`₹${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/** A month by its name ("April"), as the calendar names it. */
const monthName = (month: string) =>
	new Date(`${month}-01T00:00:00Z`).toLocaleString('en-GB', { month: 'long', timeZone: 'UTC' });
/** A day in full: "15 October 2026". */
const dayWords = (day: string) =>
	new Date(`${day}T00:00:00Z`).toLocaleString('en-GB', {
		day: 'numeric',
		month: 'long',
		year: 'numeric',
		timeZone: 'UTC',
	});
/** A return period's words: "April to June", or one month's name. */
const periodWords = (q: { from: string; to: string }) =>
	q.from === q.to ? monthName(q.from) : `${monthName(q.from)} to ${monthName(q.to)}`;

type Row = { cells: { label: string; value: string }; total?: boolean };

export function form16Data(input: Form16Input): DocumentData {
	const w = input.working;
	const row = (label: string, paise: number, total = false): Row => ({
		cells: { label, value: money(paise) },
		...(total ? { total: true } : {}),
	});
	const less = (label: string, paise: number): Row[] =>
		paise ? [{ cells: { label: `Less: ${label}`, value: `−${money(paise)}` } }] : [];
	const tds = input.quarters.reduce((sum, q) => sum + q.paise, 0) + input.previousTdsPaise;
	const balance = w.taxPaise - tds;
	const rows: Row[] = [
		{
			cells: {
				label: 'Employed here',
				value: `${dayWords(input.employed.from)} to ${dayWords(input.employed.to)}`,
			},
		},
		row('Gross salary', w.salaryPaise),
		...(input.previousSalaryPaise ? [row('of which, from an earlier employer', input.previousSalaryPaise)] : []),
		...less('house rent allowance exempt', w.hraExemptPaise),
		...less('standard deduction', w.standardDeductionPaise),
		...less('professional tax', w.professionalTaxPaise),
		...less('80C, own PF included', w.s80cPaise),
		...less('section 126, health insurance and medical', w.healthPaise),
		...less('home loan interest', w.homeLoanPaise),
		row('Taxable income', w.taxablePaise, true),
		row('Tax on taxable income', w.slabTaxPaise),
		...less('rebate under section 87A', w.rebatePaise),
		...(w.surchargePaise ? [row('Surcharge', w.surchargePaise)] : []),
		row('Health and education cess', w.cessPaise),
		row('Tax for the year, rounded', w.taxPaise, true),
		...(input.previousTdsPaise ? [row('TDS by an earlier employer', input.previousTdsPaise)] : []),
		...input.quarters.map((q) => row(`TDS, ${periodWords(q)}`, q.paise)),
		row('TDS for the year', tds, true),
		...(balance > 0 ? [row('Tax still payable', balance)] : []),
		...(balance < 0 ? [row('Tax deducted above the tax for the year', -balance)] : []),
	];
	const regime = `${w.regime === 'new' ? 'New' : 'Old'} regime`;
	// The title block prints a document's number and date: the year and the regime stand in their places.
	return {
		doc: 'form16',
		title: 'Form 16, Part B',
		number: `Financial year ${input.year}`,
		date: regime,
		seller: input.seller,
		values: {
			financialYear: input.year,
			taxRegime: regime,
			employeeName: input.employee.name,
			employeeCode: input.employee.code,
			employeePan: input.employee.pan,
			designation: input.employee.designation,
			employerPan: input.employer.pan ?? '',
			employerTan: input.employer.tan ?? '',
			partANote:
				'Part A, with the tax deposited against the PAN, comes from the TRACES portal once the quarterly TDS return is filed.',
		},
		parties: {},
		payTables: { taxWorking: { rows } },
		signatures: { signatory: '' },
	};
}
