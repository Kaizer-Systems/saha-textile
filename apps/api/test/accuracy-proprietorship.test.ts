import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	BankAccountWrite,
	BankTransferWrite,
	CashMoveWrite,
	CashSettingsWrite,
	CompanyProfileWrite,
	CounterExchangeWrite,
	CounterSaleWrite,
	EmployeeWrite,
	GstOpeningWrite,
	GstRegistrationWrite,
	ExpenseBillPayWrite,
	ExpenseBillWrite,
	ImportBringIn,
	JournalVoucherWrite,
	LedgerWrite,
	TdsChallanWrite,
	LocationWrite,
	MoneyLandingWrite,
	PurchaseEntryWrite,
	PurchaseGoodsCheck,
	ShopDetailsWrite,
	SupplierPaymentWrite,
	SupplierWrite,
} from '@saha-textile/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { BanksService } from '../src/banks/banks.service';
import { ReconcileService } from '../src/banks/reconcile.service';
import { StatementsService as BankStatementsService } from '../src/banks/statements.service';
import { CashMovesService } from '../src/cash/cash-moves.service';
import { CashService } from '../src/cash/cash.service';
import { CounterExchangeService } from '../src/counter/counter-exchange.service';
import { CounterSalesService } from '../src/counter/counter-sales.service';
import { CompanyService } from '../src/company/company.service';
import { ExpenseBillsService } from '../src/expense-bills/expense-bills';
import { BooksImportService } from '../src/ledger/books-import';
import { LedgerService } from '../src/ledger/ledger.service';
import { GstByMonthService } from '../src/gst/gst-by-month.service';
import { GstOpeningService } from '../src/gst/gst-opening.service';
import { GstReturnsService } from '../src/gst/gst-returns.service';
import { GstSetOffService } from '../src/gst/gst-set-off.service';
import { Gstr2bService } from '../src/gst/gstr2b.service';
import { MoneyLandingService } from '../src/ledger/money-landing';
import { AttendanceDaysService } from '../src/payroll/attendance-days';
import { PayrollReturnsService } from '../src/payroll/payroll-returns.service';
import { PayrollService } from '../src/payroll/payroll.service';
import { TdsService } from '../src/ledger/tds.service';
import { YearCloseService } from '../src/ledger/year-close';
import { LocationsService } from '../src/locations/locations.service';
import { StatementsService } from '../src/reports/statements.service';
import { OpeningStockService } from '../src/purchasing/opening-stock.service';
import { PurchaseEntriesService } from '../src/purchasing/purchase-entries.service';
import { PurchaseLocations } from '../src/purchasing/purchase-locations';
import { ShopDetailsService } from '../src/purchasing/shop-details.service';
import { StockCountsService } from '../src/purchasing/stock-counts.service';
import { warningKey } from '../src/purchasing/purchase-entry-builder';
import { SuppliersService } from '../src/purchasing/suppliers.service';
import {
	addStaff,
	Books,
	bootOn,
	canRun,
	count,
	gstin,
	key,
	OWNER_ID,
	owner,
	principal,
	refusal,
	rs,
	service,
	shutDown,
} from './accuracy/boot';
import { addCatalogue, CATALOGUE } from './accuracy/catalogue';

/**
 * Brief 26 B13: K.R. Marketing, a proprietorship, through the year 2026-27 on a test database of its own, every
 * figure checked against the answer worked by hand beside it. Names and numbers are made up for the test.
 */
const PAN = 'AAAPK1234C';
const GSTIN = gstin('19', PAN);
/** The month after. */
const next = (month: string) => {
	const [y, m] = month.split('-').map(Number) as [number, number];
	return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
};

describe.skipIf(!canRun())('K.R. Marketing (proprietorship): a year of books', () => {
	let app: NestFastifyApplication;
	let books: Books;
	const ids = {
		store: '',
		hdfc: '',
		sbi: '',
		weavers: '',
		firstBill: '',
		box: '',
		sheet: '',
		sale: '',
		rina: '',
		amit: '',
	};

	beforeAll(async () => {
		app = await bootOn('saha_textile_accuracy_kr_test');
		books = new Books(app);
	}, 120_000);
	afterAll(() => shutDown(app));
	// Steps that date themselves by the server's clock (attendance, payroll, a stock count) run with only the date moved.
	const clock = (iso: string) => {
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date(iso));
	};
	// The year's entries are typed when it is over: nothing in the books may be dated after today.
	const YEAR_END = '2027-03-31T10:00:00Z';
	beforeEach(() => clock(YEAR_END));
	afterEach(() => vi.useRealTimers());

	/** A month's return once it is over: prepared, checked, approved, and marked filed in the month after. */
	const fileReturn = async (returnType: 'GSTR-1' | 'GSTR-3B', month: string, arn: string) => {
		const returns = service(app, GstReturnsService);
		const at = new Date(`${next(month)}-21T05:00:00Z`);
		// GSTR-3B is worked out beside the month's GSTR-2B, which came with no bill of ours in it.
		if (returnType === 'GSTR-3B')
			await service(app, Gstr2bService).import(
				{
					gstRegistrationId: 'gst_kr',
					file: {
						data: { gstin: GSTIN, rtnprd: `${month.slice(5)}${month.slice(0, 4)}`, docdata: { b2b: [] } },
					},
				},
				owner,
				at,
			);
		let draft = await returns.prepare(
			{ gstRegistrationId: 'gst_kr', returnType, month, adjustments: [], pmt06Method: 'self_assessment' },
			owner,
			at,
		);
		expect(draft.problems, `${returnType} ${month}`).toEqual([]);
		draft = await returns.step(draft.id, { to: 'checked', version: draft.version }, owner, at);
		draft = await returns.step(draft.id, { to: 'approved', version: draft.version }, owner, at);
		await markFiled(returnType, month, arn, at);
		return draft;
	};
	const markFiled = (returnType: 'GSTR-1' | 'GSTR-3B', month: string, arn: string, at: Date) =>
		service(app, LedgerService).markFiled(
			{
				gstRegistrationId: 'gst_kr',
				returnType,
				month,
				arn,
				filedOn: `${next(month)}-${returnType === 'GSTR-1' ? '11' : '20'}`,
				acknowledgement: null,
			},
			owner,
			at,
		);

	it('sets up the company, its GST registration, the store and its books', async () => {
		const company = service(app, CompanyService);
		await company.saveProfile(
			CompanyProfileWrite.parse({
				kind: 'proprietorship',
				legalName: 'K.R. Marketing',
				tradeName: 'Saha Textile',
				pan: PAN,
				// V-06 (audit, 12 Dec 2026): TDS is paid by challan under a TAN.
				tan: 'CALK12345E',
				booksStartOn: '2026-04-01',
				proprietor: { name: 'Test Proprietor', pan: PAN, openingCapitalINR: 400_000 },
			}),
			OWNER_ID,
			true,
			null,
		);
		const registration = await company.saveRegistration(
			null,
			GstRegistrationWrite.parse({
				gstin: GSTIN,
				legalName: 'K.R. Marketing',
				tradeName: 'Saha Textile',
				terms: { from: '2026-04-01', kind: 'regular', scheme: 'monthly' },
			}),
			true,
			() => 'gst_kr',
		);
		// Switched on in Settings › Company › Features as the business would, before the first sale.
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
		const store = await service(app, LocationsService).create(
			LocationWrite.parse({
				name: 'Gariahat store',
				shortCode: 'GRH',
				warehouse: true,
				store: true,
				shipsOnline: true,
				address: '1 Gariahat Road',
				pin: '700019',
				stateCode: '19',
				city: 'Kolkata',
				gstRegistrationId: registration.id,
				counterCashBox: true,
			}),
			OWNER_ID,
		);
		ids.store = store.id;
		// Settings › Shop details: its GSTIN is the State purchase tax is worked out from, never assumed (MC-05);
		// saved after the store, so no first location is made from it.
		await service(app, ShopDetailsService).update(
			ShopDetailsWrite.parse({
				legalName: 'K.R. Marketing',
				tradeName: 'Saha Textile',
				gstin: GSTIN,
				address: '1 Gariahat Road',
				city: 'Kolkata',
				pin: '700019',
			}),
			OWNER_ID,
			{ canEdit: true },
		);
		await service(app, LedgerService).setUpBooks(OWNER_ID);

		const banks = service(app, BanksService);
		const account = (over: Record<string, unknown>) =>
			BankAccountWrite.parse({
				kind: 'current',
				ifsc: 'HDFC0000001',
				bankName: 'HDFC Bank',
				holder: 'K.R. Marketing',
				number: '50200012345678',
				shortName: 'HDFC current account',
				locationId: store.id,
				locationIds: [store.id],
				...over,
			});
		ids.hdfc = (await banks.add(account({}), owner)).id;
		// Kept for savings, linked to no location (B6).
		ids.sbi = (
			await banks.add(
				account({
					kind: 'savings',
					ifsc: 'SBIN0000001',
					bankName: 'State Bank of India',
					number: '30000012345',
					shortName: 'SBI savings account',
					locationIds: [],
				}),
				owner,
			)
		).id;
		await books.load();
		expect(books.ledgerNamed('HDFC current account')).toBeTruthy();
	}, 120_000);

	it('brings in the opening trial balance as on 31 March 2026', async () => {
		// Hand-worked: capital 4,00,000 = stock 2,50,000 + cash 20,000 + HDFC 1,30,000.
		const csv = [
			'Ledger,Group,Debit,Credit',
			'Capital,Capital Account,,400000',
			'Stock in hand,Stock-in-Hand,250000,',
			'Cash,Cash-in-Hand,20000,',
			'HDFC current account,Bank Accounts,130000,',
		].join('\n');
		await service(app, BooksImportService).bringIn(
			ImportBringIn.parse({
				source: 'template_csv',
				startOn: '2026-04-01',
				fileName: 'opening.csv',
				text: csv,
				locationId: ids.store,
			}),
			owner,
		);
		// The pieces behind the opening stock's 2,50,000, at the same costs as the year's purchases: 100 tant at 1,000,
		// 10 Banarasi at 9,000 and 30 kurtas at 2,000. Opening stock loads the items; the value came with the import.
		await addCatalogue();
		await service(app, OpeningStockService).post(
			[
				{ row: 1, sku: CATALOGUE.tant.sku, quantity: 100, unitCostINR: 1_000, receivedOn: null, note: '' },
				{ row: 2, sku: CATALOGUE.banarasi.sku, quantity: 10, unitCostINR: 9_000, receivedOn: null, note: '' },
				{ row: 3, sku: CATALOGUE.kurta.sku, quantity: 30, unitCostINR: 2_000, receivedOn: null, note: '' },
			],
			`opening-${key()}`,
			OWNER_ID,
		);
		await books.load();
		expect(await books.trial('2026-04-01')).toEqual({
			Capital: rs(-400_000),
			'Stock in hand': rs(250_000),
			Cash: rs(20_000),
			'HDFC current account': rs(130_000),
		});
	}, 120_000);

	it('moves money between the two bank accounts and books the proprietor’s drawings', async () => {
		await service(app, BanksService).transfer(
			BankTransferWrite.parse({
				fromId: ids.hdfc,
				toId: ids.sbi,
				amountPaise: rs(30_000),
				date: '2026-04-10',
				requestKey: key(),
			}),
			owner,
		);
		await service(app, LedgerService).postByHand(
			JournalVoucherWrite.parse({
				idempotencyKey: key(),
				kind: 'payment',
				date: '2026-05-05',
				narration: 'Drawings for household',
				lines: [
					{ ledgerId: books.ledgerId('Drawings'), locationId: ids.store, debitPaise: rs(25_000) },
					{
						ledgerId: books.ledgerId('HDFC current account'),
						locationId: ids.store,
						creditPaise: rs(25_000),
					},
				],
			}),
			owner,
		);
		// Hand-worked: HDFC 1,30,000 - 30,000 - 25,000 = 75,000; SBI 30,000; drawings 25,000.
		expect(await books.trial('2026-05-31')).toEqual({
			Capital: rs(-400_000),
			'Stock in hand': rs(250_000),
			Cash: rs(20_000),
			'HDFC current account': rs(75_000),
			'SBI savings account': rs(30_000),
			Drawings: rs(25_000),
		});
	}, 120_000);
	it('buys goods from a supplier in West Bengal and pays them from HDFC', async () => {
		await service(app, MoneyLandingService).save(
			MoneyLandingWrite.parse({
				receivedByBank: books.ledgerId('HDFC current account'),
				paidByBank: books.ledgerId('HDFC current account'),
				paidInCash: books.ledgerId('Cash'),
				expectedUpdatedAt: null,
			}),
			OWNER_ID,
		);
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
		const line = (variantId: string, quantity: number, unitPriceINR: number) => ({
			variantId,
			quantity,
			unitPriceINR,
			gstRatePct: 5,
		});
		// Hand-worked: 20 tant sarees at 1,000 and 5 Banarasi at 9,000 = 65,000; GST 5% inside West Bengal:
		// CGST 1,625 + SGST 1,625; the bill 68,250.
		let entry = await entries.create(
			PurchaseEntryWrite.parse({
				supplierId: weavers.id,
				billNumber: 'SPW/26-27/0041',
				billDate: '2026-04-15',
				goodsReceivedOn: '2026-04-15',
				// §1 (7 Dec 2026): received where the stock was counted before, the default stock location.
				locationId: await service(app, PurchaseLocations).defaultId(),
				printedTotalINR: 68_250,
				lines: [line(CATALOGUE.tant.variantId, 20, 1_000), line(CATALOGUE.banarasi.variantId, 5, 9_000)],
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
		expect(entry.status).toBe('posted');
		ids.firstBill = entry.id;
		await entries.recordPayment(
			entry.id,
			SupplierPaymentWrite.parse({
				amountINR: 68_250,
				paidOn: '2026-05-10',
				mode: 'bank_transfer',
				reference: 'NEFT 1',
				// Two banks: the payment says which one it left.
				paidFromLedgerId: books.ledgerId('HDFC current account'),
			}),
			OWNER_ID,
		);
		// Hand-worked: stock 2,50,000 + 65,000; input CGST and SGST 1,625 each; HDFC 75,000 - 68,250 = 6,750.
		expect(await books.trial('2026-05-31')).toEqual({
			Capital: rs(-400_000),
			'Stock in hand': rs(315_000),
			Cash: rs(20_000),
			'HDFC current account': rs(6_750),
			'SBI savings account': rs(30_000),
			Drawings: rs(25_000),
			'Input CGST': rs(1_625),
			'Input SGST': rs(1_625),
		});
	}, 120_000);
	it('brings in more capital, pays a tailoring bill with TDS (contractor) and deposits the TDS by challan', async () => {
		const ledger = service(app, LedgerService);
		const hdfc = books.ledgerId('HDFC current account');
		await ledger.postByHand(
			JournalVoucherWrite.parse({
				idempotencyKey: key(),
				kind: 'receipt',
				date: '2026-06-01',
				narration: 'Capital brought in by the proprietor',
				lines: [
					{ ledgerId: hdfc, locationId: ids.store, debitPaise: rs(100_000) },
					{ ledgerId: books.ledgerId('Capital'), locationId: ids.store, creditPaise: rs(100_000) },
				],
			}),
			owner,
		);
		const direct = (await ledger.chart()).groups.find((group) => group.systemKey === 'direct_expenses');
		const tailoring = await ledger.addLedger(
			LedgerWrite.parse({ name: 'Tailoring charges', groupId: direct?.id }),
			OWNER_ID,
		);
		const tailor = await service(app, SuppliersService).create(
			SupplierWrite.parse({
				legalName: 'Sen Tailoring Works',
				shortName: 'STW',
				kind: 'regular',
				gstin: gstin('19', 'AAFFS1234C'),
				stateCode: '19',
				address: { line: 'Jadavpur', city: 'Kolkata', pin: '700032' },
				paymentTermsDays: 15,
			}),
			OWNER_ID,
		);
		const bills = service(app, ExpenseBillsService);
		// Hand-worked: stitching 40,000 + GST 5% (CGST 1,000 + SGST 1,000) = 42,000.
		let bill = await bills.create(
			ExpenseBillWrite.parse({
				supplierId: tailor.id,
				billNumber: 'STW/118',
				billDate: '2026-06-20',
				locationId: ids.store,
				lines: [
					{
						expenseLedgerId: tailoring.id,
						what: 'Blouse stitching',
						sac: '998821',
						taxableINR: 40_000,
						gstRatePct: 5,
					},
				],
			}),
		);
		bill = await bills.post(bill.id, owner);
		const tds = service(app, TdsService);
		const choices = await tds.choices('2026-06-25');
		// From 1 April 2026 every deduction sits under s.393 of the Income-tax Act 2025 (194C before it).
		const contract = choices.find((choice) => choice.key === 'contractor_other_payment');
		expect(contract).toMatchObject({ code: '393', ratePercent: 2 });
		// Hand-worked: one bill above 30,000, to a firm: 2% of 40,000 (before GST) = 800; 41,200 reaches them.
		const quote = await tds.quote({
			key: contract?.key ?? '',
			baseINR: 40_000,
			supplierId: tailor.id,
			day: '2026-06-25',
		});
		expect(quote.amountINR).toBe(800);
		await bills.pay(
			bill.id,
			ExpenseBillPayWrite.parse({
				amountINR: 41_200,
				paidOn: '2026-06-25',
				mode: 'bank_transfer',
				paidFromLedgerId: hdfc,
				version: bill.version,
				tds: { key: contract?.key, baseINR: 40_000 },
			}),
			owner,
		);
		expect((await tds.payable()).map((row) => [row.month, row.code, row.deductedINR, row.paidINR])).toEqual([
			['2026-06', '393', 800, 0],
		]);
		await tds.challan(
			TdsChallanWrite.parse({
				month: '2026-06',
				code: '393',
				amountINR: 800,
				paidOn: '2026-07-07',
				cin: '0510308 07072026 00012',
				paidFromLedgerId: hdfc,
			}),
			owner,
		);
		// Hand-worked: HDFC 6,750 + 1,00,000 - 41,200 - 800 = 64,750; TDS payable back to nil; capital 5,00,000.
		expect(await books.trial('2026-07-31')).toEqual({
			Capital: rs(-500_000),
			'Stock in hand': rs(315_000),
			Cash: rs(20_000),
			'HDFC current account': rs(64_750),
			'SBI savings account': rs(30_000),
			Drawings: rs(25_000),
			'Input CGST': rs(2_625),
			'Input SGST': rs(2_625),
			'Tailoring charges': rs(40_000),
		});
	}, 120_000);
	it('takes on the store’s two people, who sell over its counter', async () => {
		const payroll = service(app, PayrollService);
		const person = (name: string, structure: Record<string, number>, over: Record<string, unknown> = {}) =>
			EmployeeWrite.parse({
				name,
				locationId: ids.store,
				joinedOn: '2026-04-01',
				dateOfBirth: '1990-05-01',
				ptState: '19',
				structure,
				...over,
			});
		// The business goes live in September: the salary and TDS of April to August are entered on each person.
		const before = (salaryINR: number, tdsINR: number) => ({
			taxDeclarations: [{ year: '2026-27', regime: 'new', previousSalaryINR: salaryINR, previousTdsINR: tdsINR }],
		});
		ids.rina = (
			await payroll.createEmployee(
				person(
					'Rina Das',
					{ basic: 12_000, hra: 3_000, special: 3_000 },
					{ pan: 'ABCPD1234E', ...before(90_000, 0) },
				),
			)
		).id;
		ids.amit = (
			await payroll.createEmployee(
				person(
					'Amit Sen',
					{ basic: 60_000, hra: 30_000, special: 30_000 },
					{ pan: 'ABCPS1234F', esiOn: false, ...before(600_000, 36_725) },
				),
			)
		).id;
	}, 120_000);
	it('sells over the store counter for cash and UPI, then deposits cash in HDFC with two people', async () => {
		const cash = service(app, CashService);
		const manager = await addStaff(
			app,
			'adm_manager_kr',
			'Store manager',
			['cash.index', 'cash.manage', 'cash.count'],
			[ids.store],
		);
		const view = await cash.settingsView();
		await cash.saveSettings(
			CashSettingsWrite.parse({
				boxes: [
					{
						name: 'Counter',
						locationId: ids.store,
						kind: 'day_sheet',
						floatPaise: rs(5_000),
						countedBy: 'cashier',
						reviewedBy: 'location_manager',
					},
				],
				denominations: view.settings.denominations,
				rules: view.settings.rules,
				expectedUpdatedAt: view.settings.updatedAt,
			}),
			OWNER_ID,
		);
		const box = (await cash.settingsView()).boxes[0];
		ids.box = box?.id ?? '';
		await books.load();
		// The float comes from head cash: 5,000 of the opening 20,000.
		await service(app, LedgerService).postByHand(
			JournalVoucherWrite.parse({
				idempotencyKey: key(),
				kind: 'contra',
				date: '2026-08-14',
				narration: 'Float for the counter',
				lines: [
					{
						ledgerId: books.ledgerId('Counter · Gariahat store'),
						locationId: ids.store,
						debitPaise: rs(5_000),
					},
					{ ledgerId: books.ledgerId('Cash'), locationId: ids.store, creditPaise: rs(5_000) },
				],
			}),
			owner,
		);
		const morning = new Date('2026-08-14T04:30:00Z');
		const opened = await cash.open(
			{ boxId: ids.box, count: count(5_000), carryDifference: false },
			manager,
			morning,
		);
		ids.sheet = opened.sheet.id;
		// Hand-worked, prices include 5% GST: 4 tant at 1,890 = 7,560 (taxable 7,200, GST 360) and one Banarasi at
		// 15,500 (taxable 14,761.90, GST 738.10): 23,060 in all; CGST = SGST = 549.05; paid 8,000 cash and 15,060 by UPI.
		const sale = await service(app, CounterSalesService).sell(
			CounterSaleWrite.parse({
				locationId: ids.store,
				lines: [
					{ productId: CATALOGUE.tant.productId, quantity: 4 },
					{ productId: CATALOGUE.banarasi.productId, quantity: 1 },
				],
				buyer: { name: 'Walk-in buyer' },
				payments: [
					{ method: 'cash', amountINR: 8_000 },
					{ method: 'upi', amountINR: 15_060, reference: 'UPI 6029' },
				],
				cashHandedINR: 8_000,
				expectedTotalINR: 23_060,
				salesmanEmployeeId: ids.rina,
				requestKey: key(),
			}),
			manager,
			new Date('2026-08-14T07:00:00Z'),
		);
		expect(sale.totalINR).toBe(23_060);
		ids.sale = sale.orderId;
		// B5: the manager asks for a 10,000 deposit; nothing posts until the owner approves.
		await cash.move(
			ids.sheet,
			CashMoveWrite.parse({
				kind: 'bank_deposit',
				amountPaise: rs(10_000),
				toId: books.ledgerId('HDFC current account'),
				slip: 'DS 41',
			}),
			manager,
			new Date('2026-08-14T11:00:00Z'),
		);
		const moves = service(app, CashMovesService);
		const [row] = await moves.rows(owner, new Date('2026-08-14T11:05:00Z'));
		expect(row).toMatchObject({ kind: 'cash_deposit', needs: 'approve', askedBy: 'Store manager' });
		expect((await books.trial('2026-08-14'))['HDFC current account']).toBe(rs(64_750));
		const requestId = (row?.id ?? '').replace('cash_deposit:', '');
		expect(await refusal(moves.decide(requestId, true, '', manager, new Date('2026-08-14T11:06:00Z')))).toBe(
			'cash_move_self_approval',
		);
		await moves.decide(requestId, true, '', owner, new Date('2026-08-14T11:10:00Z'));
		// The day closes on 3,000: float 5,000 + cash sales 8,000 - deposit 10,000.
		expect((await cash.count(ids.sheet, count(3_000), manager, new Date('2026-08-14T13:30:00Z'))).result).toBe(
			'closed',
		);
		// Hand-worked, as on 14 August: stock 3,15,000 - cost of the goods sold (4 x 1,000 + 9,000 = 13,000);
		// head cash 20,000 - 5,000; HDFC 64,750 + 10,000; UPI 15,060 waits in clearing until the bank settles it.
		expect(await books.trial('2026-08-14')).toEqual({
			Capital: rs(-500_000),
			'Stock in hand': rs(302_000),
			Cash: rs(15_000),
			'Counter · Gariahat store': rs(3_000),
			'HDFC current account': rs(74_750),
			'SBI savings account': rs(30_000),
			Drawings: rs(25_000),
			'Input CGST': rs(2_625),
			'Input SGST': rs(2_625),
			'Tailoring charges': rs(40_000),
			'UPI and card clearing': rs(15_060),
			Sales: rs(-21_961.9),
			'Output CGST': rs(-549.05),
			'Output SGST': rs(-549.05),
			'Cost of goods sold': rs(13_000),
		});
	}, 120_000);
	it('settles the UPI money into HDFC and matches August’s bank statement line by line', async () => {
		// UPI and card clearing takes no hand entries: the bank's UPI line clears it, matched by its reference.
		const reconcile = service(app, ReconcileService);
		// Hand-worked: the statement opens on the books' 64,750 of 31 July and closes on 89,692 after the deposit,
		// the UPI settlement and 118 of SMS charges (100 + 18% GST).
		await service(app, BankStatementsService).save(
			ids.hdfc,
			{
				fileName: 'hdfc-aug-2026.csv',
				openingPaise: rs(64_750),
				closingPaise: rs(89_692),
				lines: [
					{
						date: '2026-08-14',
						description: 'CASH DEPOSIT DS 41',
						reference: 'DS 41',
						outPaise: 0,
						inPaise: rs(10_000),
						balancePaise: null,
					},
					{
						date: '2026-08-16',
						description: 'UPI SETTLEMENT UPI 6029',
						reference: 'UPI 6029',
						outPaise: 0,
						inPaise: rs(15_060),
						balancePaise: null,
					},
					{
						date: '2026-08-31',
						description: 'SMS ALERT CHARGES',
						reference: '',
						outPaise: rs(118),
						inPaise: 0,
						balancePaise: null,
					},
				],
			},
			owner,
		);
		const august = { from: '2026-08-01', to: '2026-08-31' };
		const before = await reconcile.view(ids.hdfc, { ...august, tab: 'suggested' });
		expect(before.items.map((line) => [line.description, line.match?.why, line.match?.entry])).toEqual([
			['CASH DEPOSIT DS 41', 'amount_party', null],
			['UPI SETTLEMENT UPI 6029', 'upi_ref', 'upi_settlement'],
			['SMS ALERT CHARGES', 'rule:SMS ALERT', 'bank_charge'],
		]);
		// A suggested entry the app drafts (the UPI settlement, the charges) posts only through Confirm (refunds brief D1).
		for (const line of before.items)
			await (line.draft
				? reconcile.confirm(ids.hdfc, line.id, { ...august, lines: null, narration: null }, owner)
				: reconcile.accept(ids.hdfc, line.id, august, owner));
		const after = await reconcile.view(ids.hdfc, { ...august, tab: 'accepted' });
		expect(after.counts).toEqual({ suggested: 0, unmatched: 0, accepted: 3 });
		// The statement and the books agree on 31 August: nothing waits on either side.
		const brs = await reconcile.brs(ids.hdfc, '2026-08-31');
		expect([brs.bookPaise, brs.computedPaise, brs.statementPaise]).toEqual([rs(89_692), rs(89_692), rs(89_692)]);
		// Hand-worked: HDFC 74,750 + 15,060 - 118; UPI and card clearing emptied; charges 100 + CGST 9 + SGST 9.
		expect(await books.trial('2026-08-31')).toEqual({
			Capital: rs(-500_000),
			'Stock in hand': rs(302_000),
			Cash: rs(15_000),
			'Counter · Gariahat store': rs(3_000),
			'HDFC current account': rs(89_692),
			'SBI savings account': rs(30_000),
			Drawings: rs(25_000),
			'Input CGST': rs(2_634),
			'Input SGST': rs(2_634),
			'Tailoring charges': rs(40_000),
			Sales: rs(-21_961.9),
			'Output CGST': rs(-549.05),
			'Output SGST': rs(-549.05),
			'Cost of goods sold': rs(13_000),
			'Bank charges': rs(100),
		});
	}, 120_000);
	it('buys kurtas on credit and takes a tant saree back in exchange for a kurta at the counter', async () => {
		const entries = service(app, PurchaseEntriesService);
		// Hand-worked: 5 kurtas at 2,000 a piece, a garment under 2,500 so 5%: 10,000 + CGST 250 + SGST 250 = 10,500,
		// left unpaid. We sell them at 3,200 (18%), which raises no "rate differs" (B12 judges the bill's own price).
		let entry = await entries.create(
			PurchaseEntryWrite.parse({
				supplierId: ids.weavers,
				billNumber: 'SPW/26-27/0077',
				billDate: '2026-08-18',
				goodsReceivedOn: '2026-08-18',
				// §1 (7 Dec 2026): received where the stock was counted before, the default stock location.
				locationId: await service(app, PurchaseLocations).defaultId(),
				printedTotalINR: 10_500,
				lines: [{ variantId: CATALOGUE.kurta.variantId, quantity: 5, unitPriceINR: 2_000, gstRatePct: 5 }],
			}),
			owner,
		);
		expect(entry.warnings.map((warning) => warning.code)).not.toContain('rate_mismatch');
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
		await entries.post(
			entry.id,
			{ acceptWarningCodes: preview.warnings.map(warningKey), requestKey: `post-${key()}` },
			owner,
		);
		const cash = service(app, CashService);
		const manager = principal('adm_manager_kr', ['cash.index', 'cash.manage', 'cash.count']);
		const opened = await cash.open(
			{ boxId: ids.box, count: count(3_000), carryDifference: false },
			manager,
			new Date('2026-08-20T04:30:00Z'),
		);
		ids.sheet = opened.sheet.id;
		const exchange = service(app, CounterExchangeService);
		const bill = await exchange.bill(ids.sale, manager, new Date('2026-08-20T06:00:00Z'));
		const tant = bill.lines.find((line) => line.sku === CATALOGUE.tant.sku);
		// Hand-worked: back, one tant at 1,890 (taxable 1,800 + GST 90); out, one kurta at 3,200 with 18% in (taxable
		// 2,711.86 + GST 488.14); the buyer pays the 1,310 difference in cash.
		const done = await exchange.exchange(
			ids.sale,
			CounterExchangeWrite.parse({
				back: [{ lineId: tant?.lineId, quantity: 1, goes: 'stock' }],
				out: [{ productId: CATALOGUE.kurta.productId, quantity: 1 }],
				settle: 'cash',
				expectedBackINR: 1_890,
				expectedOutINR: 3_200,
				requestKey: key(),
			}),
			manager,
			new Date('2026-08-20T06:05:00Z'),
		);
		expect([done.backINR, done.outINR, done.differenceINR]).toEqual([1_890, 3_200, 1_310]);
		expect((await cash.count(ids.sheet, count(4_310), manager, new Date('2026-08-20T13:30:00Z'))).result).toBe(
			'closed',
		);
		// Hand-worked, as on 31 August: stock 3,02,000 + 10,000 bought + 1,000 back - 2,000 sold = 3,11,000; cost of
		// goods 13,000 - 1,000 + 2,000; sales 21,961.90 + 2,711.86; output CGST and SGST 549.05 - 45 + 244.07 each.
		expect(await books.trial('2026-08-31')).toEqual({
			Capital: rs(-500_000),
			'Stock in hand': rs(311_000),
			Cash: rs(15_000),
			'Counter · Gariahat store': rs(4_310),
			'HDFC current account': rs(89_692),
			'SBI savings account': rs(30_000),
			Drawings: rs(25_000),
			'Input CGST': rs(2_884),
			'Input SGST': rs(2_884),
			'Tailoring charges': rs(40_000),
			Suppliers: rs(-10_500),
			Sales: rs(-24_673.76),
			'Sales returns': rs(1_800),
			'Output CGST': rs(-748.12),
			'Output SGST': rs(-748.12),
			'Cost of goods sold': rs(14_000),
			'Bank charges': rs(100),
		});
	}, 120_000);
	it('runs September’s payroll with PF, ESI, professional tax and TDS, and pays it from HDFC', async () => {
		const payroll = service(app, PayrollService);
		const attendance = service(app, AttendanceDaysService);
		for (let day = 1; day <= 30; day += 1) {
			const date = `2026-09-${String(day).padStart(2, '0')}`;
			await attendance.markEveryone(owner, ids.store, date, { status: 'present', reason: 'Full attendance' });
		}
		await attendance.lock(owner, '2026-09', new Date('2026-10-01T05:00:00Z'));
		const run = await payroll.prepare('2026-09', new Date('2026-10-01T06:00:00Z'));
		const row = (id: string) => run.rows.find((r) => r.employeeId === id);
		// Hand-worked, Amit (gross 1,20,000, no ESI): the PF wage ceiling rose on 17 September, so his month is within 15,000
		// for 16 days and within 25,000 for 14: (15,000 x 16 + 25,000 x 14) / 30 = 19,666.67, 12% = 2,360 each side (EPS
		// 8.33% = 1,638). West Bengal PT above 40,000 = 200. TDS, new regime: 6,00,000 before + 7 x 1,20,000 = 14,40,000 - 75,000
		// standard deduction = 13,65,000; tax 20,000 + 40,000 + 15% of 1,65,000 (24,750) = 84,750 + 4% cess = 88,140;
		// less 36,725 deducted before = 51,415 over the 7 months left = 7,345 a month. Net 1,10,095.
		expect(row(ids.amit)).toMatchObject({
			grossPaise: rs(120_000),
			pfBasePaise: 1_966_667,
			pfEmployeePaise: rs(2_360),
			pfEmployerPaise: rs(2_360),
			epsPaise: rs(1_638),
			esiEmployeePaise: 0,
			ptPaise: rs(200),
			tdsPaise: rs(7_345),
			netPaise: rs(110_095),
		});
		// Rina (gross 18,000): PF 12% of 12,000 = 1,440 each side (EPS 1,000); ESI 0.75% = 135 and 3.25% = 585 (gross
		// up to 21,000); PT 15,001-25,000 = 130; no tax. Net 16,295.
		expect(row(ids.rina)).toMatchObject({
			grossPaise: rs(18_000),
			pfEmployeePaise: rs(1_440),
			pfEmployerPaise: rs(1_440),
			epsPaise: rs(1_000),
			esiEmployeePaise: rs(135),
			esiEmployerPaise: rs(585),
			ptPaise: rs(130),
			tdsPaise: 0,
			netPaise: rs(16_295),
		});
		// EPF admin charges 0.5% and EDLI 0.5% of PF wages (12,000 + 19,666.67 = 31,666.67): 158 each, admin at least 500.
		expect([run.pfAdminPaise, run.edliPaise]).toEqual([rs(500), rs(158)]);
		await service(app, LedgerService).postByHand(
			JournalVoucherWrite.parse({
				idempotencyKey: key(),
				kind: 'receipt',
				date: '2026-09-30',
				narration: 'Capital brought in by the proprietor for salaries',
				lines: [
					{
						ledgerId: books.ledgerId('HDFC current account'),
						locationId: ids.store,
						debitPaise: rs(100_000),
					},
					{ ledgerId: books.ledgerId('Capital'), locationId: ids.store, creditPaise: rs(100_000) },
				],
			}),
			owner,
		);
		let step = await payroll.step(
			'2026-09',
			{ to: 'approved', bankLedgerId: null, paidOn: null, version: run.version },
			owner,
		);
		step = await payroll.step(
			'2026-09',
			{ to: 'posted', bankLedgerId: null, paidOn: null, version: step.version },
			owner,
		);
		await payroll.step(
			'2026-09',
			{
				to: 'paid',
				bankLedgerId: books.ledgerId('HDFC current account'),
				paidOn: '2026-10-01',
				version: step.version,
			},
			owner,
		);
		// Hand-worked posting: salaries 1,38,000; employer PF 3,800 + admin 500 + EDLI 158 = 4,458; employer ESI 585;
		// PF payable 3,800 + 4,458 = 8,258; ESI 135 + 585 = 720; PT 330; TDS 7,345; net 1,26,390 paid from HDFC
		// (89,692 + 1,00,000 capital - 1,26,390 = 63,302).
		expect(await books.trial('2026-10-01')).toEqual({
			Capital: rs(-600_000),
			'Stock in hand': rs(311_000),
			Cash: rs(15_000),
			'Counter · Gariahat store': rs(4_310),
			'HDFC current account': rs(63_302),
			'SBI savings account': rs(30_000),
			Drawings: rs(25_000),
			'Input CGST': rs(2_884),
			'Input SGST': rs(2_884),
			'Tailoring charges': rs(40_000),
			Suppliers: rs(-10_500),
			Sales: rs(-24_673.76),
			'Sales returns': rs(1_800),
			'Output CGST': rs(-748.12),
			'Output SGST': rs(-748.12),
			'Cost of goods sold': rs(14_000),
			'Bank charges': rs(100),
			'Salaries and wages': rs(138_000),
			'Employer PF contribution': rs(4_458),
			'Employer ESI contribution': rs(585),
			'PF payable': rs(-8_258),
			'ESI payable': rs(-720),
			'Professional tax payable': rs(-330),
			'TDS payable': rs(-7_345),
		});
	}, 120_000);
	it('pays September’s PF, ESI, professional tax and salary TDS in October and marks the returns filed', async () => {
		const hdfc = books.ledgerId('HDFC current account');
		const dues = [
			['PF payable', 8_258, 'EPF challan TRRN 1001'],
			['ESI payable', 720, 'ESIC challan 2002'],
			['Professional tax payable', 330, 'WB PT GRN 3003'],
		] as const;
		for (const [name, rupees, narration] of dues)
			await service(app, LedgerService).postByHand(
				JournalVoucherWrite.parse({
					idempotencyKey: key(),
					kind: 'payment',
					date: '2026-10-15',
					narration,
					lines: [
						{ ledgerId: books.ledgerId(name), locationId: ids.store, debitPaise: rs(rupees) },
						{ ledgerId: hdfc, locationId: ids.store, creditPaise: rs(rupees) },
					],
				}),
				owner,
			);
		// REQUEST-37: salary TDS sits on TDS payable as section 392 of September, paid by challan like any section.
		const tds = service(app, TdsService);
		const salaryRow = async () => (await tds.payable()).find((r) => r.month === '2026-09' && r.code === '392');
		expect(await salaryRow()).toMatchObject({ deductedINR: 7_345, paidINR: 0, dueOn: '2026-10-07' });
		await tds.challan(
			TdsChallanWrite.parse({
				month: '2026-09',
				code: '392',
				amountINR: 7_345,
				paidOn: '2026-10-07',
				cin: '0510308 07102026 00281',
				paidFromLedgerId: hdfc,
			}),
			owner,
		);
		expect(await salaryRow()).toMatchObject({ deductedINR: 7_345, paidINR: 7_345 });
		const trial = await books.trial('2026-10-31');
		// Hand-worked: HDFC 63,302 - 16,653 = 46,649; every payroll due back to nil.
		expect([
			trial['HDFC current account'],
			trial['PF payable'],
			trial['ESI payable'],
			trial['TDS payable'],
		]).toEqual([rs(46_649), undefined, undefined, undefined]);
		expect(trial['Professional tax payable']).toBeUndefined();
		const returns = service(app, PayrollReturnsService);
		const at = new Date('2026-10-15T09:00:00Z');
		const due = (await returns.returns(at)).filter((r) => r.period === '2026-09');
		// The returns carry the month's figures worked out above.
		expect(due.map((r) => [r.kind, r.stateCode, r.amountPaise, r.status])).toEqual(
			expect.arrayContaining([
				['pf', null, rs(8_258), 'ready'],
				['esi', null, rs(720), 'ready'],
				['pt', '19', rs(330), 'ready'],
			]),
		);
		for (const kind of ['pf', 'esi', 'pt'] as const)
			await returns.markFiled(
				kind,
				'2026-09',
				{ filedOn: '2026-10-15', reference: `${kind}-0915`, stateCode: kind === 'pt' ? '19' : null },
				owner,
				at,
			);
		const filed = (await returns.returns(at)).filter((r) => r.period === '2026-09' && r.kind !== 'tds');
		expect(filed.every((r) => r.status === 'filed')).toBe(true);
	}, 120_000);
	it('shows input and output GST month by month (B11) and sets August’s output off against the credit', async () => {
		const byMonth = service(app, GstByMonthService);
		const rows = await byMonth.months({ gstRegistrationId: 'gst_kr', from: '2026-04', to: '2026-10' });
		// Hand-worked, per head (CGST = SGST): input 1,625 in April (the saree bill), 1,000 in June (tailoring), 259 in
		// August (kurtas 250 + bank charges 9); output only in August: 549.05 - 45 (credit note) + 244.07 = 748.12.
		expect(rows.map((r) => [r.month, r.input.cgst, r.input.sgst, r.output.cgst, r.output.sgst])).toEqual([
			['2026-04', rs(1_625), rs(1_625), 0, 0],
			['2026-05', 0, 0, 0, 0],
			['2026-06', rs(1_000), rs(1_000), 0, 0],
			['2026-07', 0, 0, 0, 0],
			['2026-08', rs(259), rs(259), rs(748.12), rs(748.12)],
			['2026-09', 0, 0, 0, 0],
			['2026-10', 0, 0, 0, 0],
		]);
		const returns = service(app, GstReturnsService);
		// GSTR-1 first: August's two invoices and the credit note, filed with its ARN.
		const gstr1 = await returns.prepare(
			{
				gstRegistrationId: 'gst_kr',
				returnType: 'GSTR-1',
				month: '2026-08',
				adjustments: [],
				pmt06Method: 'self_assessment',
			},
			owner,
			new Date('2026-09-10T05:00:00Z'),
		);
		// B2C (table 7): 21,961.90 + 2,711.86 - 1,800 returned = 22,873.76 taxable, tax 748.12 x 2 = 1,496.24.
		expect(gstr1.summary.find((row) => row.table === '7')).toMatchObject({ taxable: 22_873.76, tax: 1_496.24 });
		expect(gstr1.problems).toEqual([]);
		// Audit 2 C-18: returns are marked filed in period order, so April to July's nil GSTR-1 come first.
		for (const month of ['2026-04', '2026-05', '2026-06', '2026-07'])
			await fileReturn('GSTR-1', month, `AA19${month.slice(5)}26000000N`);
		await fileReturn('GSTR-1', '2026-08', 'AA190826000001A');
		// August's GSTR-2B shows the kurta bill (the supplier filed it); its credit is accepted after matching our bill.
		const twoB = service(app, Gstr2bService);
		await twoB.import(
			{
				gstRegistrationId: 'gst_kr',
				file: {
					data: {
						gstin: GSTIN,
						rtnprd: '082026',
						docdata: {
							b2b: [
								{
									ctin: gstin('19', 'AAAFS1234B'),
									trdnm: 'Shantipur Weavers',
									supprd: '082026',
									supfildt: '11-09-2026',
									inv: [
										{
											inum: 'SPW/26-27/0077',
											dt: '18-08-2026',
											val: 10_500,
											txval: 10_000,
											igst: 0,
											cgst: 250,
											sgst: 250,
											cess: 0,
											rev: 'N',
											itcavl: 'Y',
										},
									],
								},
							],
						},
					},
				},
			},
			owner,
		);
		const view = await twoB.view({ gstRegistrationId: 'gst_kr', month: '2026-08', chip: 'all' });
		// The kurta bill matches and is accepted; the April and June bills are not in this 2B, so their credit is held.
		expect(view.rows.map((row) => [row.number, row.result, row.action])).toEqual([
			['SPW/26-27/0077', 'matched', 'accept'],
			['SPW/26-27/0041', 'only_books', 'held'],
			['STW/118', 'only_books', 'held'],
		]);
		// Audit 2 C-18: a GSTR-3B is approved only once every earlier month's is approved or filed, as a user must:
		// April to July's GSTR-3B claimed nothing (their bills' credit never came in a 2B) and were filed nil on the
		// portal, each in order.
		// The first return from the app: no GSTR-3B was filed before, so its credit ledger starts empty.
		const none = { igst: 0, cgst: 0, sgst: 0 };
		await service(app, GstOpeningService).record(
			GstOpeningWrite.parse({
				gstRegistrationId: 'gst_kr',
				month: '2026-04',
				basis: 'none',
				lastPeriod: null,
				credit: none,
				toReclaim: none,
				expectedUpdatedAt: null,
			}),
			owner,
		);
		for (const month of ['2026-04', '2026-05', '2026-06', '2026-07'])
			await fileReturn('GSTR-3B', month, `AA19${month.slice(5)}26000000B`);
		let draft = await returns.prepare(
			{
				gstRegistrationId: 'gst_kr',
				returnType: 'GSTR-3B',
				month: '2026-08',
				adjustments: [],
				pmt06Method: 'self_assessment',
			},
			owner,
			new Date('2026-09-15T05:00:00Z'),
		);
		// Hand-worked set-off: output 748.12 a head; credit only what 2B allows (250 a head); 498.12 a head in cash.
		expect(draft.setOff).toMatchObject({
			liability: { igst: 0, cgst: rs(748.12), sgst: rs(748.12) },
			credit: { igst: 0, cgst: rs(250), sgst: rs(250) },
			cash: { igst: 0, cgst: rs(498.12), sgst: rs(498.12) },
		});
		draft = await returns.step(
			draft.id,
			{ to: 'checked', version: draft.version },
			owner,
			new Date('2026-09-15T06:00:00Z'),
		);
		draft = await returns.step(
			draft.id,
			{ to: 'approved', version: draft.version },
			owner,
			new Date('2026-09-15T07:00:00Z'),
		);
		await service(app, GstSetOffService).post(
			draft.id,
			{ bankAccountId: ids.hdfc, paidOn: '2026-09-18', challan: 'CPIN0820', version: draft.version },
			owner,
		);
		const trial = await books.trial('2026-10-31');
		// Output tax set off; the credit held for April, June and the bank charges stays (1,625 + 1,000 + 9 a head);
		// HDFC 46,649 - 996.24 paid by challan.
		expect([
			trial['Output CGST'],
			trial['Output SGST'],
			trial['Input CGST'],
			trial['Input SGST'],
			trial['HDFC current account'],
		]).toEqual([undefined, undefined, rs(2_634), rs(2_634), rs(45_652.76)]);
	}, 120_000);
	it('runs the payroll from October to March and pays the dues each month, with capital brought in for it', async () => {
		const hdfc = books.ledgerId('HDFC current account');
		const ledger = service(app, LedgerService);
		const payment = (
			date: string,
			name: string,
			rupees: number,
			narration: string,
			kind: 'payment' | 'receipt' = 'payment',
		) =>
			ledger.postByHand(
				JournalVoucherWrite.parse({
					idempotencyKey: key(),
					kind,
					date,
					narration,
					lines:
						kind === 'payment'
							? [
									{ ledgerId: books.ledgerId(name), locationId: ids.store, debitPaise: rs(rupees) },
									{ ledgerId: hdfc, locationId: ids.store, creditPaise: rs(rupees) },
								]
							: [
									{ ledgerId: hdfc, locationId: ids.store, debitPaise: rs(rupees) },
									{ ledgerId: books.ledgerId(name), locationId: ids.store, creditPaise: rs(rupees) },
								],
				}),
				owner,
			);
		await payment('2026-10-01', 'Capital', 800_000, 'Capital brought in by the proprietor', 'receipt');
		const payroll = service(app, PayrollService);
		const attendance = service(app, AttendanceDaysService);
		const months = ['2026-10', '2026-11', '2026-12', '2027-01', '2027-02', '2027-03'];
		for (const month of months) {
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
			// Hand-worked: the same each month; Amit's PF is 12% of the whole 25,000 ceiling, 3,000, so his net is 1,09,455,
			// and his TDS stays 7,345 as the year's tax (88,140) is spread evenly. In December West Bengal's Labour Welfare Fund takes 3 from each person (and 15 from the business).
			const lwf = month === '2026-12' ? 3 : 0;
			expect(run.rows.map((r) => [r.name, r.tdsPaise, r.lwfEmployeePaise, r.netPaise]).sort()).toEqual([
				['Amit Sen', rs(7_345), rs(lwf), rs(109_455 - lwf)],
				['Rina Das', 0, rs(lwf), rs(16_295 - lwf)],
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
			// March's net pay and dues fall in April, in the next year: at 31 March they are owed.
			if (month === '2027-03') continue;
			await payroll.step(
				month,
				{ to: 'paid', bankLedgerId: hdfc, paidOn: `${next(month)}-01`, version: step.version },
				owner,
			);
			clock(YEAR_END);
			// PF: Amit 3,000 + Rina 1,440 from each side, admin 500, EDLI 0.5% of 37,000 = 185: 9,565.
			await payment(`${next(month)}-15`, 'PF payable', 9_565, 'EPF challan');
			await payment(`${next(month)}-15`, 'ESI payable', 720, 'ESIC challan');
			await payment(`${next(month)}-15`, 'Professional tax payable', 330, 'WB PT challan');
			// Audit 2 DT-04: a challan is recorded on or after the day it was paid, never ahead of it.
			clock(`${next(month)}-07T06:00:00Z`);
			await service(app, TdsService).challan(
				TdsChallanWrite.parse({
					month,
					code: '392',
					amountINR: 7_345,
					paidOn: `${next(month)}-07`,
					cin: `0510308 ${month.replace('-', '')}07 00281`,
					paidFromLedgerId: hdfc,
				}),
				owner,
			);
			clock(YEAR_END);
			if (lwf) {
				// The welfare fund's ledgers are made when December posts.
				await books.load();
				await payment(
					`${next(month)}-15`,
					'Labour welfare fund payable',
					36,
					'WB Labour Welfare Fund, December',
				);
			}
		}
		clock(YEAR_END);
		// Hand-worked, 31 March 2027: seven months of salaries (Sep-Mar) 9,66,000, employer PF 4,458 + 6 x 5,125 = 35,208,
		// ESI 7 x 585 = 4,095, welfare fund 2 x 15 = 30; HDFC 45,652.76 + 8,00,000 - net pay Oct-Feb (5 x 1,25,750 - 6)
		// - their dues paid Nov-Mar (5 x 17,960) - 36 welfare fund = 1,27,072.76; March's net pay and dues owed.
		expect(await books.trial('2027-03-31')).toEqual({
			Capital: rs(-1_400_000),
			'Stock in hand': rs(311_000),
			Cash: rs(15_000),
			'Counter · Gariahat store': rs(4_310),
			'HDFC current account': rs(127_072.76),
			'SBI savings account': rs(30_000),
			Drawings: rs(25_000),
			'Input CGST': rs(2_634),
			'Input SGST': rs(2_634),
			'Tailoring charges': rs(40_000),
			Suppliers: rs(-10_500),
			Sales: rs(-24_673.76),
			'Sales returns': rs(1_800),
			'Cost of goods sold': rs(14_000),
			'Bank charges': rs(100),
			'Salaries and wages': rs(966_000),
			'Employer PF contribution': rs(35_208),
			'Employer ESI contribution': rs(4_095),
			'Employer labour welfare fund': rs(30),
			'PF payable': rs(-9_565),
			'ESI payable': rs(-720),
			'Professional tax payable': rs(-330),
			'TDS payable': rs(-7_345),
			'Salary payable': rs(-125_750),
		});
	}, 300_000);
	it('files every GST return, matches both banks to 31 March, counts the stock and closes the year', async () => {
		const months = ['04', '05', '06', '07', '08', '09', '10', '11', '12', '01', '02', '03'].map((m) =>
			Number(m) >= 4 ? `2026-${m}` : `2027-${m}`,
		);
		let serial = 1;
		const arn = (month: string) =>
			`AA19${month.slice(5)}${month.slice(2, 4)}${String((serial += 1)).padStart(7, '0')}A`;
		// April to August's GSTR-1 and April to July's GSTR-3B were marked filed above, in order (C-18), and August's
		// GSTR-3B was approved and set off.
		await markFiled('GSTR-3B', '2026-08', arn('2026-08'), new Date('2026-09-21T05:00:00Z'));
		const file = async (month: string) => {
			await fileReturn('GSTR-1', month, arn(month));
			await fileReturn('GSTR-3B', month, arn(month));
		};
		for (const month of months.filter((m) => m > '2026-08' && m < '2027-03')) await file(month);
		const reconcile = service(app, ReconcileService);
		const statements = service(app, BankStatementsService);
		const out = (date: string, description: string, rupees: number) => ({
			date,
			description,
			reference: '',
			outPaise: rs(rupees),
			inPaise: 0,
			balancePaise: null,
		});
		const into = (date: string, description: string, rupees: number) => ({
			date,
			description,
			reference: '',
			outPaise: 0,
			inPaise: rs(rupees),
			balancePaise: null,
		});
		/** Accept every suggestion (confirm a draft), then link each line left to the entry of its amount nearest its day. */
		const matchAll = async (bankId: string, from: string, to: string) => {
			const period = { from, to };
			for (const line of (await reconcile.view(bankId, { ...period, tab: 'suggested' })).items)
				await (line.draft
					? reconcile.confirm(bankId, line.id, { ...period, lines: null, narration: null }, owner)
					: reconcile.accept(bankId, line.id, period, owner));
			for (const line of (await reconcile.view(bankId, { ...period, tab: 'unmatched' })).items) {
				const day = Date.parse(line.date);
				const [entry] = (await reconcile.findEntries(bankId, '', new Date(`${line.date}T12:00:00Z`)))
					.filter((e) => e.inPaise === line.inPaise && e.outPaise === line.outPaise)
					.sort((a, b) => Math.abs(Date.parse(a.date) - day) - Math.abs(Date.parse(b.date) - day));
				expect(entry, line.description).toBeTruthy();
				await reconcile.link(bankId, line.id, { voucherIds: [entry?.voucherId ?? ''], topUp: null }, owner);
			}
			return (await reconcile.view(bankId, { ...period, tab: 'accepted' })).counts;
		};
		// SBI: the April transfer in and the year's interest (built-in rule "INT CR").
		await statements.save(
			ids.sbi,
			{
				fileName: 'sbi-2026-27.csv',
				openingPaise: 0,
				closingPaise: rs(30_300),
				lines: [
					into('2026-04-10', 'TRANSFER FROM HDFC', 30_000),
					into('2027-03-31', 'INT CR SAVINGS INTEREST', 300),
				],
			},
			owner,
		);
		expect(await matchAll(ids.sbi, '2026-04-01', '2027-03-31')).toEqual({
			suggested: 0,
			unmatched: 0,
			accepted: 2,
		});
		// HDFC, September to March, as the bank printed it.
		const lines = [
			out('2026-09-18', 'GST CHALLAN CPIN0820', 996.24),
			into('2026-09-30', 'NEFT FROM PROPRIETOR', 100_000),
			into('2026-10-01', 'NEFT FROM PROPRIETOR', 800_000),
		];
		const paydays = ['2026-10', '2026-11', '2026-12', '2027-01', '2027-02', '2027-03'];
		paydays.forEach((month, i) => {
			// September's pay and PF go out in October; December's pay is 6 less for the welfare fund.
			const pay = { '2026-10': 126_390, '2027-01': 125_744 }[month] ?? 125_750;
			lines.push(out(`${month}-01`, `SALARY BATCH ${i + 1}`, pay));
			lines.push(out(`${month}-15`, 'EPF CHALLAN', i ? 9_565 : 8_258), out(`${month}-15`, 'ESIC CHALLAN', 720));
			lines.push(out(`${month}-15`, 'WB PT CHALLAN', 330), out(`${month}-15`, 'TDS CHALLAN 281', 7_345));
			if (month === '2027-01') lines.push(out(`${month}-15`, 'WB LWF CHALLAN', 36));
		});
		lines.push(out('2027-03-31', 'SMS ALERT CHG', 59));
		await statements.save(
			ids.hdfc,
			{ fileName: 'hdfc-sep-mar.csv', openingPaise: rs(89_692), closingPaise: rs(127_013.76), lines },
			owner,
		);
		expect(await matchAll(ids.hdfc, '2026-09-01', '2027-03-31')).toEqual({
			suggested: 0,
			unmatched: 0,
			accepted: lines.length,
		});
		// March is filed once its bank statement is in: the bank's charge of 31 March carries GST.
		await file('2027-03');
		// The year-end count at the store agrees with the stock: 100 + 20 - 4 + 1 tant, 10 + 5 - 1 Banarasi, 30 + 5 - 1 kurtas.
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
			{
				lines: [
					{ variantId: CATALOGUE.tant.variantId, counted: 117, note: null },
					{ variantId: CATALOGUE.banarasi.variantId, counted: 14, note: null },
					{ variantId: CATALOGUE.kurta.variantId, counted: 34, note: null },
				],
			},
			owner,
		);
		await counts.finish(count.id, OWNER_ID);
		count = await counts.post(count.id, owner);
		expect(count.status).toBe('posted');
		clock(YEAR_END);
		const years = service(app, YearCloseService);
		const after = new Date('2027-04-20T06:00:00Z');
		// C-19: April to August's salaries were paid before the business came to the app (entered on each person), so
		// the owner marks those months paid outside it, with the reason, as the year close asks.
		await years.payrollOutside(
			'2026-27',
			{
				months: ['2026-04', '2026-05', '2026-06', '2026-07', '2026-08'],
				reason: 'Paid before the books came to the app; entered on each person',
			},
			owner,
			after,
		);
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
		// Hand-worked P&L: sales 24,673.76 - returns 1,800 + interest 300 = 23,173.76 in; out: cost of goods 14,000,
		// tailoring 40,000, bank charges 150, salaries 9,66,000, PF 35,208, ESI 4,095, welfare fund 30 = 10,59,483.
		// Loss 10,36,309.24; capital 14,00,000 - 10,36,309.24 - drawings 25,000 = 3,38,690.76.
		expect(view.profitPlan).toMatchObject({
			option: 'to_capital',
			profitPaise: rs(-1_036_309.24),
			drawingsPaise: rs(25_000),
			capitalAfterPaise: rs(338_690.76),
		});
		await years.postClosing('2026-27', owner, after);
		await years.close('2026-27', owner, after);
		const reports = service(app, StatementsService);
		const pl = await reports.statement('profitLoss', { asAt: '2027-03-31' }, owner, '2027-04-20');
		const bs = await reports.statement('balanceSheet', { asAt: '2027-03-31' }, owner, '2027-04-20');
		const figures = (rows: typeof pl.rows) => Object.fromEntries(rows.map((row) => [row.key, row.thisYearPaise]));
		// Hand-worked profit and loss, as above.
		expect(figures(pl.rows)).toEqual({
			income: rs(23_173.76),
			revenue: rs(22_873.76),
			other_income: rs(300),
			expenses: rs(1_059_483),
			direct: rs(54_000),
			other_expenses: rs(1_005_483),
			// The layout's prior-period line (government corrections, E9): nothing belongs to an earlier year here.
			prior_period: 0,
			profit: rs(-1_036_309.24),
		});
		// Hand-worked balance sheet, 31 March 2027: capital 3,38,690.76 (the loss shown beneath it, already inside);
		// suppliers 10,500; dues PF 9,565 + ESI 720 + PT 330 + TDS 7,345 less GST credit 5,277 = 12,683; March's net pay
		// 1,25,750 owed. Stock 3,11,000; cash and bank 15,000 + 4,310 + 1,27,013.76 + 30,300 = 1,76,623.76.
		expect(figures(bs.rows)).toEqual({
			funds_and_liabilities: rs(487_623.76),
			owners_funds: rs(338_690.76),
			year_profit: rs(-1_036_309.24),
			borrowings: 0,
			trade_payables: rs(10_500),
			other_current_liabilities: rs(12_683),
			provisions: rs(125_750),
			assets: rs(487_623.76),
			fixed_assets: 0,
			investments: 0,
			inventories: rs(311_000),
			trade_receivables: 0,
			cash_and_bank: rs(176_623.76),
			loans_and_advances: 0,
			other_current_assets: 0,
		});
		expect([pl.problems, bs.problems]).toEqual([[], []]);
		// Revision 6, C3: owner's funds as a capital account, in place of the loss row beneath it (hand-worked as above):
		// capital 4,00,000 on 1 April, 10,00,000 brought in, the loss 10,36,309.24 and drawings 25,000 out: 3,38,690.76.
		expect(bs.capitalAccount).toEqual({
			style: 'rows',
			underKey: 'owners_funds',
			replaces: ['year_profit'],
			openingOn: '2026-04-01',
			columns: [
				{
					name: '',
					openingPaise: rs(400_000),
					broughtInPaise: rs(1_000_000),
					profitPaise: rs(-1_036_309.24),
					drawingsPaise: rs(25_000),
					otherPaise: 0,
					closingPaise: rs(338_690.76),
				},
			],
		});
	}, 300_000);
});
