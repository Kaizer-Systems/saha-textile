import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	BankAccountWrite,
	CompanyProfileWrite,
	CounterSaleWrite,
	EmployeeWrite,
	GstOpeningWrite,
	GstRegistrationWrite,
	ImportBringIn,
	JournalVoucherWrite,
	LocationWrite,
	MoneyLandingWrite,
	PurchaseEntryWrite,
	PurchaseGoodsCheck,
	ShopDetailsWrite,
	SupplierPaymentWrite,
	SupplierWrite,
} from '@saha-textile/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { ReconcileService } from '../src/banks/reconcile.service';
import { BanksService } from '../src/banks/banks.service';
import { StatementsService as BankStatementsService } from '../src/banks/statements.service';
import { CompanyService } from '../src/company/company.service';
import { CounterSalesService } from '../src/counter/counter-sales.service';
import { GstOpeningService } from '../src/gst/gst-opening.service';
import { GstReturnsService } from '../src/gst/gst-returns.service';
import { GstSetOffService } from '../src/gst/gst-set-off.service';
import { Gstr2bService } from '../src/gst/gstr2b.service';
import { BooksImportService } from '../src/ledger/books-import';
import { LedgerService } from '../src/ledger/ledger.service';
import { MoneyLandingService } from '../src/ledger/money-landing';
import { YearCloseService } from '../src/ledger/year-close';
import { LocationsService } from '../src/locations/locations.service';
import { AttendanceDaysService } from '../src/payroll/attendance-days';
import { PayrollService } from '../src/payroll/payroll.service';
import { OpeningStockService } from '../src/purchasing/opening-stock.service';
import { PurchaseEntriesService } from '../src/purchasing/purchase-entries.service';
import { PurchaseLocations } from '../src/purchasing/purchase-locations';
import { warningKey } from '../src/purchasing/purchase-entry-builder';
import { ShopDetailsService } from '../src/purchasing/shop-details.service';
import { StockCountsService } from '../src/purchasing/stock-counts.service';
import { SuppliersService } from '../src/purchasing/suppliers.service';
import { StatementsService } from '../src/reports/statements.service';
import { Books, bootOn, canRun, gstin, key, OWNER_ID, owner, rs, service, shutDown } from './accuracy/boot';
import { addCatalogue, CATALOGUE } from './accuracy/catalogue';

/**
 * Brief 26 B13: the offline business, a partnership of three (the owner, working, and his parents), through the year
 * 2026-27 on a test database of its own: capital fixed with current accounts, interest on capital at 12% worked day by
 * day, the working partner's monthly remuneration inside s.40(b)'s limit, the rest shared 40:30:30, drawings, TDS on
 * what the partners are paid, and the year's trading, payroll, GST and banks. Every figure is checked against the
 * answer worked by hand beside it. Names and numbers are made up for the test.
 */
const PAN = 'AAAFS7777K';
const GSTIN = gstin('19', PAN);
const term = (id: string, name: string, pan: string, share: number, over: Record<string, unknown> = {}) => ({
	id,
	name,
	pan,
	working: false,
	profitSharePercent: share,
	interestOnCapitalPercent: 12,
	remunerationBasis: 'none',
	monthlyRemunerationINR: 0,
	...over,
});
const MONTHS = ['04', '05', '06', '07', '08', '09', '10', '11', '12', '01', '02', '03'].map((m) =>
	Number(m) >= 4 ? `2026-${m}` : `2027-${m}`,
);
const next = (month: string) => {
	const [y, m] = month.split('-').map(Number) as [number, number];
	return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
};

describe.skipIf(!canRun())('the offline partnership: a year of books', () => {
	let app: NestFastifyApplication;
	let books: Books;
	const ids = { store: '', hdfc: '', weavers: '', rina: '' };

	beforeAll(async () => {
		app = await bootOn('saha_textile_accuracy_firm_test');
		books = new Books(app);
	}, 120_000);
	afterAll(() => shutDown(app));
	const clock = (iso: string) => {
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date(iso));
	};
	// The year's entries are typed when it is over: nothing in the books may be dated after today.
	const YEAR_END = '2027-03-31T10:00:00Z';
	beforeEach(() => clock(YEAR_END));
	afterEach(() => vi.useRealTimers());

	/** A payment out of HDFC to a ledger (or a receipt into it), as the accountant types it. */
	const bankVoucher = (
		date: string,
		kind: 'payment' | 'receipt',
		name: string,
		rupees: number,
		narration: string,
	) => {
		const hdfc = books.ledgerId('HDFC current account');
		const other = books.ledgerId(name);
		const lines =
			kind === 'payment'
				? [
						{ ledgerId: other, locationId: ids.store, debitPaise: rs(rupees) },
						{ ledgerId: hdfc, locationId: ids.store, creditPaise: rs(rupees) },
					]
				: [
						{ ledgerId: hdfc, locationId: ids.store, debitPaise: rs(rupees) },
						{ ledgerId: other, locationId: ids.store, creditPaise: rs(rupees) },
					];
		return service(app, LedgerService).postByHand(
			JournalVoucherWrite.parse({ idempotencyKey: key(), kind, date, narration, lines }),
			owner,
		);
	};

	let serial = 0;
	const arn = (month: string) =>
		`AA19${month.slice(5)}${month.slice(2, 4)}${String((serial += 1)).padStart(7, '0')}A`;
	/** A month's GSTR-1 and GSTR-3B once it is over: prepared, checked, approved, set off and marked filed. */
	const fileMonth = async (month: string) => {
		const ledger = service(app, LedgerService);
		const returns = service(app, GstReturnsService);
		const twoB = service(app, Gstr2bService);
		const setOff = service(app, GstSetOffService);
		const day = `${next(month)}-10`;
		// The month is over: each return is prepared, checked and approved, and only then marked filed.
		clock(`${next(month)}-21T06:00:00Z`);
		let sales = await returns.prepare(
			{
				gstRegistrationId: 'gst_firm',
				returnType: 'GSTR-1',
				month,
				adjustments: [],
				pmt06Method: 'self_assessment',
			},
			owner,
		);
		expect(sales.problems).toEqual([]);
		sales = await returns.step(sales.id, { to: 'checked', version: sales.version }, owner);
		await returns.step(sales.id, { to: 'approved', version: sales.version }, owner);
		await ledger.markFiled(
			{
				gstRegistrationId: 'gst_firm',
				returnType: 'GSTR-1',
				month,
				arn: arn(month),
				filedOn: day,
				acknowledgement: null,
			},
			owner,
		);
		const bills =
			month === '2026-08'
				? [
						{
							ctin: gstin('19', 'AAAFS1234B'),
							trdnm: 'Shantipur Weavers',
							supprd: '082026',
							supfildt: '11-09-2026',
							inv: [
								{
									inum: 'SPW/26-27/0101',
									dt: '10-08-2026',
									val: 525_000,
									txval: 500_000,
									igst: 0,
									cgst: 12_500,
									sgst: 12_500,
									cess: 0,
									rev: 'N',
									itcavl: 'Y',
								},
							],
						},
					]
				: [];
		const period = `${month.slice(5)}${month.slice(0, 4)}`;
		await twoB.import(
			{
				gstRegistrationId: 'gst_firm',
				file: { data: { gstin: GSTIN, rtnprd: period, docdata: { b2b: bills } } },
			},
			owner,
		);
		let draft = await returns.prepare(
			{
				gstRegistrationId: 'gst_firm',
				returnType: 'GSTR-3B',
				month,
				adjustments: [],
				pmt06Method: 'self_assessment',
			},
			owner,
		);
		// Hand-worked: output 11,250 a head in each sale month; August's bill gives 12,500 a head, 11,250 used and
		// 1,250 carried to November (used there before cash); cash May 11,250, August nil, November 10,000, February
		// 11,250, a head.
		const cash = { '2026-05': 11_250, '2026-08': 0, '2026-11': 10_000, '2027-02': 11_250 }[month] ?? 0;
		expect([draft.setOff?.cash.cgst, draft.setOff?.cash.sgst]).toEqual([rs(cash), rs(cash)]);
		expect(draft.problems).toEqual([]);
		draft = await returns.step(draft.id, { to: 'checked', version: draft.version }, owner);
		draft = await returns.step(draft.id, { to: 'approved', version: draft.version }, owner);
		const s = draft.setOff;
		const owed = (s?.liability.cgst ?? 0) + (s?.liability.sgst ?? 0) + (s?.liability.igst ?? 0);
		if (owed > 0)
			await setOff.post(
				draft.id,
				{
					bankAccountId: ids.hdfc,
					paidOn: `${next(month)}-20`,
					challan: `CPIN${month.replace('-', '')}`,
					version: draft.version,
				},
				owner,
			);
		await ledger.markFiled(
			{
				gstRegistrationId: 'gst_firm',
				returnType: 'GSTR-3B',
				month,
				arn: arn(month),
				filedOn: `${next(month)}-20`,
				acknowledgement: null,
			},
			owner,
		);
		clock(YEAR_END);
	};

	it('sets up the firm with its deed, its GST registration, the store and its books', async () => {
		const company = service(app, CompanyService);
		await company.saveProfile(
			CompanyProfileWrite.parse({
				kind: 'partnership',
				legalName: 'Saha Textile (offline)',
				tradeName: 'Saha Textile',
				pan: PAN,
				booksStartOn: '2026-04-01',
				partnersCapital: 'fixed_with_current',
				interestBasis: 'daily',
				lossYearCharges: false,
				partners: [
					term('p_one', 'Partner One', 'ABCPA1111A', 40, {
						working: true,
						remunerationBasis: 'monthly',
						monthlyRemunerationINR: 30_000,
						capitalINR: 500_000,
					}),
					term('p_two', 'Partner Two', 'ABCPB2222B', 30, { capitalINR: 300_000 }),
					term('p_three', 'Partner Three', 'ABCPC3333C', 30, { capitalINR: 200_000 }),
				],
			}),
			OWNER_ID,
			true,
			null,
		);
		await company.saveFeatures(
			// The welfare fund is switched on: payroll follows the Feature switches (owner, 2 Dec 2026).
			{
				locations: true,
				stores: true,
				tax_invoices: true,
				tds: true,
				payroll: true,
				pf: true,
				esi: true,
				lwf: true,
			},
			OWNER_ID,
			true,
			null,
		);
		const registration = await company.saveRegistration(
			null,
			GstRegistrationWrite.parse({
				gstin: GSTIN,
				legalName: 'Saha Textile (offline)',
				terms: { from: '2026-04-01', kind: 'regular', scheme: 'monthly' },
			}),
			true,
			() => 'gst_firm',
		);
		ids.store = (
			await service(app, LocationsService).create(
				LocationWrite.parse({
					name: 'Hatibagan store',
					shortCode: 'HTB',
					warehouse: true,
					store: true,
					address: '2 Hatibagan Road',
					pin: '700004',
					stateCode: '19',
					city: 'Kolkata',
					gstRegistrationId: registration.id,
				}),
				OWNER_ID,
			)
		).id;
		// Settings › Shop details: its GSTIN is the State purchase tax is worked out from, never assumed (MC-05);
		// saved after the store, so no first location is made from it.
		await service(app, ShopDetailsService).update(
			ShopDetailsWrite.parse({
				legalName: 'Saha Textile (offline)',
				gstin: GSTIN,
				address: '2 Hatibagan Road',
				city: 'Kolkata',
				pin: '700004',
			}),
			OWNER_ID,
			{ canEdit: true },
		);
		await service(app, LedgerService).setUpBooks(OWNER_ID);
		ids.hdfc = (
			await service(app, BanksService).add(
				BankAccountWrite.parse({
					kind: 'current',
					ifsc: 'HDFC0000002',
					bankName: 'HDFC Bank',
					holder: 'Saha Textile',
					number: '50200087654321',
					shortName: 'HDFC current account',
					locationId: ids.store,
					locationIds: [ids.store],
				}),
				owner,
			)
		).id;
		await books.load();
		// Each partner has a capital and a current account (fixed capital), and the firm the appropriation ledgers.
		for (const name of ['Partner One', 'Partner Two', 'Partner Three']) {
			expect(books.ledgerNamed(`${name} capital`)).toBeTruthy();
			expect(books.ledgerNamed(`${name} current account`)).toBeTruthy();
		}
		await service(app, MoneyLandingService).save(
			MoneyLandingWrite.parse({
				receivedByBank: books.ledgerId('HDFC current account'),
				paidByBank: books.ledgerId('HDFC current account'),
				paidInCash: books.ledgerId('Cash'),
				expectedUpdatedAt: null,
			}),
			OWNER_ID,
		);
	}, 120_000);

	it('brings in the opening balances and the stock behind them', async () => {
		// Hand-worked: capitals 5,00,000 + 3,00,000 + 2,00,000 = stock 6,00,000 (600 tant at 1,000) + HDFC 3,50,000
		// + cash 50,000.
		const csv = [
			'Ledger,Group,Debit,Credit',
			'Partner One capital,Capital Account,,500000',
			'Partner Two capital,Capital Account,,300000',
			'Partner Three capital,Capital Account,,200000',
			'Stock in hand,Stock-in-Hand,600000,',
			'HDFC current account,Bank Accounts,350000,',
			'Cash,Cash-in-Hand,50000,',
		].join('\n');
		await service(app, BooksImportService).bringIn(
			ImportBringIn.parse({ source: 'template_csv', startOn: '2026-04-01', text: csv, locationId: ids.store }),
			owner,
		);
		await addCatalogue();
		await service(app, OpeningStockService).post(
			[{ row: 1, sku: CATALOGUE.tant.sku, quantity: 600, unitCostINR: 1_000, receivedOn: null, note: '' }],
			`opening-${key()}`,
			OWNER_ID,
		);
		expect(await books.trial('2026-04-01')).toEqual({
			'Partner One capital': rs(-500_000),
			'Partner Two capital': rs(-300_000),
			'Partner Three capital': rs(-200_000),
			'Stock in hand': rs(600_000),
			'HDFC current account': rs(350_000),
			Cash: rs(50_000),
		});
	}, 120_000);

	it('trades through the year: four counter sales by UPI and one supplier bill, paid', async () => {
		const sales = service(app, CounterSalesService);
		// The store's one employee, who sells over its counter: every bill names who sold it.
		ids.rina = (
			await service(app, PayrollService).createEmployee(
				EmployeeWrite.parse({
					name: 'Rina Das',
					locationId: ids.store,
					joinedOn: '2025-04-01',
					dateOfBirth: '1990-05-01',
					ptState: '19',
					pan: 'ABCPD1234E',
					structure: { basic: 10_000, hra: 3_000, special: 3_000 },
				}),
			)
		).id;
		// Each sale: 250 tant at 1,890 with 5% in = 4,72,500 (taxable 4,50,000, CGST 11,250, SGST 11,250).
		const sell = async (day: string, ref: string) => {
			clock(`${day}T07:00:00Z`);
			const sale = await sales.sell(
				CounterSaleWrite.parse({
					locationId: ids.store,
					lines: [{ productId: CATALOGUE.tant.productId, quantity: 250 }],
					buyer: { name: 'Bulk buyer', address: '5 College Street, Kolkata' },
					payments: [{ method: 'upi', amountINR: 472_500, reference: ref }],
					expectedTotalINR: 472_500,
					salesmanEmployeeId: ids.rina,
					requestKey: key(),
				}),
				owner,
				new Date(`${day}T07:00:00Z`),
			);
			expect(sale.totalINR).toBe(472_500);
			clock(YEAR_END);
		};
		await sell('2026-05-15', 'UPI 700001');
		// 500 tant at 1,000 from Shantipur in August, 5% inside West Bengal: 5,00,000 + 12,500 + 12,500 = 5,25,000.
		const weavers = await service(app, SuppliersService).create(
			SupplierWrite.parse({
				legalName: 'Shantipur Weavers',
				shortName: 'SPW',
				kind: 'regular',
				gstin: gstin('19', 'AAAFS1234B'),
				stateCode: '19',
				address: { line: 'Shantipur', city: 'Nadia', pin: '741404' },
				paymentTermsDays: 30,
			}),
			OWNER_ID,
		);
		ids.weavers = weavers.id;
		const entries = service(app, PurchaseEntriesService);
		let entry = await entries.create(
			PurchaseEntryWrite.parse({
				supplierId: weavers.id,
				billNumber: 'SPW/26-27/0101',
				billDate: '2026-08-10',
				goodsReceivedOn: '2026-08-10',
				// §1 (7 Dec 2026): received where the stock was counted before, the default stock location.
				locationId: await service(app, PurchaseLocations).defaultId(),
				printedTotalINR: 525_000,
				lines: [{ variantId: CATALOGUE.tant.variantId, quantity: 500, unitPriceINR: 1_000, gstRatePct: 5 }],
			}),
			owner,
		);
		entry = await entries.checkGoods(
			entry.id,
			PurchaseGoodsCheck.parse({
				lines: entry.lines.map((row) => ({
					lineId: row.lineId,
					accepted: row.quantity,
					damaged: 0,
					missing: 0,
				})),
			}),
			owner,
		);
		const preview = await entries.postPreview(entry.id, owner);
		entry = await entries.post(
			entry.id,
			{ acceptWarningCodes: preview.warnings.map(warningKey), requestKey: `post-${key()}` },
			owner,
		);
		await entries.recordPayment(
			entry.id,
			SupplierPaymentWrite.parse({
				amountINR: 525_000,
				paidOn: '2026-08-20',
				mode: 'bank_transfer',
				reference: 'NEFT 88',
			}),
			OWNER_ID,
		);
		await sell('2026-08-15', 'UPI 700002');
		await sell('2026-11-15', 'UPI 700003');
		await sell('2027-02-15', 'UPI 700004');
	}, 120_000);

	it('takes the partners’ drawings and a capital addition', async () => {
		await books.load();
		await bankVoucher('2026-09-30', 'payment', 'Partner One current account', 60_000, 'Drawings, Partner One');
		await bankVoucher('2026-10-01', 'receipt', 'Partner One capital', 100_000, 'Capital brought in by Partner One');
		await bankVoucher('2026-12-31', 'payment', 'Partner Two current account', 20_000, 'Drawings, Partner Two');
	}, 120_000);

	it('pays one employee all year: PF, ESI, professional tax and the welfare fund', async () => {
		const payroll = service(app, PayrollService);
		const attendance = service(app, AttendanceDaysService);
		for (const month of MONTHS) {
			const [y, m] = month.split('-').map(Number) as [number, number];
			const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
			clock(`${next(month)}-01T05:00:00Z`);
			for (let day = 1; day <= days; day += 1)
				await attendance.markEveryone(owner, ids.store, `${month}-${String(day).padStart(2, '0')}`, {
					status: 'present',
					reason: 'Full attendance',
				});
			await attendance.lock(owner, month);
			const run = await payroll.prepare(month);
			// Hand-worked, gross 16,000: PF 12% of 10,000 = 1,200 each side (EPS 833); ESI 0.75% = 120 and 3.25% = 520;
			// PT 130; the welfare fund 3 (and 15) in June and December. Net 14,550 (14,547).
			const lwf = month.endsWith('-06') || month.endsWith('-12') ? 3 : 0;
			expect(run.rows[0]).toMatchObject({
				grossPaise: rs(16_000),
				pfEmployeePaise: rs(1_200),
				epsPaise: rs(833),
				esiEmployeePaise: rs(120),
				esiEmployerPaise: rs(520),
				ptPaise: rs(130),
				lwfEmployeePaise: rs(lwf),
				netPaise: rs(14_550 - lwf),
			});
			// EPF admin 0.5% of 10,000 is 50, under the 500 a month the scheme asks at least; EDLI 0.5% = 50.
			expect([run.pfAdminPaise, run.edliPaise]).toEqual([rs(500), rs(50)]);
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
			if (month === '2027-03') continue;
			await books.load();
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
			clock(YEAR_END);
			// The month's dues, paid on the 15th: PF 1,200 + 1,200 + 500 + 50 = 2,950; ESI 640; PT 130.
			await bankVoucher(`${next(month)}-15`, 'payment', 'PF payable', 2_950, 'EPF challan');
			await bankVoucher(`${next(month)}-15`, 'payment', 'ESI payable', 640, 'ESIC challan');
			await bankVoucher(`${next(month)}-15`, 'payment', 'Professional tax payable', 130, 'WB PT challan');
			if (lwf)
				await bankVoucher(`${next(month)}-15`, 'payment', 'Labour welfare fund payable', 18, 'WB LWF challan');
		}
		clock(YEAR_END);
	}, 300_000);

	it('files GSTR-1 and GSTR-3B every month, setting each sale month’s output off', async () => {
		// The first return from the app: no GSTR-3B was filed before, so its credit ledger starts empty.
		const none = { igst: 0, cgst: 0, sgst: 0 };
		await service(app, GstOpeningService).record(
			GstOpeningWrite.parse({
				gstRegistrationId: 'gst_firm',
				month: '2026-04',
				basis: 'none',
				lastPeriod: null,
				credit: none,
				toReclaim: none,
				expectedUpdatedAt: null,
			}),
			owner,
		);
		// March is filed once its bank statement is in: the bank's charge of 31 March carries GST.
		for (const month of MONTHS.slice(0, -1)) await fileMonth(month);
		clock(YEAR_END);
	}, 300_000);

	it('matches the year’s HDFC statement, counts the stock and closes the year by the deed', async () => {
		await books.load();
		const hdfcLedger = books.ledgerId('HDFC current account');
		const ledger = service(app, LedgerService);
		const year = await ledger.statement(
			hdfcLedger,
			{ from: '2026-04-01', to: '2027-03-31', locationIds: [] },
			owner,
		);
		// The bank's lines: every entry the books have on the account, the four UPI settlements, and the SMS charges.
		const lines = year.rows.map((row) => ({
			date: row.date,
			description: row.narration.toUpperCase().slice(0, 60),
			reference: '',
			outPaise: row.creditPaise,
			inPaise: row.debitPaise,
			balancePaise: null,
		}));
		for (const [date, ref] of [
			['2026-05-16', 'UPI 700001'],
			['2026-08-16', 'UPI 700002'],
			['2026-11-16', 'UPI 700003'],
			['2027-02-16', 'UPI 700004'],
		] as const)
			lines.push({
				date,
				description: `UPI SETTLEMENT ${ref}`,
				reference: ref,
				outPaise: 0,
				inPaise: rs(472_500),
				balancePaise: null,
			});
		lines.push({
			date: '2027-03-31',
			description: 'SMS ALERT CHG',
			reference: '',
			outPaise: rs(59),
			inPaise: 0,
			balancePaise: null,
		});
		lines.sort((a, b) => a.date.localeCompare(b.date));
		const closing = lines.reduce((sum, line) => sum + line.inPaise - line.outPaise, rs(350_000));
		// Hand-worked: 3,50,000 + UPI 18,90,000 + capital 1,00,000 - bill 5,25,000 - drawings 80,000 - net pay Apr-Feb
		// (9 x 14,550 + 2 x 14,547 = 1,60,044) - dues Apr-Feb (11 x 3,720 = 40,920, welfare fund 36) - GST cash 65,000
		// - charges 59 = 14,68,941.
		expect(closing).toBe(rs(1_468_941));
		await service(app, BankStatementsService).save(
			ids.hdfc,
			{ fileName: 'hdfc-2026-27.csv', openingPaise: rs(350_000), closingPaise: closing, lines },
			owner,
		);
		const reconcile = service(app, ReconcileService);
		const period = { from: '2026-04-01', to: '2027-03-31' };
		// A suggested entry the app drafts posts only through Confirm (refunds brief D1).
		for (const line of (await reconcile.view(ids.hdfc, { ...period, tab: 'suggested' })).items)
			await (line.draft
				? reconcile.confirm(ids.hdfc, line.id, { ...period, lines: null, narration: null }, owner)
				: reconcile.accept(ids.hdfc, line.id, period, owner));
		for (const line of (await reconcile.view(ids.hdfc, { ...period, tab: 'unmatched' })).items) {
			const day = Date.parse(line.date);
			const [entry] = (await reconcile.findEntries(ids.hdfc, '', new Date(`${line.date}T12:00:00Z`)))
				.filter((e) => e.inPaise === line.inPaise && e.outPaise === line.outPaise)
				.sort((a, b) => Math.abs(Date.parse(a.date) - day) - Math.abs(Date.parse(b.date) - day));
			expect(entry, line.description).toBeTruthy();
			await reconcile.link(ids.hdfc, line.id, { voucherIds: [entry?.voucherId ?? ''], topUp: null }, owner);
		}
		expect((await reconcile.view(ids.hdfc, { ...period, tab: 'accepted' })).counts).toEqual({
			suggested: 0,
			unmatched: 0,
			accepted: lines.length,
		});
		await fileMonth('2027-03');
		// 600 + 500 - 1,000 tant left at the year's end.
		clock(YEAR_END);
		const counts = service(app, StockCountsService);
		let count = await counts.start(
			{
				scope: { kind: 'all', categoryIds: [], variantIds: [] },
				locationId: ids.store,
				blind: false,
				counterIds: [],
				label: 'Year end',
			},
			OWNER_ID,
		);
		count = await counts.enter(
			count.id,
			{ lines: [{ variantId: CATALOGUE.tant.variantId, counted: 100, note: null }] },
			owner,
		);
		// V-17: the items with nothing in the books are confirmed in one logged step, so the count is full.
		await counts.confirmZeroLines(count.id, owner);
		await counts.finish(count.id, OWNER_ID);
		expect((await counts.post(count.id, owner)).status).toBe('posted');
		clock(YEAR_END);
		const years = service(app, YearCloseService);
		const after = new Date('2027-04-20T06:00:00Z');
		const { revision } = await years.view('2026-27');
		await years.confirm(
			'2026-27',
			{ profitChoice: null, accruals: true, suspenseNote: null, revision },
			owner,
			after,
		);
		const view = await years.view('2026-27');
		expect(view.checks.filter((check) => check.state === 'attention').map((check) => check.key)).toEqual([
			'closing',
		]);
		// Hand-worked, by the deed: profit before the partners 18,00,000 sales - 10,00,000 cost - 1,92,000 salaries
		// - 21,000 PF - 6,240 ESI - 30 welfare fund - 50 charges = 5,80,680. Interest at 12% day by day: One 60,000 on
		// 5,00,000 all year + 1,00,000 x 12% x 181/365 = 5,950.68 from 2 October, so 65,950.68; Two 36,000; Three 24,000.
		// Book profit 5,80,680 - 1,25,950.68 = 4,54,729.32; s.40(b) limit 90% of it = 4,09,256, so One's 3,60,000 is
		// within it. The rest, 94,729.32, shared 40:30:30 to the paisa: 37,891.73, 28,418.80, 28,418.79. TDS at 10% on
		// interest and remuneration over 20,000: 42,595, 3,600 and 2,400.
		expect(view.profitPlan).toMatchObject({
			option: 'deed',
			profitPaise: rs(580_680),
			bookProfitPaise: rs(454_729.32),
			remunerationLimitPaise: rs(409_256),
			remunerationDisallowedPaise: 0,
			interestDisallowedPaise: 0,
			chargesApplied: true,
			problems: [],
		});
		expect(
			(view.profitPlan?.rows ?? []).map((r) => [
				r.name,
				r.interestPaise,
				r.remunerationPaise,
				r.sharePaise,
				r.tdsPaise,
			]),
		).toEqual([
			['Partner One', rs(65_950.68), rs(360_000), rs(37_891.73), rs(42_595)],
			['Partner Two', rs(36_000), 0, rs(28_418.8), rs(3_600)],
			['Partner Three', rs(24_000), 0, rs(28_418.79), rs(2_400)],
		]);
		await years.postClosing('2026-27', owner, after);
		await years.close('2026-27', owner, after);
		// Hand-worked partners' accounts: One's current 65,950.68 + 3,60,000 + 37,891.73 - TDS 42,595 - drawings 60,000
		// = 3,61,247.41; Two's 36,000 + 28,418.80 - 3,600 - 20,000 = 40,818.80; Three's 24,000 + 28,418.79 - 2,400 =
		// 50,018.79; capitals 6,00,000 (with October's 1,00,000), 3,00,000 and 2,00,000.
		const trial = await books.trial('2027-03-31');
		expect(
			Object.fromEntries(
				Object.entries(trial).filter(([name]) => name.startsWith('Partner ') || name.includes('194T')),
			),
		).toEqual({
			'Partner One capital': rs(-600_000),
			'Partner Two capital': rs(-300_000),
			'Partner Three capital': rs(-200_000),
			'Partner One current account': rs(-361_247.41),
			'Partner Two current account': rs(-40_818.8),
			'Partner Three current account': rs(-50_018.79),
			'TDS payable on partners (194T)': rs(-48_595),
		});
		const reports = service(app, StatementsService);
		const pl = await reports.statement('profitLoss', { asAt: '2027-03-31' }, owner, '2027-04-20');
		const bs = await reports.statement('balanceSheet', { asAt: '2027-03-31' }, owner, '2027-04-20');
		const figures = (rows: typeof pl.rows) => Object.fromEntries(rows.map((row) => [row.key, row.thisYearPaise]));
		expect(figures(pl.rows)).toEqual({
			income: rs(1_800_000),
			revenue: rs(1_800_000),
			other_income: 0,
			expenses: rs(1_219_320),
			direct: rs(1_000_000),
			other_expenses: rs(219_320),
			// The layout's prior-period line (government corrections, E9): nothing belongs to an earlier year here.
			prior_period: 0,
			profit: rs(580_680),
		});
		// Balance sheet, 31 March 2027: capitals 11,00,000; current accounts 4,52,085; dues TDS 48,595 + PF 2,950 + ESI
		// 640 + PT 130 less GST credit 9 = 52,306; March's net pay 14,550 owed. Stock 1,00,000; cash 50,000 and HDFC
		// 14,68,941. Both sides 16,18,941; the profit is fully shared, so none is left for the year.
		expect(figures(bs.rows)).toEqual({
			funds_and_liabilities: rs(1_618_941),
			partners_capital: rs(1_100_000),
			partners_current: rs(452_085),
			year_profit: 0,
			borrowings: 0,
			trade_payables: 0,
			other_current_liabilities: rs(52_306),
			provisions: rs(14_550),
			assets: rs(1_618_941),
			fixed_assets: 0,
			investments: 0,
			inventories: rs(100_000),
			trade_receivables: 0,
			cash_and_bank: rs(1_518_941),
			loans_and_advances: 0,
			other_current_assets: 0,
		});
		expect([pl.problems, bs.problems]).toEqual([[], []]);
		// Revision 6, C3: each partner's capital and current account, a column each. Partner One brought in 1,00,000;
		// the current accounts take the year's share less TDS (4,21,247.41; 50,018.79; 60,818.80) and the drawings.
		const account = (name: string, rest: Record<string, number>) => ({
			name,
			openingPaise: 0,
			broughtInPaise: 0,
			profitPaise: 0,
			drawingsPaise: 0,
			otherPaise: 0,
			...rest,
		});
		expect(bs.capitalAccount).toEqual({
			style: 'columns',
			underKey: 'partners_capital',
			replaces: [],
			openingOn: '2026-04-01',
			columns: [
				account('Partner One capital', {
					openingPaise: rs(500_000),
					broughtInPaise: rs(100_000),
					closingPaise: rs(600_000),
				}),
				account('Partner Three capital', { openingPaise: rs(200_000), closingPaise: rs(200_000) }),
				account('Partner Two capital', { openingPaise: rs(300_000), closingPaise: rs(300_000) }),
				account('Partner One current account', {
					profitPaise: rs(421_247.41),
					drawingsPaise: rs(60_000),
					closingPaise: rs(361_247.41),
				}),
				account('Partner Three current account', { profitPaise: rs(50_018.79), closingPaise: rs(50_018.79) }),
				account('Partner Two current account', {
					profitPaise: rs(60_818.8),
					drawingsPaise: rs(20_000),
					closingPaise: rs(40_818.8),
				}),
			],
		});
	}, 300_000);
});
