import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	AuditLogModel,
	CashSheetModel,
	getMongoose,
	StockAdjustmentModel,
	IssuedNumberModel,
	LocationStockModel,
	MongoCashRepository,
	MongoCommissionRepository,
	MongoProductBundleRepository,
	MongoTransactionManager,
	OrderModel,
	PaperLeafModel,
	PaymentModel,
	ProductModel,
	ProductVariantModel,
	TaxInvoiceModel,
} from '@saha-textile/adapters-db-mongo';
import {
	CASH_SHEET_REASON_HEADER,
	CashSettingsWrite,
	CommissionRuleSet,
	CommissionRuleSetBody,
	CommissionRuleSetVersion,
	CommissionSettings,
	CounterQuoteWrite,
	CounterSaleWrite,
	EmployeeWrite,
	GstReturnFilingWrite,
	GstReturnPrepare,
	KeyedLateQuery,
	type Order,
	PaperBookWrite,
	PaperLeavesQuery,
	PeriodLockWrite,
	ProductBundle,
	StockAdjustmentWrite,
	type TaxInvoice,
} from '@saha-textile/contracts';
import { EVERY_PLACE } from '@saha-textile/core-domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { OrderStock } from '../src/admin-orders/order-stock';
import { CashService } from '../src/cash/cash.service';
import { ProductsController } from '../src/catalog/products.controller';
import { CommissionPayrollService } from '../src/commission/commission-payroll.service';
import { runWithRequest } from '../src/common/request-context';
import { CompanyService } from '../src/company/company.service';
import { CounterDeskService } from '../src/counter/counter-desk.service';
import { CounterSalesService } from '../src/counter/counter-sales.service';
import { GstReturnsService } from '../src/gst/gst-returns.service';
import { KeyedLateService } from '../src/ledger/keyed-late';
import { LedgerService } from '../src/ledger/ledger.service';
import { PaperBooksService } from '../src/orders-setup/paper-books.service';
import { PayrollService } from '../src/payroll/payroll.service';
import { OpeningStockService } from '../src/purchasing/opening-stock.service';
import { StockCountsService } from '../src/purchasing/stock-counts.service';
import { StockService } from '../src/purchasing/stock.service';
import {
	addStaff,
	bootOn,
	type Books,
	canRun,
	count,
	key,
	owner,
	OWNER_ID,
	refusal,
	service,
	shutDown,
} from './accuracy/boot';
import { addCatalogue, CATALOGUE } from './accuracy/catalogue';
import { oneStore } from './accuracy/one-store';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('counter_problem_', 'pbk_problem_', 'cash_problem_');

/**
 * A sale written on a paper leaf while the system was down, entered later, on the whole API and a real database. Worked
 * by hand first (date rules, version 2, pictures 3 and 4). One tant saree sold on 28 November 2026 for ₹5,250 in cash
 * (₹5,000 + CGST ₹125 + SGST ₹125), which cost ₹3,000. November's GSTR-1 was filed on 11 December; the leaf HB/0041 is
 * entered on 14 December, so the books take the sale on 1 December and the money on its own day. The till's sheet of
 * 28 November was closed that evening with ₹5,250 more in the box than the system knew of, which this money explains:
 *
 *   28 Nov  Dr Counter's cash 5,250 · Cr Sundry debtors 5,250
 *    1 Dec  Dr Sundry debtors 5,250 · Cr Sales 5,000 · Cr Output CGST 125 · Cr Output SGST 125
 *    1 Dec  Dr Cost of goods sold 3,000 · Cr Stock in hand 3,000
 *
 *   bash .claude/audit-verdict-23dec/dbtest.sh saha_textile_paper_leaf_test pnpm --filter @saha-textile/api exec vitest run test/paper-leaf-sale-replica-set.test.ts
 */
const DATABASE = 'saha_textile_paper_leaf_test';
const [START, SOLD, FILED, TODAY] = ['2026-11-01', '2026-11-28', '2026-12-11', '2026-12-14'];
const FIRST_OPEN = '2026-12-01';
/** The ledger that found pieces and missing ones go to, as the chart names it; and what buyers owe. */
const LOST = 'Stock lost, damaged and written off';
const DEBTORS = 'Customers';

describe.skipIf(!canRun())('a sale entered from a paper leaf', { timeout: 120_000 }, () => {
	let app: NestFastifyApplication;
	let books: Books;
	let storeId = '';
	let registrationId = '';
	let salesmanId = '';
	let bookId = '';
	let sheetId = '';
	const clock = (day: string) => vi.setSystemTime(new Date(`${day}T06:00:00.000Z`));
	const sales = () => service(app, CounterSalesService);
	const desk = () => service(app, CounterDeskService);

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		vi.useFakeTimers({ toFake: ['Date'] });
		clock(START);
		({ books, storeId, registrationId } = await oneStore(app, START));
		await service(app, CompanyService).saveFeatures({ tax_invoices: true }, OWNER_ID, true, null);
		await addCatalogue();
		await service(app, OpeningStockService).post(
			[
				{ row: 1, sku: CATALOGUE.tant.sku, quantity: 10, unitCostINR: 3_000, receivedOn: null, note: '' },
				{ row: 2, sku: CATALOGUE.banarasi.sku, quantity: 1, unitCostINR: 3_000, receivedOn: null, note: '' },
			],
			`opening-${key()}`,
			OWNER_ID,
		);
		salesmanId = (
			await service(app, PayrollService).createEmployee(
				EmployeeWrite.parse({
					name: 'Sohini Pal',
					locationId: storeId,
					joinedOn: START,
					dateOfBirth: '1990-05-01',
					ptState: '19',
					structure: { basic: 9_000, special: 9_000 },
				}),
			)
		).id;
		const cash = service(app, CashService);
		// The app starts this itself; the tests' app is composed, never started.
		cash.onModuleInit();
		const view = await cash.settingsView();
		await cash.saveSettings(
			CashSettingsWrite.parse({
				boxes: [
					{
						name: 'Counter',
						locationId: storeId,
						kind: 'day_sheet',
						floatPaise: 0,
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
		bookId = (
			await service(app, PaperBooksService).save(
				null,
				PaperBookWrite.parse({
					locationId: storeId,
					prefix: 'HB/',
					first: '0001',
					last: '0100',
					revision: null,
				}),
				owner,
			)
		).id;
		// The till is counted on 28 November: nothing in it by the system, the leaf's ₹5,250 by hand, twice.
		clock(SOLD);
		const [box] = (await cash.settingsView()).boxes;
		const { sheet } = await cash.open({ boxId: String(box?.id), count: count(0), carryDifference: false }, owner);
		sheetId = sheet.id;
		for (const result of ['count_again', 'still_off'])
			expect(await cash.count(sheetId, count(5_250), owner)).toMatchObject({ result });
		await cash.submitDifference(sheetId, owner);
		// November's GSTR-1 is prepared, approved and filed on 11 December, before anybody types the leaf.
		clock(FILED);
		const returns = service(app, GstReturnsService);
		const month = { gstRegistrationId: registrationId, returnType: 'GSTR-1', month: '2026-11' } as const;
		let draft = await returns.prepare(GstReturnPrepare.parse(month), owner);
		expect(draft.problems).toEqual([]);
		for (const to of ['checked', 'approved'] as const)
			draft = await returns.step(draft.id, { to, version: draft.version }, owner);
		await service(app, LedgerService).markFiled(
			GstReturnFilingWrite.parse({ ...month, arn: 'AA1911261234567', filedOn: FILED }),
			owner,
		);
		await books.load();
	}, 240_000);
	beforeEach(() => clock(TODAY));
	afterAll(async () => {
		vi.useRealTimers();
		await shutDown(app);
	});

	const paper = (leaf: string, day = SOLD) => ({ bookId, leaf, day });
	const saree = (priceINR?: number, quantity = 1) => ({
		productId: CATALOGUE.tant.productId,
		quantity,
		...(priceINR === undefined ? {} : { priceINR }),
	});
	const bill = (leaf: string, over: Record<string, unknown> = {}) =>
		CounterSaleWrite.parse({
			locationId: storeId,
			lines: [saree(5_250)],
			buyer: { name: 'Shreya Ghosh', phone: '+91 98311 22334' },
			payments: [{ method: 'cash', amountINR: 5_250 }],
			expectedTotalINR: 5_250,
			salesmanEmployeeId: salesmanId,
			requestKey: key(),
			paper: { ...paper(leaf), booksOn: FIRST_OPEN },
			...over,
		});
	const quote = (leaf: string, lines: unknown[], day = SOLD) =>
		desk().quote(CounterQuoteWrite.parse({ locationId: storeId, lines, paper: paper(leaf, day) }), owner);
	/** What each ledger's balance is on a day, against an earlier reading of that day, in rupees; unmoved ones left out. */
	const since = async (before: Record<string, number>, day: string) => {
		const after = await books.trial(day);
		expect(Object.values(after).reduce((sum, paise) => sum + paise, 0)).toBe(0);
		return Object.fromEntries(
			[...new Set([...Object.keys(before), ...Object.keys(after)])]
				.map((name) => [name, ((after[name] ?? 0) - (before[name] ?? 0)) / 100] as const)
				.filter(([, amount]) => amount !== 0),
		);
	};
	const onDays = async (...days: string[]) => Promise.all(days.map((day) => books.trial(day)));
	const stockOf = async (variantId: string) => {
		const variant = await ProductVariantModel.findById(variantId).lean().exec();
		return { onHand: variant?.stock?.quantity, reserved: variant?.stock?.reserved ?? 0 };
	};
	const till = 'Counter (cash box)';
	const cashName = async () =>
		Object.keys(await books.trial(TODAY)).find((name) => name.startsWith('Counter')) ?? till;

	it('says where the leaf goes before anything is saved, and prices it at what the leaf says', async () => {
		const empty = await quote('41', []);
		expect(empty.paper).toEqual({
			number: 'HB/0041',
			booksOn: FIRST_OPEN,
			why: 'gst_filed',
			laterReturn: { month: '2026-12', filedOn: FILED },
			repeat: null,
		});
		// Before the price is typed the line shows today's; then the leaf's, with the tax in it.
		expect((await quote('0041', [saree()])).totalINR).toBe(1_890);
		expect(await quote('0041', [saree(5_250)])).toMatchObject({
			totalINR: 5_250,
			taxableINR: 5_000,
			cgstINR: 125,
			sgstINR: 125,
		});
		// A day whose month is open goes into the books as it is.
		expect((await quote('41', [saree(5_250)], '2026-12-05')).paper).toMatchObject({
			booksOn: '2026-12-05',
			why: null,
			laterReturn: null,
		});
	});

	it('enters the leaf once, with its number and its day, however often it is pressed', async () => {
		const [nov, dec] = (await onDays(SOLD, FIRST_OPEN)) as [Record<string, number>, Record<string, number>];
		const stock = await stockOf(CATALOGUE.tant.variantId);
		const write = bill('0041');
		const runs = await raceAtOnce(2, () => sales().sell(write, owner));
		const answers = runs.map((run) => {
			if (!run.ok) throw run.error;
			return run.value as { orderId: string };
		});
		const again = await sales().sell(write, owner);
		expect(new Set([...answers, again].map((answer) => answer.orderId)).size).toBe(1);
		// Nothing is printed again: the paper is the customer's bill and receipt, so no number is taken for either.
		expect(again).toMatchObject({
			invoiceNumber: 'HB/0041',
			totalINR: 5_250,
			changeINR: 0,
			receiptNumbers: [],
		});
		expect(await IssuedNumberModel.countDocuments({ series: { $in: ['taxInvoice', 'moneyReceipt'] } })).toBe(0);

		const cash = await cashName();
		expect(await since(nov, SOLD)).toEqual({ [cash]: 5_250, [DEBTORS]: -5_250 });
		expect(await since(dec, FIRST_OPEN)).toEqual({
			[cash]: 5_250,
			Sales: -5_000,
			'Output CGST': -125,
			'Output SGST': -125,
			'Cost of goods sold': 3_000,
			'Stock in hand': -3_000,
		});
		expect(await stockOf(CATALOGUE.tant.variantId)).toEqual({ ...stock, onHand: (stock.onHand ?? 0) - 1 });

		const order = await OrderModel.findById(again.orderId).lean().exec();
		expect(order).toMatchObject({
			orderedOn: SOLD,
			createdAt: new Date('2026-11-27T18:30:00.000Z'),
			status: 'delivered',
			orderNumber: expect.stringMatching(/^ST-2611-/),
			lines: [{ unitPriceINR: 5_250, lineTotalINR: 5_250, unitCostINR: 3_000 }],
		});
		expect(await TaxInvoiceModel.findOne({ orderId: again.orderId }).lean().exec()).toMatchObject({
			number: 'HB/0041',
			date: SOLD,
			totalINR: 5_250,
			reportedIn: '2026-12',
		});
		// Table 13 of the same return counts the leaf, in its book's own series; no counter of ours moved for it.
		expect(await IssuedNumberModel.find({ series: 'paperBook' }).lean().exec()).toMatchObject([
			{
				scope: bookId,
				year: 'all',
				count: 41,
				number: 'HB/0041',
				day: SOLD,
				holder: { kind: 'taxInvoice' },
				reportedIn: '2026-12',
				source: 'found',
			},
		]);
		// The money explains what the till's closed sheet was over by, so nothing is left for anybody to settle.
		expect(await CashSheetModel.findById(sheetId).lean().exec()).toMatchObject({
			status: 'settled',
			differencePaise: 525_000,
			explained: [{ inPaise: 525_000, outPaise: 0, enteredOn: TODAY, reason: null }],
		});
		expect(await PaymentModel.find({ orderId: again.orderId }).lean().exec()).toMatchObject([
			{ receivedOn: SOLD, receiptNumber: null, amountINR: 5_250, method: 'cash' },
		]);
		const leaf = await PaperLeafModel.findOne({ bookId, leaf: 41 }).lean().exec();
		expect(leaf).toMatchObject({ state: 'used', number: 'HB/0041', orderId: again.orderId, by: OWNER_ID });
		expect(leaf?.countAgain).toBeUndefined();
		// Who keyed it, and when, beside the day it was made; and which bill the leaf is.
		expect(
			await AuditLogModel.findOne({ action: 'order.ordered_on', entityId: again.orderId }).lean().exec(),
		).toMatchObject({ actorUserId: OWNER_ID });
		expect(await AuditLogModel.countDocuments({ action: 'paper_leaf.entered', entityId: bookId })).toBe(1);
		// Its money, 16 days later than it was taken, is what the accountant's list of late entries shows of it, once.
		const late = await service(app, KeyedLateService).list(
			KeyedLateQuery.parse({ from: TODAY, to: TODAY, chip: 'all' }),
			{ see: EVERY_PLACE, act: EVERY_PLACE },
		);
		expect(late.items).toMatchObject([
			{
				kind: 'money',
				what: 'orderPayment',
				number: again.orderNumber,
				party: 'Shreya Ghosh',
				amountINR: 5_250,
				happenedOn: SOLD,
				daysLate: 16,
				booksOn: null,
				status: 'to_look_at',
			},
		]);
	});

	it('keeps the leaf to one bill: another entry of it is refused with the bill that has it', async () => {
		expect(await refusal(sales().sell(bill('41'), owner))).toBe('leaf_used');
		expect(await refusal(quote('41', []))).toBe('leaf_used');
		// Two people enter the next leaf at the same moment, each as a bill of their own.
		const runs = await raceAtOnce(2, () => sales().sell(bill('42'), owner));
		expect(runs.filter((run) => run.ok)).toHaveLength(1);
		const lost = runs.find((run) => !run.ok);
		expect(await refusal(Promise.reject(lost?.error))).toBe('leaf_used');
		expect(await TaxInvoiceModel.countDocuments({ number: 'HB/0042' })).toBe(1);
		// The same key with another price is told about the bill already there.
		const write = bill('43');
		await sales().sell(write, owner);
		expect(
			await refusal(
				sales().sell(
					{
						...write,
						lines: [{ ...write.lines[0]!, priceINR: 5_000 }],
						payments: [{ ...write.payments[0]!, amountINR: 5_000 }],
						expectedTotalINR: 5_000,
					},
					owner,
				),
			),
		).toBe('counter_sale_already_made');
		// Without the leaf it isn't that bill either.
		const { paper: _leaf, ...plain } = write;
		expect(
			await refusal(
				sales().sell({ ...plain, lines: [CounterSaleWrite.shape.lines.element.parse(saree())] }, owner),
			),
		).toBe('counter_sale_already_made');
	});

	it('warns about a bill of the same shop, day and amount, and stops nothing', async () => {
		const seen = await quote('44', [saree(5_250)]);
		expect(seen.paper?.repeat).toMatchObject({ number: expect.stringMatching(/^HB\/004[123]$/) });
		expect((await quote('44', [saree(5_249)])).paper?.repeat).toBeNull();
	});

	it('shows on the leaves page when the books and which return took it, and a cancelled leaf for table 13', async () => {
		const leaves = service(app, PaperBooksService);
		await leaves.cancel(bookId, 45, 'Torn', owner);
		const everywhere = { see: { every: true }, act: { every: true } } as const;
		const view = await leaves.leaves(bookId, PaperLeavesQuery.parse({}), owner, everywhere);
		expect(view.leaves.find(({ leaf }) => leaf === 41)).toMatchObject({
			day: SOLD,
			booksOn: FIRST_OPEN,
			returnMonth: '2026-12',
			reportedLater: true,
		});
		const line = await IssuedNumberModel.findOne({ series: 'paperBook', count: 45 }).lean().exec();
		expect(line).toMatchObject({ number: 'HB/0045', day: TODAY, holder: { kind: 'paperLeaf' } });
		expect(line).not.toHaveProperty('reportedIn');
	});

	it('its cash asks what every late cash entry asks, once the closed sheet has nothing left to explain', async () => {
		const write = bill('0049');
		const at = (person: typeof owner, reason?: string) =>
			runWithRequest(
				{ id: 'req_leaf', principal: person, headers: { [CASH_SHEET_REASON_HEADER]: reason } } as never,
				() => sales().sell(write, person),
			);
		const staff = await addStaff(
			app,
			'adm_till',
			'Till',
			owner.permissions.filter((code) => code !== 'cash.manage'),
			[storeId],
		);
		// Staff are told who to ask; who may manage cash is asked why. Neither attempt leaves anything behind.
		expect(await refusal(at(staff, 'We wrote it down late'))).toBe('cash_sheet_shut_ask');
		expect(await refusal(at(owner))).toBe('cash_sheet_shut');
		expect(await PaperLeafModel.countDocuments({ leaf: 49 })).toBe(0);
		expect(await TaxInvoiceModel.countDocuments({ number: 'HB/0049' })).toBe(0);
		// The same press again, with the reason: the leaf is entered, and the sheet keeps why.
		const sold = await at(owner, 'The till was counted before this leaf’s cash was put in');
		expect(sold.invoiceNumber).toBe('HB/0049');
		const sheet = await new MongoCashRepository().sheet(sheetId);
		expect(sheet?.status).toBe('difference');
		expect(sheet?.explained?.at(-1)).toMatchObject({
			inPaise: 525_000,
			reason: 'The till was counted before this leaf’s cash was put in',
		});
	});

	it('refuses a leaf outside the book, a leaf of another shop’s book, and a day after today', async () => {
		expect(await refusal(sales().sell(bill('101'), owner))).toBe('leaf_outside_book');
		expect(await refusal(quote('0', []))).toBe('leaf_outside_book');
		const other = bill('50');
		expect(await refusal(sales().sell({ ...other, paper: { ...other.paper!, bookId: 'pb_unknown' } }, owner))).toBe(
			'paper_book_not_found',
		);
		expect(await refusal(quote('50', [], '2026-12-15'))).toBe('date_after_today');
	});

	it('is refused with the new day when another month takes it by the time it is saved', async () => {
		const write = bill('46');
		await service(app, LedgerService).lockPeriods(
			PeriodLockWrite.parse({
				months: ['2026-12'],
				parts: ['sales'],
				state: 'locked',
				reason: 'December is being checked',
			}),
			owner,
		);
		expect(await refusal(sales().sell(write, owner))).toBe('voucher_problem:gst_filed');
		expect((await quote('46', [saree(5_250)])).paper).toMatchObject({ booksOn: null, why: 'gst_filed' });
		clock('2027-01-04');
		expect(await refusal(sales().sell(write, owner))).toBe('counter_paper_day_moved');
		expect((await quote('46', [saree(5_250)])).paper).toMatchObject({ booksOn: '2027-01-01' });
		expect(await PaperLeafModel.countDocuments({ leaf: 46 })).toBe(0);
		clock(TODAY);
		await service(app, LedgerService).lockPeriods(
			PeriodLockWrite.parse({
				months: ['2026-12'],
				parts: ['sales'],
				state: 'open',
				reason: 'December is open again',
			}),
			owner,
		);
	});

	/*
	 * The oversold case, by hand. One Banarasi on hand, cost ₹3,000, and it is kept for an online order. The leaf sold it
	 * on 28 November, so nothing is free: one comes in as found on 1 December and is sold with the leaf the same day.
	 *
	 *   1 Dec  Dr Stock in hand 3,000 · Cr Stock lost 3,000        found
	 *   1 Dec  Dr Cost of goods sold 3,000 · Cr Stock in hand 3,000   sold
	 *
	 * The online order still counts on one piece that nobody has. The count on 14 December finds none, and like every
	 * count it waits until the piece kept for that order is released:
	 *
	 *   14 Dec  Dr Stock lost 3,000 · Cr Stock in hand 3,000
	 *
	 * Found and lost come to nothing; what is left is the sale and its cost.
	 */
	it('brings in a piece no place has, on the sale’s own day, and a count that finds none takes it off again', async () => {
		const { productId, variantId, sku } = CATALOGUE.banarasi;
		const online = { id: 'ord_online', orderNumber: 'ST-2611-900001', shipsFromLocationId: storeId } as Order;
		const kept = {
			lineId: 'l1',
			productId,
			variationId: null,
			sku,
			quantity: 1,
			held: true,
		} as unknown as Order['lines'][number];
		const forOnline = (step: 'reserve' | 'release') =>
			new MongoTransactionManager().withTransaction((context) =>
				service(app, OrderStock)[step](online, [kept], null, context, new Date().toISOString()),
			);
		await forOnline('reserve');
		expect(await stockOf(variantId)).toEqual({ onHand: 1, reserved: 1 });
		const before = (await onDays(SOLD, '2026-11-30', FIRST_OPEN, TODAY)) as Record<string, number>[];

		const sold = await sales().sell(bill('0047', { lines: [{ productId, quantity: 1, priceINR: 5_250 }] }), owner);
		const cash = await cashName();
		const sale = {
			[cash]: 5_250,
			Sales: -5_000,
			'Output CGST': -125,
			'Output SGST': -125,
			'Cost of goods sold': 3_000,
		};
		// Nothing of the sale or of the piece found stands in November; only the money does.
		expect(await since(before[1]!, '2026-11-30')).toEqual({ [cash]: 5_250, [DEBTORS]: -5_250 });
		expect(await since(before[2]!, FIRST_OPEN)).toEqual({ ...sale, [LOST]: -3_000 });
		expect(await stockOf(variantId)).toEqual({ onHand: 1, reserved: 1 });

		const found = await StockAdjustmentModel.find({ variantId }).lean().exec();
		expect(found).toMatchObject([
			{
				action: 'add',
				quantity: 1,
				status: 'applied',
				selfApproved: true,
				itcReversedINR: null,
				note: 'Sold on paper leaf HB/0047, with none left in stock. Count this item.',
			},
		]);
		expect(await PaperLeafModel.findOne({ leaf: 47 }).lean().exec()).toMatchObject({
			orderId: sold.orderId,
			countAgain: [{ variantId, locationId: storeId, units: 1, countedIn: null }],
		});
		// The found piece's voucher and the sale's are of one day.
		const vouchers = await getMongoose()
			.connection.collection('journalVouchers')
			.find({
				$or: [
					{ 'source.id': found[0]?._id as never },
					{ 'source.number': 'HB/0047', 'source.type': 'taxInvoice' },
				],
			})
			.toArray();
		expect(vouchers.map((voucher) => voucher['date'])).toEqual([FIRST_OPEN, FIRST_OPEN]);

		const counts = service(app, StockCountsService);
		const { id } = await counts.start(
			{
				scope: { kind: 'skus', categoryIds: [], variantIds: [variantId] },
				locationId: storeId,
				blind: false,
				counterIds: [],
				label: 'Banarasi',
			},
			OWNER_ID,
		);
		await counts.enter(id, { lines: [{ variantId, counted: 0, note: null }] }, owner);
		await counts.finish(id, OWNER_ID);
		expect(await refusal(counts.post(id, owner))).toBe('stock_short_here');
		await forOnline('release');
		await counts.post(id, owner);
		expect(await since(before[3]!, TODAY)).toEqual({ ...sale, 'Stock in hand': -3_000 });
		expect(await stockOf(variantId)).toEqual({ onHand: 0, reserved: 0 });
		const here = await LocationStockModel.findOne({ variantId, locationId: storeId }).lean().exec();
		expect(here).toMatchObject({ onHand: 0, reserved: 0 });
	});

	it('brings the missing pieces in once when two people enter the leaf at the same moment', async () => {
		const { productId, variantId } = CATALOGUE.kurta;
		const runs = await raceAtOnce(2, () =>
			sales().sell(bill('48', { lines: [{ productId, quantity: 2, priceINR: 5_250 }] }), owner),
		);
		expect(runs.filter((run) => run.ok)).toHaveLength(1);
		const lost = runs.find((run) => !run.ok);
		expect(await refusal(Promise.reject(lost?.error))).toBe('leaf_used');
		// The other's pieces, number and voucher went with its sale.
		expect(await StockAdjustmentModel.find({ variantId }).lean().exec()).toMatchObject([{ quantity: 2 }]);
		expect(await stockOf(variantId)).toEqual({ onHand: 0, reserved: 0 });
	});

	/*
	 * A set of the tant (₹1,890) and the kurta (₹3,200), ₹5,090 bought separately, sold on two leaves for half of that,
	 * ₹2,545: the pieces' shares are ₹945 and ₹1,600, both taxed at 5%. The first leaf is entered while the set is on
	 * sale; the second after it was taken off, when it is entered as its pieces, each at its share. The two tax invoices
	 * say the same of the goods.
	 */
	it('takes a set that is off sale as its pieces, each at its share: the same tax invoice as the set’s', async () => {
		const [tant, kurta] = [CATALOGUE.tant, CATALOGUE.kurta];
		const set = { productId: 'prd_acc_set', variantId: 'var_acc_set', sku: 'ACC-SET-01' };
		const like = async (model: typeof ProductModel | typeof ProductVariantModel, id: string) =>
			(await model.collection.findOne({ _id: id as never })) as Record<string, unknown>;
		await ProductModel.collection.insertOne({
			...(await like(ProductModel, tant.productId)),
			_id: set.productId as never,
			type: 'bundle',
			sku: set.sku,
			slug: 'acc-set',
			basePriceINR: 5_090,
		});
		await ProductVariantModel.collection.insertOne({
			...(await like(ProductVariantModel, tant.variantId)),
			_id: set.variantId as never,
			productId: set.productId,
			sku: set.sku,
			priceINR: 5_090,
		} as never);
		await new MongoProductBundleRepository().save(
			ProductBundle.parse({
				id: 'bnd_acc_set',
				productId: set.productId,
				status: 'live',
				levels: [tant, kurta].map(({ productId, sku }) => ({
					code: sku.toLowerCase(),
					label: { en: sku },
					items: [{ productId }],
				})),
				pricing: { methodId: 'bpm_pieces_added_up' },
			}),
		);
		await service(app, StockService).adjust(
			StockAdjustmentWrite.parse({
				variantId: kurta.variantId,
				action: 'add',
				quantity: 1,
				reasonCode: 'manual_recount_correction',
				note: 'Found behind the shelf.',
				locationId: storeId,
				requestKey: key(),
			}),
			owner,
		);
		const billed = async (leaf: string, lines: object[]) => {
			const { orderId } = await sales().sell(
				bill(leaf, {
					lines,
					payments: [{ method: 'upi', amountINR: 2_545, reference: `63320000${leaf}` }],
					expectedTotalINR: 2_545,
				}),
				owner,
			);
			const invoice = (await TaxInvoiceModel.findOne({ orderId }).lean().exec()) as unknown as TaxInvoice;
			return {
				totals: [invoice.taxableINR, invoice.cgstINR, invoice.sgstINR, invoice.totalINR],
				goods: invoice.lines
					.filter((line) => line.taxableINR > 0)
					.map((line) => [line.sku, line.hsn, line.quantity, line.ratePercent, line.taxableINR]),
			};
		};
		const whole = { productId: set.productId, quantity: 1, priceINR: 2_545 };
		const asSet = await billed('0055', [whole]);
		// 945 = 900 + 22.50 + 22.50; 1,600 = 1,523.80 + 38.10 + 38.10, each half rounded alike.
		expect(asSet.goods).toEqual([
			[tant.sku, tant.hsn, 1, 5, 900],
			[kurta.sku, kurta.hsn, 1, 5, 1_523.8],
		]);

		// With no kurta left the set can't be made up, on sale or not; its pieces still can.
		expect((await quote('0056', [whole])).lines[0]).toMatchObject({ problem: 'unavailable' });
		await ProductModel.updateOne({ _id: set.productId }, { $set: { status: 'disabled' } });
		await new MongoProductBundleRepository().save({
			...((await new MongoProductBundleRepository().findByProductId(set.productId, 'admin')) as ProductBundle),
			status: 'disabled',
		});
		expect((await quote('0056', [whole])).lines[0]).toMatchObject({ problem: 'unavailable' });
		const asPieces = await billed('0056', [
			{ productId: tant.productId, quantity: 1, priceINR: 945 },
			{ productId: kurta.productId, quantity: 1, priceINR: 1_600 },
			// What came free with the set is a line at nothing.
			{ productId: CATALOGUE.banarasi.productId, quantity: 1, priceINR: 0 },
		]);
		expect(asPieces).toEqual(asSet);
		expect(asPieces.totals).toEqual([2_423.8, 60.6, 60.6, 2_545]);
	});

	/*
	 * Items taken off sale after the leaf was written, by hand. The Banarasi is discontinued, which nothing undoes; none is
	 * on hand, so one comes in as found. ₹5,250 = 5,000 + 125 + 125. The kurta went back to a draft, with its variant
	 * switched off and no price of its own; at ₹2,100 a garment is taxed at 5%: 2,000 + 50 + 50.
	 */
	it.each([
		['a discontinued item', '0053', CATALOGUE.banarasi, 'discontinued', 5_250, 5_000],
		['a draft with no price, its variant switched off', '0054', CATALOGUE.kurta, 'draft', 2_100, 2_000],
	] as const)(
		'takes %s from a leaf, and from nothing else',
		async (_what, number, item, status, priceINR, taxableINR) => {
			const { productId, variantId, sku } = item;
			await ProductModel.updateOne(
				{ _id: productId },
				{ $set: { status, ...(status === 'draft' ? { basePriceINR: 0 } : {}) } },
			);
			if (status === 'draft')
				await ProductVariantModel.updateOne({ _id: variantId }, { $set: { status: 'disabled', priceINR: 0 } });
			// The till finds it by its SKU, which is on every tag.
			expect(await desk().scan(sku)).toMatchObject({ productId, variationId: null });
			const line = { productId, quantity: 1 };
			const seen = await quote(number, [{ ...line, priceINR }]);
			expect(seen).toMatchObject({ totalINR: priceINR, taxableINR, problems: [] });
			expect(seen.lines[0]).toMatchObject({ sku, problem: 'out_of_stock' });
			const sold = await sales().sell(
				bill(number, {
					lines: [{ ...line, priceINR }],
					payments: [{ method: 'cash', amountINR: priceINR }],
					expectedTotalINR: priceINR,
				}),
				owner,
			);
			expect(await TaxInvoiceModel.findOne({ orderId: sold.orderId }).lean().exec()).toMatchObject({
				number: `HB/${number}`,
				taxableINR,
				lines: [{ sku, hsn: item.hsn, ratePercent: 5 }],
			});
			expect(await stockOf(variantId)).toEqual({ onHand: 0, reserved: 0 });

			// An ordinary bill, and the shop's own page, know nothing of it.
			const { paper: _leaf, ...plain } = bill(number);
			const ordinary = { ...plain, lines: [CounterSaleWrite.shape.lines.element.parse(line)] };
			expect(await refusal(sales().sell(ordinary, owner))).toMatch(/^counter_line_problem:unavailable:/);
			const shop = service(app, ProductsController);
			const { slug } = (await ProductModel.findById(productId).lean().exec()) as unknown as { slug: string };
			for (const asked of [slug, productId]) {
				await expect(shop.view(asked)).rejects.toMatchObject({ status: 404 });
				await expect(shop.get(asked)).rejects.toMatchObject({ status: 404 });
			}

			// It can be counted, as any item can.
			const counts = service(app, StockCountsService);
			const { id, lines } = await counts.start(
				{
					scope: { kind: 'skus', categoryIds: [], variantIds: [variantId] },
					locationId: storeId,
					blind: false,
					counterIds: [],
					label: sku,
				},
				OWNER_ID,
			);
			expect(lines).toMatchObject([{ sku }]);
			await counts.enter(id, { lines: [{ variantId, counted: 0, note: null }] }, owner);
			await counts.finish(id, OWNER_ID);
			expect(await counts.post(id, owner)).toMatchObject({ status: 'posted' });
		},
	);

	/*
	 * The salesman's commission, by hand: 5% of the leaf's ₹5,000 before tax is ₹250. It carries no GST, so November's
	 * filed return doesn't shut its day, and a locked November sends it to the first open day:
	 *
	 *   28 Nov  Dr Sales commission 250 · Cr Commission payable, on hold 250   (HB/0051)
	 *    1 Dec  the same, November locked                                      (HB/0052)
	 *
	 * Its pay date is the end of the return window, 28 November + 7 days = 5 December: December's payroll pays it.
	 */
	it('earns its salesman the commission of the leaf’s day, paid by the month its return window ends in', async () => {
		const repo = new MongoCommissionRepository();
		const body = CommissionRuleSetBody.parse({
			steps: [
				{
					id: 'each',
					node: {
						kind: 'result',
						id: 'rate',
						result: { kind: 'percent', percent: 5, pay: { after: 'saleMonth' } },
					},
				},
			],
		});
		const at = `${START}T06:00:00.000Z`;
		const shop = CommissionRuleSet.parse({ id: 'crs_shop', name: 'Shop', kind: 'own', draft: body });
		await repo.createRuleSet(shop);
		await repo.activate(
			{ ...shop, activeVersion: 1, revision: 1 },
			CommissionRuleSetVersion.parse({ ruleSetId: shop.id, version: 1, body, activatedAt: at }),
			0,
		);
		await repo.saveSettings(
			CommissionSettings.parse({
				enabled: true,
				shops: [{ locationId: storeId, enabled: true, ruleSetId: shop.id }],
				revision: 1,
			}),
			0,
		);
		const booked = async (orderId: string) => {
			const [voucher, ...more] = await getMongoose()
				.connection.collection('journalVouchers')
				.find({ 'source.type': 'commission', 'source.id': orderId })
				.toArray();
			expect(more).toEqual([]);
			return voucher;
		};
		const before = await books.trial(SOLD);
		const { orderId } = await sales().sell(bill('0051'), owner);
		const cash = await cashName();
		expect(await since(before, SOLD)).toEqual({
			[cash]: 5_250,
			[DEBTORS]: -5_250,
			'Sales commission': 250,
			'Commission payable — on hold': -250,
		});
		expect((await booked(orderId))?.['date']).toBe(SOLD);
		expect(await repo.entriesForOrder(orderId)).toMatchObject([
			{
				employeeId: salesmanId,
				invoiceNumber: 'HB/0051',
				saleDate: SOLD,
				payDate: '2026-12-05',
				amountINR: 250,
				ruleSetVersion: 1,
				status: 'open',
			},
		]);
		const plan = async (month: string) =>
			(await service(app, CommissionPayrollService).plans(month, [{ id: salesmanId, leftOn: null }])).get(
				salesmanId,
			);
		expect(await plan('2026-11')).toMatchObject({ duePaise: 0, onHold: [{ month: '2026-12', paise: 25_000 }] });
		expect(await plan('2026-12')).toMatchObject({ duePaise: 25_000, onHold: [] });

		// The last case here: a month whose GST return is filed can't be opened again.
		await service(app, LedgerService).lockPeriods(
			PeriodLockWrite.parse({
				months: ['2026-11'],
				parts: ['journal'],
				state: 'locked',
				reason: 'November is checked',
			}),
			owner,
		);
		const later = await sales().sell(bill('0052'), owner);
		expect((await booked(later.orderId))?.['date']).toBe(FIRST_OPEN);
		// Its day and its pay date are the leaf's still, so it is paid no later for it.
		expect(await repo.entriesForOrder(later.orderId)).toMatchObject([{ saleDate: SOLD, payDate: '2026-12-05' }]);
		expect(await plan('2026-12')).toMatchObject({ duePaise: 50_000, onHold: [] });
	});
});
