import { Reflector } from '@nestjs/core';
import { INCOME_TAX_2026, TDS_DUE_DATES } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { PERMISSIONS_KEY } from '../src/auth/session.guard';
import type { DocumentData } from '../src/documents/document-data';
import { previewDocument } from '../src/documents/document-previews';
import { form16Data } from '../src/documents/form16-print';
import { Form16Controller, Form16Service } from '../src/payroll/form16';

/** Revision 6, C6: Form 16 Part B, worked out from the payroll for a person and a year. */

const working = (patch: Record<string, number | string> = {}) =>
	({
		regime: 'new',
		salaryPaise: 0,
		hraExemptPaise: 0,
		standardDeductionPaise: 0,
		deductionsPaise: 0,
		s80cPaise: 0,
		healthPaise: 0,
		homeLoanPaise: 0,
		professionalTaxPaise: 0,
		taxablePaise: 0,
		slabTaxPaise: 0,
		rebatePaise: 0,
		surchargePaise: 0,
		cessPaise: 0,
		taxPaise: 0,
		...patch,
	}) as never;
const labels = (data: DocumentData) => (data.payTables?.taxWorking?.rows ?? []).map((r) => r.cells['label']);
/** A year's four quarters as the TDS return rules give them, with the TDS of each. */
const quarters = (...paise: number[]) =>
	[
		['2026-04', '2026-06'],
		['2026-07', '2026-09'],
		['2026-10', '2026-12'],
		['2027-01', '2027-03'],
	].map(([from, to], at) => ({ from: from as string, to: to as string, paise: paise[at] ?? 0 }));

describe('the Part B print', () => {
	const base = {
		seller: { name: 'K.R. Marketing', lines: [] },
		employee: { name: 'Dev Roy', code: 'EMP-9', designation: 'Cashier', pan: 'ABCPR1234Z' },
		employer: { pan: null, tan: null },
		year: '2026-27',
		employed: { from: '2026-04-01', to: '2027-03-31' },
		previousSalaryPaise: 0,
		previousTdsPaise: 0,
		quarters: quarters(),
	};

	it('names an earlier employer’s salary and TDS, the rebate, surcharge and tax still payable', () => {
		const data = form16Data({
			...base,
			working: working({ salaryPaise: 5_000_00, rebatePaise: 100, surchargePaise: 200, taxPaise: 1_000 }),
			previousSalaryPaise: 2_000_00,
			previousTdsPaise: 300,
			quarters: quarters(100, 100, 100, 100),
		});
		expect(labels(data)).toEqual([
			'Employed here',
			'Gross salary',
			'of which, from an earlier employer',
			'Taxable income',
			'Tax on taxable income',
			'Less: rebate under section 87A',
			'Surcharge',
			'Health and education cess',
			'Tax for the year, rounded',
			'TDS by an earlier employer',
			'TDS, April to June',
			'TDS, July to September',
			'TDS, October to December',
			'TDS, January to March',
			'TDS for the year',
			'Tax still payable',
		]);
		expect(data.payTables?.taxWorking?.rows.at(-1)?.cells['value']).toBe('₹3.00');
		expect(data.values).toMatchObject({ taxRegime: 'New regime', employerPan: '', employerTan: '' });
		// The title shows the year and the regime where a document's number and date go.
		expect([data.number, data.date]).toEqual(['Financial year 2026-27', 'New regime']);
	});

	it('says when more was deducted than the year’s tax, and leaves the balance out when they match', () => {
		const over = form16Data({
			...base,
			working: working({ regime: 'old', taxPaise: 100 }),
			quarters: quarters(500),
		});
		expect(labels(over).at(-1)).toBe('Tax deducted above the tax for the year');
		expect(over.values['taxRegime']).toBe('Old regime');
		expect(labels(form16Data({ ...base, working: working() })).at(-1)).toBe('TDS for the year');
		// The format builder's example is Asha Basu's year.
		expect(previewDocument('form16').values['employeeName']).toBe('Asha Basu');
	});

	it('names each return period by its months, one month by its own name (owner lock: periods from the rules)', () => {
		const monthly = form16Data({
			...base,
			working: working(),
			quarters: [
				{ from: '2026-04', to: '2026-09', paise: 100 },
				{ from: '2026-10', to: '2026-10', paise: 50 },
			],
		});
		expect(labels(monthly).filter((l) => l?.startsWith('TDS,'))).toEqual([
			'TDS, April to September',
			'TDS, October',
		]);
	});
});

const employee = (patch: Record<string, unknown> = {}) => ({
	id: 'emp_1',
	name: 'Asha Basu',
	code: 'EMP-1',
	designation: 'Manager',
	pan: 'ABCPB1234A',
	taxRegime: 'old',
	dateOfBirth: '1985-06-12',
	locationId: 'loc_1',
	joinedOn: '2020-04-01',
	leftOn: null,
	taxDeclarations: [{ year: '2026-27', regime: 'old', previousSalaryINR: 1_000, previousTdsINR: 10, proof: {} }],
	...patch,
});
const row = (month: string, patch: Record<string, unknown> = {}) => ({
	employeeId: 'emp_1',
	grossPaise: 100_000_00,
	pfEmployeePaise: 0,
	ptPaise: 200_00,
	tdsPaise: 1_000_00,
	headsPaise: { basic: 50_000_00, hra: 25_000_00 },
	tax: { regime: 'old' },
	...patch,
	month,
});
const run = (month: string, status = 'paid', rows: unknown[] = [row(month)]) => ({ month, status, rows });

function build(options: { employee?: unknown; runs?: unknown[]; profile?: unknown; dueRules?: unknown[] } = {}) {
	// Locations brief §9b: Form 16 is company-wide, under the TAN, never a location's.
	const sellerOf = vi.fn(async (_ref: unknown) => ({ name: 'K.R. Marketing', lines: [] }));
	const rendered: [string, DocumentData][] = [];
	const templates = { ruleSetEntries: vi.fn(async (_code: string) => options.dueRules ?? TDS_DUE_DATES.entries) };
	const service = new Form16Service(
		{ get: async (id: string) => (id === 'emp_1' ? (options.employee ?? employee()) : null) } as never,
		{ list: async () => options.runs ?? [] } as never,
		{ forMonth: vi.fn(async () => ({ incomeTax: INCOME_TAX_2026 })) } as never,
		{
			getProfile: async () =>
				options.profile === undefined ? { pan: 'DBYPS6736R', tan: 'CALK12345E' } : options.profile,
		} as never,
		{
			sellerOf,
			renderActive: async (doc: string, data: DocumentData) => (rendered.push([doc, data]), new Uint8Array([37])),
		} as never,
		// The year's quarters: the TDS return rules (RS-TDS-DUE) as shipped, unless a test gives others.
		templates as never,
	);
	return { service, rendered, sellerOf, templates };
}

describe('the years a person’s Part B can be made for', () => {
	it('is each year whose last month for them is posted or paid, newest first, with the regime it used', async () => {
		const months = ['2026-04', '2026-05', '2027-03', '2027-04', '2027-05'];
		const { service } = build({
			runs: [
				...months.map((m) => run(m)),
				run('2028-03', 'draft'),
				run('2025-03', 'posted', [row('2025-03', { tax: undefined })]),
				run('2024-03', 'paid', [row('2024-03', { employeeId: 'emp_2' })]),
			],
		});
		expect(await service.years('emp_1')).toEqual([
			{ year: '2026-27', regime: 'old', lastMonth: '2027-03' },
			{ year: '2024-25', regime: 'old', lastMonth: '2025-03' },
		]);
		await expect(service.years('emp_x')).rejects.toMatchObject({ response: { message: 'employee_not_found' } });
	});

	it('takes the month a leaver left as the year’s last', async () => {
		const { service } = build({
			employee: employee({ leftOn: '2026-09-15' }),
			runs: [run('2026-08'), run('2026-09')],
		});
		expect(await service.years('emp_1')).toEqual([{ year: '2026-27', regime: 'old', lastMonth: '2026-09' }]);
	});
});

describe('making a Part B', () => {
	it('counts pay brought in from before the books start as this employer’s own, by month and by quarter (GL-1)', async () => {
		const month = (m: string, tdsINR: number) => ({
			month: m,
			heads: { basic: 50_000, da: 0, hra: 25_000, special: 25_000, conveyance: 0, other: 0 },
			paidDays: 30,
			pfINR: 0,
			esiINR: 0,
			ptINR: 200,
			tdsINR,
			bonusWagesINR: 0,
			bonusProvidedINR: 0,
		});
		const openingPay = [
			{ year: '2026-27', months: [month('2026-06', 900), month('2026-04', 700)], note: 'The old payroll' },
		];
		const { service, rendered } = build({
			employee: employee({ joinedOn: '2026-04-10', leftOn: '2026-09-15', taxDeclarations: [], openingPay }),
			// June was also run here: that run's row counts, and the month brought in for it does not.
			runs: [run('2026-06'), run('2026-09')],
		});
		await service.pdf('emp_1', '2026-27');
		const cells = Object.fromEntries(
			((rendered[0]?.[1] as DocumentData).payTables?.taxWorking?.rows ?? []).map((r) => [
				r.cells['label'],
				r.cells['value'],
			]),
		);
		expect(cells).toMatchObject({
			'Employed here': '10 April 2026 to 15 September 2026',
			'Gross salary': '₹3,00,000.00',
			'TDS, April to June': '₹1,700.00',
			'TDS, July to September': '₹1,000.00',
			'TDS for the year': '₹2,700.00',
		});
		expect(Object.keys(cells)).not.toContain('of which, from an earlier employer');
		// Left before these books began: their year is ready from the months brought in alone.
		const left = build({
			employee: employee({ leftOn: '2026-06-30', taxDeclarations: [], openingPay }),
		});
		expect(await left.service.years('emp_1')).toEqual([{ year: '2026-27', regime: 'old', lastMonth: '2026-06' }]);
	});

	it('works the year from every month paid, the TDS by quarter and the earlier employer’s figures', async () => {
		const { service, rendered, sellerOf } = build({
			runs: [
				run('2026-04'),
				run('2026-07'),
				run('2026-10'),
				run('2027-01'),
				run('2027-03', 'paid', [row('2027-03', { headsPaise: undefined })]),
			],
		});
		const file = await service.pdf('emp_1', '2026-27');
		expect(file).toEqual({ fileName: 'form16-part-b-2026-27-Asha-Basu.pdf', data: new Uint8Array([37]) });
		expect(sellerOf).toHaveBeenCalledWith({
			doc: 'form16',
			id: '2026-27:emp_1',
			locationId: null,
			companyWide: true,
			issuedAt: null,
		});
		const [doc, data] = rendered[0] as [string, DocumentData];
		const cells = Object.fromEntries(
			(data.payTables?.taxWorking?.rows ?? []).map((r) => [r.cells['label'], r.cells['value']]),
		);
		expect(doc).toBe('form16');
		// Five months of 1,00,000 and an earlier employer's 1,000; 1,000 of TDS a month, two in January to March.
		expect(cells).toMatchObject({
			'Gross salary': '₹5,01,000.00',
			'of which, from an earlier employer': '₹1,000.00',
			'TDS by an earlier employer': '₹10.00',
			'TDS, April to June': '₹1,000.00',
			'TDS, January to March': '₹2,000.00',
			'TDS for the year': '₹5,010.00',
		});
		expect(data.values).toMatchObject({ employerPan: 'DBYPS6736R', employerTan: 'CALK12345E' });
	});

	it('refuses a year not ready and a person unknown; prints with no PAN or declaration', async () => {
		const { service } = build({ runs: [run('2027-02')] });
		await expect(service.pdf('emp_1', '2026-27')).rejects.toMatchObject({
			response: { message: 'form16_not_ready' },
		});
		await expect(service.pdf('emp_x', '2026-27')).rejects.toMatchObject({
			response: { message: 'employee_not_found' },
		});
		const bare = build({
			employee: employee({ taxDeclarations: [] }),
			runs: [run('2027-03')],
			profile: { pan: null, tan: 'CALK12345E' },
		});
		await bare.service.pdf('emp_1', '2026-27');
		const data = bare.rendered[0]?.[1] as DocumentData;
		expect(data.values).toMatchObject({ employerPan: '', employerTan: 'CALK12345E' });
		expect(labels(data)).not.toContain('TDS by an earlier employer');
	});

	it('splits the year by the TDS return rules in force, and refuses while none are installed', async () => {
		const { service, templates } = build({ runs: [run('2027-03')] });
		await service.pdf('emp_1', '2026-27');
		// Every installed entry; each month of the year takes the one in force for it, never today's.
		expect(templates.ruleSetEntries).toHaveBeenCalledWith('RS-TDS-DUE');
		const none = build({ runs: [run('2027-03')], dueRules: [] });
		await expect(none.service.pdf('emp_1', '2026-27')).rejects.toMatchObject({
			response: { message: 'tds_due_dates_not_installed' },
		});
		expect(none.rendered).toEqual([]);
	});

	it('refuses a Part B while the company has no TAN, or no profile at all (V-06, s.203A)', async () => {
		for (const profile of [null, { pan: 'DBYPS6736R', tan: null }]) {
			const { service, rendered } = build({ runs: [run('2027-03')], profile });
			await expect(service.pdf('emp_1', '2026-27')).rejects.toMatchObject({
				response: { message: 'form16_tan_missing' },
			});
			expect(rendered).toEqual([]);
		}
	});
});

describe('the Form 16 routes', () => {
	it('hand each call to the service behind payroll.index, and send the PDF', async () => {
		const form16 = {
			years: vi.fn(async () => 'years'),
			pdf: vi.fn(async () => ({ fileName: 'f.pdf', data: new Uint8Array([37]) })),
		};
		const controller = new Form16Controller(form16 as never);
		expect(await controller.years('emp_1')).toBe('years');
		const headers: Record<string, string> = {};
		let sent: unknown = null;
		const reply = {
			header(name: string, value: string) {
				headers[name] = value;
				return this;
			},
			send: (body: unknown) => void (sent = body),
		};
		await controller.pdf('emp_1', '2026-27', reply as never);
		expect(form16.pdf).toHaveBeenCalledWith('emp_1', '2026-27');
		expect([headers['Content-Disposition'], sent instanceof Buffer]).toEqual([
			'attachment; filename="f.pdf"',
			true,
		]);
		const perm = (m: keyof Form16Controller) => new Reflector().get(PERMISSIONS_KEY, Form16Controller.prototype[m]);
		expect([perm('years'), perm('pdf')]).toEqual([['payroll.index'], ['payroll.index']]);
	});
});
