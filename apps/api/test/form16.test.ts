import { Reflector } from '@nestjs/core';
import { INCOME_TAX_2026 } from '@saha-textile/core-domain';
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

describe('the Part B print', () => {
	const base = {
		seller: { name: 'K.R. Marketing', lines: [] },
		employee: { name: 'Dev Roy', code: 'EMP-9', designation: 'Cashier', pan: 'ABCPR1234Z' },
		employer: { pan: null, tan: null },
		year: '2026-27',
		previousSalaryPaise: 0,
		previousTdsPaise: 0,
		quartersPaise: [0, 0, 0, 0] as const,
	};

	it('names an earlier employer’s salary and TDS, the rebate, surcharge and tax still payable', () => {
		const data = form16Data({
			...base,
			working: working({ salaryPaise: 5_000_00, rebatePaise: 100, surchargePaise: 200, taxPaise: 1_000 }),
			previousSalaryPaise: 2_000_00,
			previousTdsPaise: 300,
			quartersPaise: [100, 100, 100, 100],
		});
		expect(labels(data)).toEqual([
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
			quartersPaise: [500, 0, 0, 0],
		});
		expect(labels(over).at(-1)).toBe('Tax deducted above the tax for the year');
		expect(over.values['taxRegime']).toBe('Old regime');
		expect(labels(form16Data({ ...base, working: working() })).at(-1)).toBe('TDS for the year');
		// The format builder's example is Asha Basu's year.
		expect(previewDocument('form16').values['employeeName']).toBe('Asha Basu');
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

function build(options: { employee?: unknown; runs?: unknown[]; profile?: unknown } = {}) {
	// Locations brief §9b: Form 16 is company-wide, under the TAN, never a location's.
	const sellerOf = vi.fn(async (_ref: unknown) => ({ name: 'K.R. Marketing', lines: [] }));
	const rendered: [string, DocumentData][] = [];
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
	);
	return { service, rendered, sellerOf };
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

	it('refuses a year not ready and a person unknown; prints with no company profile or declaration', async () => {
		const { service } = build({ runs: [run('2027-02')] });
		await expect(service.pdf('emp_1', '2026-27')).rejects.toMatchObject({
			response: { message: 'form16_not_ready' },
		});
		await expect(service.pdf('emp_x', '2026-27')).rejects.toMatchObject({
			response: { message: 'employee_not_found' },
		});
		const bare = build({ employee: employee({ taxDeclarations: [] }), runs: [run('2027-03')], profile: null });
		await bare.service.pdf('emp_1', '2026-27');
		const data = bare.rendered[0]?.[1] as DocumentData;
		expect(data.values).toMatchObject({ employerPan: '', employerTan: '' });
		expect(labels(data)).not.toContain('TDS by an earlier employer');
	});
});

describe('the Form 16 routes', () => {
	it('hand each call to the service behind accounts.index, and send the PDF', async () => {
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
		expect([perm('years'), perm('pdf')]).toEqual([['accounts.index'], ['accounts.index']]);
	});
});
