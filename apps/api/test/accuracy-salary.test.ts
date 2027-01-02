import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	BankAccountWrite,
	CompanyProfileWrite,
	EmployeeWrite,
	ImportBringIn,
	LocationWrite,
	SalaryRevisionInput,
	TdsChallanWrite,
} from '@saha-textile/contracts';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { BanksService } from '../src/banks/banks.service';
import { CompanyService } from '../src/company/company.service';
import { BooksImportService } from '../src/ledger/books-import';
import { LedgerService } from '../src/ledger/ledger.service';
import { TdsService } from '../src/ledger/tds.service';
import { LocationsService } from '../src/locations/locations.service';
import { DocumentFormatsService } from '../src/documents/document-formats.service';
import type { DocumentData } from '../src/documents/document-data';
import { AttendanceDaysService } from '../src/payroll/attendance-days';
import { Form16Service } from '../src/payroll/form16';
import { PayrollReturnsService } from '../src/payroll/payroll-returns.service';
import { PayrollService } from '../src/payroll/payroll.service';
import { SalaryRevisionsService } from '../src/payroll/salary-revisions';
import { Books, bootOn, canRun, OWNER_ID, owner, rs, service, shutDown } from './accuracy/boot';

/**
 * REQUEST-37: income tax on salary, the TDS on each payslip, a CTC increment and the books, through the real API on a
 * test database of its own for the whole year 2026-27, every figure checked against the answer worked by hand.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_accuracy_salary_test -- npx vitest run test/accuracy-salary.test.ts
 *
 * - Asha Basu, old regime: ₹1,50,000 a month with rent in Kolkata, 80C, section 126 for herself and her senior parents,
 *   and home loan interest, all proven.
 * - Bina Roy, new regime: ₹2,00,000 a month, raised from October to a CTC of ₹27,60,000 a year, the CTC split over
 *   her own heads with the gratuity provision inside it.
 */
const months = [
	'2026-04',
	'2026-05',
	'2026-06',
	'2026-07',
	'2026-08',
	'2026-09',
	'2026-10',
	'2026-11',
	'2026-12',
	'2027-01',
	'2027-02',
	'2027-03',
];
const next = (month: string) => {
	const [y, m] = month.split('-').map(Number) as [number, number];
	return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
};

/**
 * Hand-worked TDS a month. Asha: the year's tax 1,02,980 (below), spread over the months left, each month's share
 * rounded to the rupee: 8,582 eight times and 8,581 four times. Bina: 24,375 a month from April to September on
 * 24,00,000 a year; from October 31,400 a month on the raised pay (below).
 */
const ASHA_TDS = [8_582, 8_582, 8_582, 8_582, 8_582, 8_581, 8_582, 8_581, 8_582, 8_581, 8_582, 8_581];
const BINA_TDS = [24_375, 24_375, 24_375, 24_375, 24_375, 24_375, 31_400, 31_400, 31_400, 31_400, 31_400, 31_400];
const BINA_GROSS = (month: string) => (month >= '2026-10' ? 224_601 : 200_000);
/** West Bengal's labour welfare fund: 3 from each person (15 from the employer) in June and December. */
const LWF = (month: string) => (month.endsWith('-06') || month.endsWith('-12') ? 3 : 0);

describe.skipIf(!canRun())('income tax and TDS on salary through a year, with a CTC increment (REQUEST-37)', () => {
	let app: NestFastifyApplication;
	let books: Books;
	const ids = { store: '', hdfc: '', asha: '', bina: '' };

	beforeAll(async () => {
		app = await bootOn('saha_textile_accuracy_salary_test');
		books = new Books(app);
	}, 120_000);
	afterAll(() => shutDown(app));
	const clock = (iso: string) => {
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date(iso));
	};
	afterEach(() => vi.useRealTimers());

	it('sets up the company, its store, its bank and its books', async () => {
		const company = service(app, CompanyService);
		await company.saveProfile(
			CompanyProfileWrite.parse({
				kind: 'proprietorship',
				legalName: 'Test Salaries',
				tradeName: 'Test Salaries',
				pan: 'AAAPS9876Q',
				// V-06 (audit, 12 Dec 2026): salary TDS is paid by challan and certified on Form 16 under a TAN.
				tan: 'CALT98765Q',
				booksStartOn: '2026-04-01',
				proprietor: { name: 'Test Proprietor', pan: 'AAAPS9876Q', openingCapitalINR: 5_000_000 },
			}),
			OWNER_ID,
			true,
			null,
		);
		// The welfare fund and gratuity are switched on: payroll follows the Feature switches (owner, 2 Dec 2026), and
		// Bina's CTC carries her gratuity provision.
		await company.saveFeatures(
			{ locations: true, stores: true, tds: true, payroll: true, lwf: true, gratuity: true },
			OWNER_ID,
			true,
			null,
		);
		ids.store = (
			await service(app, LocationsService).create(
				LocationWrite.parse({
					name: 'Park Street office',
					shortCode: 'PKS',
					warehouse: true,
					store: true,
					shipsOnline: true,
					address: '10 Park Street',
					pin: '700016',
					city: 'Kolkata',
					stateCode: '19',
				}),
				OWNER_ID,
			)
		).id;
		await service(app, LedgerService).setUpBooks(OWNER_ID);
		ids.hdfc = (
			await service(app, BanksService).add(
				BankAccountWrite.parse({
					kind: 'current',
					ifsc: 'HDFC0000001',
					bankName: 'HDFC Bank',
					holder: 'Test Salaries',
					number: '50200099990000',
					shortName: 'HDFC current account',
					locationId: ids.store,
					locationIds: [ids.store],
				}),
				owner,
			)
		).id;
		await books.load();
		await service(app, BooksImportService).bringIn(
			ImportBringIn.parse({
				source: 'template_csv',
				startOn: '2026-04-01',
				fileName: 'opening.csv',
				text: [
					'Ledger,Group,Debit,Credit',
					'Capital,Capital Account,,5000000',
					'HDFC current account,Bank Accounts,5000000,',
				].join('\n'),
				locationId: ids.store,
			}),
			owner,
		);
		expect(await books.trial('2026-04-01')).toEqual({
			Capital: rs(-5_000_000),
			'HDFC current account': rs(5_000_000),
		});
	}, 120_000);

	it('takes on Asha under the old regime with her declarations and Bina under the new one', async () => {
		const payroll = service(app, PayrollService);
		const person = (over: Record<string, unknown>) =>
			EmployeeWrite.parse({
				locationId: ids.store,
				joinedOn: '2026-04-01',
				ptState: '19',
				pfOn: false,
				esiOn: false,
				...over,
			});
		ids.asha = (
			await payroll.createEmployee(
				person({
					name: 'Asha Basu',
					pan: 'ABCPB1234A',
					dateOfBirth: '1985-06-12',
					taxRegime: 'old',
					structure: { basic: 75_000, hra: 37_500, special: 37_500 },
					taxDeclarations: [
						{
							year: '2026-27',
							regime: 'old',
							rentMonthlyINR: 40_000,
							rentCity: 'Kolkata',
							s80cINR: 150_000,
							s80dINR: 25_000,
							s126ParentsINR: 50_000,
							s126ParentsSenior: true,
							homeLoanInterestINR: 200_000,
							proof: { rent: true, s80c: true, s80d: true, s126Parents: true, homeLoan: true },
						},
					],
				}),
			)
		).id;
		ids.bina = (
			await payroll.createEmployee(
				person({
					name: 'Bina Roy',
					pan: 'ABCPR1234B',
					dateOfBirth: '1990-01-20',
					taxRegime: 'new',
					structure: { basic: 100_000, hra: 40_000, special: 60_000 },
				}),
			)
		).id;
		expect(ids.bina).toBeTruthy();
	}, 120_000);

	it('runs every month, raises Bina’s CTC from October, deducts TDS and pays it by challan', async () => {
		const payroll = service(app, PayrollService);
		const attendance = service(app, AttendanceDaysService);
		const tds = service(app, TdsService);
		for (const [index, month] of months.entries()) {
			const [y, m] = month.split('-').map(Number) as [number, number];
			const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
			if (month === '2026-10') {
				// Hand-worked CTC split. Code wages are basic and DA, or half the gross when that is more. Now: gross
				// 2,00,000 + gratuity on 1,00,000 x 15/26/12 = 4,808, a month's CTC 2,04,808. New: 27,60,000 / 12 =
				// 2,30,000, split as her heads stand in the CTC: basic 2,30,000 x 1,00,000 / 2,04,808 = 1,12,300; HRA
				// 2,30,000 x 40,000 / 2,04,808 = 44,920; special the rest after the gratuity: 67,381, the gross 2,24,601
				// whose half 1,12,300.50 is the code wages, gratuity 5,399.
				const revisions = service(app, SalaryRevisionsService);
				const input = SalaryRevisionInput.parse({
					way: { kind: 'ctc', yearINR: 2_760_000 },
					from: '2026-10-01',
					reason: 'Annual increment',
				});
				const preview = await revisions.preview(ids.bina, input);
				expect(preview.now).toMatchObject({ grossINR: 200_000, employerINR: 4_808, ctcMonthINR: 204_808 });
				expect(preview.next).toMatchObject({
					structure: expect.objectContaining({ basic: 112_300, hra: 44_920, special: 67_381 }),
					grossINR: 224_601,
					employerINR: 5_399,
					ctcMonthINR: 230_000,
				});
				expect(preview.arrears).toBeNull();
				await revisions.accept(ids.bina, input, owner, new Date('2026-10-01T04:00:00Z'));
			}
			clock(`${next(month)}-01T05:00:00Z`);
			for (let day = 1; day <= days; day += 1)
				await attendance.markEveryone(owner, ids.store, `${month}-${String(day).padStart(2, '0')}`, {
					status: 'present',
					reason: 'Full attendance',
				});
			await attendance.lock(owner, month);
			const run = await payroll.prepare(month);
			const row = (id: string) => run.rows.find((r) => r.employeeId === id);
			const ashaTds = ASHA_TDS[index] as number;
			const binaTds = BINA_TDS[index] as number;
			// West Bengal professional tax above 40,000 a month: 200 each.
			expect([month, row(ids.asha)?.grossPaise, row(ids.asha)?.ptPaise, row(ids.asha)?.tdsPaise]).toEqual([
				month,
				rs(150_000),
				rs(200),
				rs(ashaTds),
			]);
			expect([month, row(ids.bina)?.grossPaise, row(ids.bina)?.tdsPaise, row(ids.bina)?.netPaise]).toEqual([
				month,
				rs(BINA_GROSS(month)),
				rs(binaTds),
				rs(BINA_GROSS(month) - 200 - binaTds - LWF(month)),
			]);
			expect([row(ids.asha)?.lwfEmployeePaise ?? 0, row(ids.asha)?.netPaise]).toEqual([
				rs(LWF(month)),
				rs(150_000 - 200 - ashaTds - LWF(month)),
			]);
			let step = await payroll.step(
				month,
				{ to: 'approved', bankLedgerId: null, paidOn: null, version: run.version },
				owner,
			);
			step = await payroll.step(
				month,
				{ to: 'posted', bankLedgerId: null, paidOn: null, version: step.version },
				owner,
			);
			await payroll.step(
				month,
				{
					to: 'paid',
					bankLedgerId: books.ledgerId('HDFC current account'),
					paidOn: `${next(month)}-01`,
					version: step.version,
				},
				owner,
			);
			vi.useRealTimers();
			// The month's salary TDS sits on TDS payable as section 392, paid by challan by the 7th (March's by 30 April).
			const due = (await tds.payable()).find((r) => r.month === month && r.code === '392');
			expect(due).toMatchObject({ deductedINR: ashaTds + binaTds, paidINR: 0 });
			if (month === '2027-03') {
				expect(due?.dueOn).toBe('2027-04-30');
				continue;
			}
			// Audit 2 DT-04: a challan is recorded on or after the day it was paid, never ahead of it.
			clock(`${next(month)}-07T06:00:00Z`);
			await tds.challan(
				TdsChallanWrite.parse({
					month,
					code: '392',
					amountINR: ashaTds + binaTds,
					paidOn: `${next(month)}-07`,
					cin: `0510308 ${next(month).replace('-', '')}07 ${String(index + 1).padStart(5, '0')}`,
					paidFromLedgerId: books.ledgerId('HDFC current account'),
				}),
				owner,
			);
			vi.useRealTimers();
		}
		// Hand-worked, the year's tax.
		// Asha, old regime: salary 18,00,000; rent allowance exempt the least of 4,50,000 received, rent 4,80,000 less
		// 10% of basic (90,000) = 3,90,000, and half of basic in Kolkata 4,50,000: 3,90,000; standard deduction 50,000;
		// PT 2,400; 80C 1,50,000; section 126 25,000 for herself and 50,000 for her senior parents; home loan 2,00,000.
		// Taxable 9,32,600: 5% of 2,50,000 = 12,500 + 20% of 4,32,600 = 86,520, 99,020 + 4% cess 3,960.80 = 1,02,980.
		// Bina, new regime: 6 x 2,00,000 + 6 x 2,24,601 = 25,47,606 less 75,000 = 24,72,606, to the ten 24,72,610:
		// 20,000 + 40,000 + 60,000 + 80,000 + 1,00,000 + 30% of 72,610 (21,783) = 3,21,783 + cess 12,871.32 = 3,34,650;
		// less 6 x 24,375 deducted = 1,88,400 over six months: 31,400 a month.
		const sum = (values: readonly number[]) => values.reduce((s, v) => s + v, 0);
		expect([sum(ASHA_TDS), sum(BINA_TDS)]).toEqual([102_980, 334_650]);
		// Hand-worked books on 31 March 2027: salaries 18,00,000 + 25,47,606 = 43,47,606; March's net pay owed
		// (1,41,219 + 1,93,001 = 3,34,220) and its TDS (8,581 + 31,400 = 39,981); PT 12 x 400 = 4,800 owed; the welfare
		// fund 4 x (3 + 15) = 72 owed, the employer's 60 an expense. HDFC 50,00,000 - net pay April to February
		// 35,70,944 - challans April to February (4,37,630 - 39,981 = 3,97,649) = 10,31,407.
		expect(await books.trial('2027-03-31')).toEqual({
			Capital: rs(-5_000_000),
			'HDFC current account': rs(1_031_407),
			'Salaries and wages': rs(4_347_606),
			'Employer labour welfare fund': rs(60),
			'Salary payable': rs(-334_220),
			'TDS payable': rs(-39_981),
			'Professional tax payable': rs(-4_800),
			'Labour welfare fund payable': rs(-72),
		});
	}, 300_000);

	it('shows the TDS on the payslip and in the quarter’s TDS return', async () => {
		const returns = service(app, PayrollReturnsService);
		const slip = await returns.payslip('2026-10', ids.bina);
		expect(slip.grossPaise).toBe(rs(224_601));
		expect(slip.deductions.find((d) => d.key === 'tds')?.paise).toBe(rs(31_400));
		expect(slip.earnings).toEqual(
			expect.arrayContaining([
				{ head: 'basic', paise: rs(112_300) },
				{ head: 'hra', paise: rs(44_920) },
				{ head: 'special', paise: rs(67_381) },
			]),
		);
		const file = await returns.file('tds', '2026-10');
		expect(file.fileName).toBe('Form-138-2026-10-to-2026-12.csv');
		const lines = file.text.trim().split(/\r?\n/);
		expect(lines).toEqual(
			expect.arrayContaining([
				'ABCPB1234A,Asha Basu,2026-10,2026-11-01,150000,8582',
				'ABCPR1234B,Bina Roy,2026-10,2026-11-01,224601,31400',
				'ABCPR1234B,Bina Roy,2026-12,2027-01-01,224601,31400',
			]),
		);
		// A row for each of them in each of the quarter's three months, under the heading.
		expect(lines).toHaveLength(7);
	}, 120_000);

	it('makes each person’s Form 16 Part B for the year from the payroll (revision 6, C6)', async () => {
		const form16 = service(app, Form16Service);
		expect(await form16.years(ids.asha)).toEqual([{ year: '2026-27', regime: 'old', lastMonth: '2027-03' }]);
		const printed: DocumentData[] = [];
		vi.spyOn(service(app, DocumentFormatsService), 'renderActive').mockImplementation(async (_doc, data) => {
			printed.push(data as DocumentData);
			return new Uint8Array([37]);
		});
		const rows = async (id: string) => {
			const file = await form16.pdf(id, '2026-27');
			expect(file.fileName).toMatch(/^form16-part-b-2026-27-/);
			const data = printed.at(-1) as DocumentData;
			return (data.payTables?.taxWorking?.rows ?? []).map((r) => [r.cells['label'], r.cells['value']]);
		};
		// Hand-worked as above. Asha's TDS by quarter: 3 x 8,582; 2 x 8,582 + 8,581; the same; 8,581 + 8,582 + 8,581.
		expect(await rows(ids.asha)).toEqual([
			['Employed here', '1 April 2026 to 31 March 2027'],
			['Gross salary', '₹18,00,000.00'],
			['Less: house rent allowance exempt', '−₹3,90,000.00'],
			['Less: standard deduction', '−₹50,000.00'],
			['Less: professional tax', '−₹2,400.00'],
			['Less: 80C, own PF included', '−₹1,50,000.00'],
			['Less: section 126, health insurance and medical', '−₹75,000.00'],
			['Less: home loan interest', '−₹2,00,000.00'],
			['Taxable income', '₹9,32,600.00'],
			['Tax on taxable income', '₹99,020.00'],
			['Health and education cess', '₹3,961.00'],
			['Tax for the year, rounded', '₹1,02,980.00'],
			['TDS, April to June', '₹25,746.00'],
			['TDS, July to September', '₹25,745.00'],
			['TDS, October to December', '₹25,745.00'],
			['TDS, January to March', '₹25,744.00'],
			['TDS for the year', '₹1,02,980.00'],
		]);
		expect((printed.at(-1) as DocumentData).values).toMatchObject({
			financialYear: '2026-27',
			taxRegime: 'Old regime',
			employeePan: 'ABCPB1234A',
		});
		// Bina, new regime: 3 x 24,375 a quarter to September, then 3 x 31,400.
		expect(await rows(ids.bina)).toEqual([
			['Employed here', '1 April 2026 to 31 March 2027'],
			['Gross salary', '₹25,47,606.00'],
			['Less: standard deduction', '−₹75,000.00'],
			['Taxable income', '₹24,72,610.00'],
			['Tax on taxable income', '₹3,21,783.00'],
			['Health and education cess', '₹12,871.00'],
			['Tax for the year, rounded', '₹3,34,650.00'],
			['TDS, April to June', '₹73,125.00'],
			['TDS, July to September', '₹73,125.00'],
			['TDS, October to December', '₹94,200.00'],
			['TDS, January to March', '₹94,200.00'],
			['TDS for the year', '₹3,34,650.00'],
		]);
		await expect(form16.pdf(ids.asha, '2025-26')).rejects.toMatchObject({
			response: { message: 'form16_not_ready' },
		});
	}, 120_000);
});
