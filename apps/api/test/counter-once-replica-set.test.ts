import { OrderModel, PaymentModel, ProductModel, TaxInvoiceModel } from '@saha-textile/adapters-db-mongo';
import {
	CashSettingsWrite,
	CounterExchangeWrite,
	CounterSaleWrite,
	EmployeeWrite,
	type CounterExchange,
	type CounterSale,
} from '@saha-textile/contracts';
import { istDay } from '@saha-textile/core-domain';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { CashService } from '../src/cash/cash.service';
import { CompanyService } from '../src/company/company.service';
import { CounterExchangeService } from '../src/counter/counter-exchange.service';
import { CounterSalesService } from '../src/counter/counter-sales.service';
import { PayrollService } from '../src/payroll/payroll.service';
import { OpeningStockService } from '../src/purchasing/opening-stock.service';
import {
	bootOn,
	type Books,
	canRun,
	count,
	key,
	owner,
	OWNER_ID,
	refusal,
	rs,
	service,
	shutDown,
} from './accuracy/boot';
import { addCatalogue, CATALOGUE } from './accuracy/catalogue';
import { oneStore } from './accuracy/one-store';
import { sideBySide } from './accuracy/side-by-side';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('counter_problem_', 'ret_problem_', 'cash_problem_');

/**
 * A counter bill and an exchange sent twice, on the real books: two presses at the same moment, then the same request
 * again (a retry after an answer that never came). Each is made once: one order, one tax invoice, one receipt, the
 * pieces out of stock once and the money in the books once; the retry is answered with the first.
 *
 *   bash .claude/audit-verdict-23dec/dbtest.sh saha_textile_counter_once_test pnpm --filter @saha-textile/api exec vitest run test/counter-once-replica-set.test.ts
 */
const DATABASE = 'saha_textile_counter_once_test';

describe.skipIf(!canRun())('a counter bill sent twice', () => {
	let app: NestFastifyApplication;
	let books: Books;
	let storeId = '';
	let salesmanId = '';

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		({ books, storeId } = await oneStore(app, '2026-04-01'));
		await service(app, CompanyService).saveFeatures({ tax_invoices: true }, OWNER_ID, true, null);
		await addCatalogue();
		await service(app, OpeningStockService).post(
			[
				{ row: 1, sku: CATALOGUE.tant.sku, quantity: 20, unitCostINR: 1_000, receivedOn: null, note: '' },
				{ row: 2, sku: CATALOGUE.kurta.sku, quantity: 20, unitCostINR: 2_000, receivedOn: null, note: '' },
				{ row: 3, sku: CATALOGUE.banarasi.sku, quantity: 1, unitCostINR: 9_000, receivedOn: null, note: '' },
			],
			`opening-${key()}`,
			OWNER_ID,
		);
		const sohini = await service(app, PayrollService).createEmployee(
			EmployeeWrite.parse({
				name: 'Sohini Pal',
				locationId: storeId,
				joinedOn: '2026-04-01',
				dateOfBirth: '1990-05-01',
				ptState: '19',
				structure: { basic: 9_000, special: 9_000 },
			}),
		);
		salesmanId = sohini.id;
		// The store's till, open with nothing in it: where the counter's cash lands.
		const cash = service(app, CashService);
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
		const box = (await cash.settingsView()).boxes[0];
		await cash.open({ boxId: box?.id ?? '', count: count(0), carryDifference: false }, owner);
		await books.load();
	}, 240_000);
	afterEach(() => vi.restoreAllMocks());
	afterAll(async () => shutDown(app));

	/** The same call from two presses at once, then once more: the one answer they all got. */
	async function thrice<T>(send: () => Promise<T>, idOf: (answer: T) => string): Promise<T> {
		const runs = await raceAtOnce(2, send);
		const answers = runs.map((run) => {
			if (!run.ok) throw run.error;
			return run.value as T;
		});
		answers.push(await send());
		expect(new Set(answers.map(idOf)).size).toBe(1);
		return answers[0] as T;
	}
	/** The day in India, as the books date an entry: the UTC day is still yesterday until 05:30. */
	const today = () => istDay(new Date());
	const till = async () => {
		const trial = await books.trial(today());
		return trial[Object.keys(trial).find((name) => name.startsWith('Counter')) ?? ''] ?? 0;
	};
	const bill = (over: Record<string, unknown> = {}) =>
		CounterSaleWrite.parse({
			locationId: storeId,
			lines: [{ productId: CATALOGUE.tant.productId, quantity: 1 }],
			buyer: { name: 'Shreya Ghosh', phone: '+91 98311 22334' },
			payments: [{ method: 'cash', amountINR: 1_890 }],
			cashHandedINR: 2_000,
			expectedTotalINR: 1_890,
			salesmanEmployeeId: salesmanId,
			requestKey: key(),
			...over,
		});

	it('sells once, whatever number of times the same bill is sent', { timeout: 120_000 }, async () => {
		const sales = service(app, CounterSalesService);
		const write = bill();
		const before = await till();
		const sold = await thrice<CounterSale>(
			() => sales.sell(write, owner),
			(answer) => `${answer.orderId} ${answer.invoiceId} ${answer.receiptNumbers.join()} ${answer.changeINR}`,
		);
		expect(sold).toMatchObject({ totalINR: 1_890, changeINR: 110 });
		expect(await OrderModel.countDocuments({ channel: 'counter' })).toBe(1);
		expect(await TaxInvoiceModel.countDocuments({ orderId: sold.orderId })).toBe(1);
		expect(await PaymentModel.countDocuments({ orderId: sold.orderId })).toBe(1);
		expect((await till()) - before).toBe(rs(1_890));

		// The person changed the bill after an answer that never came: told which bill is there, and nothing more is sold.
		expect(
			await refusal(
				sales.sell({ ...write, payments: [{ method: 'upi', amountINR: 1_890, reference: 'UPI 9' }] }, owner),
			),
		).toBe('counter_sale_already_made');
		expect(await refusal(sales.sell({ ...write, lines: [{ ...write.lines[0]!, quantity: 2 }] }, owner))).toBe(
			'counter_sale_already_made',
		);
		expect(await OrderModel.countDocuments({ channel: 'counter' })).toBe(1);

		// The next bill, the same items for another buyer, is a bill of its own.
		await sales.sell(bill(), owner);
		expect(await OrderModel.countDocuments({ channel: 'counter' })).toBe(2);
	});

	it('answers the last piece in the shop to a second press, never "out of stock"', { timeout: 120_000 }, async () => {
		const sales = service(app, CounterSalesService);
		const left = 18;
		await sales.sell(
			bill({
				lines: [{ productId: CATALOGUE.tant.productId, quantity: left - 1 }],
				payments: [{ method: 'upi', amountINR: 32_130, reference: 'UPI 1' }],
				cashHandedINR: 0,
				expectedTotalINR: 32_130,
			}),
			owner,
		);
		const last = bill();
		await thrice<CounterSale>(
			() => sales.sell(last, owner),
			(answer) => answer.orderId,
		);
		expect(await refusal(sales.sell(bill(), owner))).toMatch(/^counter_line_problem:/);
	});

	it('exchanges once, with goods going out and without', { timeout: 120_000 }, async () => {
		const sales = service(app, CounterSalesService);
		const exchanges = service(app, CounterExchangeService);
		const kurta = { productId: CATALOGUE.kurta.productId, quantity: 4 };
		const first = await sales.sell(
			bill({
				lines: [kurta],
				payments: [{ method: 'cash', amountINR: 12_800 }],
				cashHandedINR: 12_800,
				expectedTotalINR: 12_800,
			}),
			owner,
		);
		const line = (await exchanges.bill(first.orderId, owner)).lines[0];
		const before = await till();
		const orders = await OrderModel.countDocuments({ channel: 'counter' });

		const swap = CounterExchangeWrite.parse({
			back: [{ lineId: line?.lineId, quantity: 2, goes: 'stock' }],
			out: [{ productId: CATALOGUE.kurta.productId, quantity: 1 }],
			settle: 'cash',
			expectedBackINR: 6_400,
			expectedOutINR: 3_200,
			requestKey: key(),
		});
		const swapped = await thrice<CounterExchange>(
			() => exchanges.exchange(first.orderId, swap, owner),
			(answer) => `${answer.creditNoteNumber} ${answer.sale?.orderId} ${answer.differenceINR}`,
		);
		expect(swapped).toMatchObject({ backINR: 6_400, outINR: 3_200, differenceINR: -3_200 });
		expect(await OrderModel.countDocuments({ channel: 'counter' })).toBe(orders + 1);
		expect((await till()) - before).toBe(rs(-3_200));

		// A plain return: nothing goes out, so no new bill holds the key; the first bill does.
		const plain = CounterExchangeWrite.parse({
			back: [{ lineId: line?.lineId, quantity: 1, goes: 'stock' }],
			settle: 'cash',
			expectedBackINR: 3_200,
			expectedOutINR: 0,
			requestKey: key(),
		});
		await thrice<CounterExchange>(
			() => exchanges.exchange(first.orderId, plain, owner),
			(answer) => answer.creditNoteNumber,
		);
		expect((await till()) - before).toBe(rs(-6_400));
		// One of the four is still with the buyer: a second return under the first one's key would have taken it.
		const after = (await exchanges.bill(first.orderId, owner)).lines[0];
		expect((after?.bought ?? 0) - (after?.returnedBefore ?? 0)).toBe(1);
		// The same key with other pieces: told, and nothing more comes back.
		expect(
			await refusal(
				exchanges.exchange(first.orderId, { ...plain, back: [{ ...plain.back[0]!, goes: 'damaged' }] }, owner),
			),
		).toBe('counter_exchange_already_made');
	});

	it('hands out again the piece that just came back, when it is the last one', { timeout: 120_000 }, async () => {
		const exchanges = service(app, CounterExchangeService);
		const { productId, priceINR } = CATALOGUE.banarasi;
		const sold = await service(app, CounterSalesService).sell(
			bill({
				lines: [{ productId, quantity: 1 }],
				payments: [{ method: 'upi', amountINR: priceINR, reference: 'UPI 3' }],
				cashHandedINR: 0,
				expectedTotalINR: priceINR,
			}),
			owner,
		);
		const line = (await exchanges.bill(sold.orderId, owner)).lines[0];
		const swapped = await exchanges.exchange(
			sold.orderId,
			CounterExchangeWrite.parse({
				back: [{ lineId: line?.lineId, quantity: 1, goes: 'stock' }],
				out: [{ productId, quantity: 1 }],
				settle: 'cash',
				expectedBackINR: priceINR,
				expectedOutINR: priceINR,
				requestKey: key(),
			}),
			owner,
		);
		expect(swapped).toMatchObject({ backINR: priceINR, outINR: priceINR, differenceINR: 0 });
		// Out with the new bill: none is left to sell.
		expect(
			await refusal(service(app, CounterSalesService).sell(bill({ lines: [{ productId, quantity: 1 }] }), owner)),
		).toMatch(/^counter_line_problem:/);
	});

	it('exchanges an item of two categories, its step reading one thing at a time', { timeout: 120_000 }, async () => {
		const exchanges = service(app, CounterExchangeService);
		const { productId, priceINR } = CATALOGUE.kurta;
		await ProductModel.updateOne(
			{ _id: productId },
			{ $set: { categoryIds: ['cat_acc_kurtas', 'cat_acc_sarees'], faqEnabled: true } },
		);
		const sold = await service(app, CounterSalesService).sell(
			bill({
				lines: [{ productId, quantity: 1 }],
				payments: [{ method: 'upi', amountINR: priceINR, reference: 'UPI 4' }],
				cashHandedINR: 0,
				expectedTotalINR: priceINR,
			}),
			owner,
		);
		const line = (await exchanges.bill(sold.orderId, owner)).lines[0];
		const write = CounterExchangeWrite.parse({
			back: [{ lineId: line?.lineId, quantity: 1, goes: 'stock' }],
			out: [{ productId, quantity: 1 }],
			settle: 'cash',
			expectedBackINR: priceINR,
			expectedOutINR: priceINR,
			requestKey: key(),
		});
		const together = sideBySide();
		expect(await exchanges.exchange(sold.orderId, write, owner)).toMatchObject({ differenceINR: 0 });
		expect(together).toEqual([]);
	});
});
