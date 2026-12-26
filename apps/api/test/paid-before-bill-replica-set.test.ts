import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { JournalVoucherModel } from '@saha-textile/adapters-db-mongo';
import { PaymentVoucherCancel, PeriodLockWrite, SupplierPaymentWrite } from '@saha-textile/contracts';
import { rolesOf } from '@saha-textile/core-domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { BooksCatchUpService } from '../src/ledger/books-catch-up';
import { LedgerService } from '../src/ledger/ledger.service';
import { PurchaseEntriesController } from '../src/purchasing/purchase-entries.controller';
import { PurchaseEntriesService } from '../src/purchasing/purchase-entries.service';
import { BooksReportsService } from '../src/reports/books-reports.service';
import { PaymentVouchersController } from '../src/self-invoices/self-invoices.controller';
import { bootOn, canRun, key, OWNER_ID, owner, refusal, service, shutDown } from './accuracy/boot';
import { buy } from './accuracy/buying';
import { addCatalogue, CATALOGUE } from './accuracy/catalogue';
import { TwoAccounts } from './accuracy/two-accounts';

/**
 * A supplier paid before their bill's own day (date rules, B-04), on the whole API and a real database. It is 20 November
 * 2026 and the books began on 1 April. Worked by hand: ₹20,000 leaves the bank on 28 October for goods that come on
 * 3 November with a bill of ₹42,000 (₹40,000 and 5% GST). Until 3 November the books hold an advance of ₹20,000 and owe
 * the supplier nothing; from that day the advance is gone and ₹22,000 is owed.
 *
 *   RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/paid-before-bill-replica-set.test.ts
 */
const TODAY = '2026-11-20';
const PAID = '2026-10-28';
const EVE = '2026-11-02';
const CAME = '2026-11-03';

describe.skipIf(!canRun())('a payment before its bill, in the books', { timeout: 90_000 }, () => {
	let app: NestFastifyApplication;
	let shop: TwoAccounts;

	beforeAll(async () => {
		app = await bootOn('saha_textile_paid_before_bill_test');
		vi.useFakeTimers({ toFake: ['Date'] });
		shop = new TwoAccounts(app);
		await shop.setUp('2026-04-01', TODAY);
		await addCatalogue();
	}, 240_000);
	beforeEach(() => shop.today(TODAY));
	afterAll(async () => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		await shutDown(app);
	});

	const supplier = () => shop.business({}, null);
	const goods = async (supplierId: string) =>
		(
			await buy(app, {
				supplierId,
				locationId: shop.storeId,
				number: `P/${key().slice(0, 8)}`,
				date: CAME,
				lines: [{ variantId: CATALOGUE.tant.variantId, quantity: 8, unitPriceINR: 5_000 }],
			})
		).entry;
	const pay = (entryId: string, paidOn: string, over: Record<string, unknown> = {}) =>
		service(app, PurchaseEntriesController).recordPayment(
			entryId,
			SupplierPaymentWrite.parse({
				amountINR: 20_000,
				mode: 'bank_transfer',
				reference: 'NEFT 1',
				paidFromLedgerId: shop.bankId,
				paidOn,
				...over,
			}),
			owner,
		);

	/** What we owe suppliers, what they hold of ours, and the bank, at the end of a day, in rupees; debit above nought. */
	const held = async (day: string) => {
		await shop.trial(day);
		const books = service(app, LedgerService);
		const { ledgers } = await books.chart();
		const balances = await books.balances(day, owner);
		const of = (role: string) => ledgers.find((ledger) => rolesOf(ledger).includes(role))?.id ?? '';
		return [of('creditors_control'), of('advances_to_suppliers'), shop.bankId].map(
			(id) => (balances[id] ?? 0) / 100,
		);
	};
	/** How much a step moves them by the end of each day given. */
	const moves = async (days: readonly string[], step: () => Promise<unknown>) => {
		const before = new Map<string, number[]>();
		for (const day of days) before.set(day, await held(day));
		await step();
		const out: Record<string, number[]> = {};
		for (const day of days) {
			const now = await held(day);
			out[day] = now.map((inr, at) => Math.round((inr - (before.get(day)?.[at] ?? 0)) * 100) / 100);
		}
		return out;
	};
	const vouchers = () => JournalVoucherModel.distinct('_id');
	/** The days of the entries a kind of document made since. */
	const daysOf = async (type: string, before: unknown[]) =>
		(await JournalVoucherModel.find({ _id: { $nin: before }, 'source.type': type }).lean())
			.map(({ date }) => date)
			.sort();

	it('is an advance until the goods come, and leaves ₹22,000 owed from that day', async () => {
		const days = [PAID, EVE, CAME, TODAY];
		const moved = await moves(days, async () => pay((await goods(await supplier())).id, PAID));
		expect(moved).toEqual({
			[PAID]: [0, 20_000, -20_000],
			[EVE]: [0, 20_000, -20_000],
			[CAME]: [-22_000, 0, -20_000],
			[TODAY]: [-22_000, 0, -20_000],
		});
		// The list of what suppliers are owed comes to what the books say, on each of those days.
		for (const day of days) {
			const { totals } = await service(app, BooksReportsService).ageing('suppliers', { asAt: day });
			expect(totals.total / 100, day).toBe(0 - ((await held(day))[0] ?? 0));
		}
	});

	it('reversed, gives both entries back: the supplier is owed the whole bill again', async () => {
		const { id } = await goods(await supplier());
		const moved = await moves([PAID, CAME, TODAY], async () => {
			await pay(id, PAID);
			const [payment] = await service(app, PurchaseEntriesController).payments(id);
			await service(app, PurchaseEntriesService).reversePayment(id, payment?.id ?? '', 'Entered twice', OWNER_ID);
		});
		// On the days before it was reversed the books keep what stood then.
		expect(moved).toEqual({
			[PAID]: [0, 20_000, -20_000],
			[CAME]: [20_000, 0, -20_000],
			[TODAY]: [0, 0, 0],
		});
	});

	it('posted before this rule keeps its one entry, and reversed turns round that entry’s own lines', async () => {
		const { id } = await goods(await supplier());
		const had = await vouchers();
		const ledger = service(app, LedgerService);
		const read = ledger.voucherByKey.bind(ledger);
		const days = [PAID, EVE, CAME, TODAY];
		const paid = await moves(days, async () => {
			// As it was posted then: against the supplier on the day the money left, whatever day the bill's entry has.
			const older = vi.spyOn(ledger, 'voucherByKey').mockImplementation(async (asked, context) => {
				const found = await read(asked, context);
				return found && asked === `purchaseEntry:${id}` ? { ...found, date: PAID } : found;
			});
			await pay(id, PAID);
			older.mockRestore();
			// "Post what is missing" finds nothing missing on it.
			await service(app, BooksCatchUpService).run(owner);
		});
		expect(paid).toEqual(Object.fromEntries(days.map((day) => [day, [20_000, 0, -20_000]])));
		expect(await daysOf('supplierPayment', had)).toEqual([PAID]);

		const [payment] = await service(app, PurchaseEntriesController).payments(id);
		const back = await moves(days, () =>
			service(app, PurchaseEntriesService).reversePayment(id, payment?.id ?? '', 'Entered twice', OWNER_ID),
		);
		// The same two lines the other way round, today; the advances ledger is never touched.
		expect(back).toEqual({
			[PAID]: [0, 0, 0],
			[EVE]: [0, 0, 0],
			[CAME]: [0, 0, 0],
			[TODAY]: [-20_000, 0, 20_000],
		});
		expect(await daysOf('supplierPayment', had)).toEqual([PAID, TODAY]);
	});

	it('is one payment with one pair of entries when an expense bill’s is sent twice at once', async () => {
		const billed = await shop.bill(await supplier(), 20_000, CAME);
		const had = await vouchers();
		const moved = await moves([EVE, CAME], async () => {
			const runs = await raceAtOnce(2, () =>
				shop.payBill(billed.id, 10_000, PAID, { paidFromLedgerId: shop.bankId }),
			);
			expect(runs.filter((run) => run.ok)).toHaveLength(1);
		});
		expect(moved).toEqual({ [EVE]: [0, 10_000, -10_000], [CAME]: [10_000, 0, -10_000] });
		expect(await daysOf('paymentVoucher', had)).toEqual([PAID, CAME]);
		// ₹23,600 with GST, less the one payment; its voucher cancelled takes both entries back.
		expect(await shop.left(billed.id)).toBe(13_600);
		const { paymentVouchers } = await shop.billNow(billed.id);
		const back = await moves([TODAY], () =>
			service(app, PaymentVouchersController).cancel(
				paymentVouchers.at(-1)?.id ?? '',
				PaymentVoucherCancel.parse({ reason: 'Entered on the wrong bill' }),
				owner,
			),
		);
		expect(back).toEqual({ [TODAY]: [-10_000, 0, 10_000] });
		expect(await shop.left(billed.id)).toBe(23_600);
	});

	it('is asked for an open day when its month is shut, and is still set against the bill on the bill’s day', async () => {
		const { id } = await goods(await supplier());
		await service(app, LedgerService).lockPeriods(
			PeriodLockWrite.parse({
				months: ['2026-10'],
				parts: ['purchases'],
				state: 'locked',
				reason: 'October closed',
			}),
			owner,
		);
		const had = await vouchers();
		expect(await refusal(pay(id, PAID))).toContain('period_locked');
		expect(await vouchers()).toHaveLength(had.length);
		const moved = await moves([PAID, '2026-11-01', CAME], () => pay(id, PAID, { bookOn: '2026-11-01' }));
		expect(moved).toEqual({
			[PAID]: [0, 0, 0],
			'2026-11-01': [0, 20_000, -20_000],
			[CAME]: [20_000, 0, -20_000],
		});
		expect(await daysOf('supplierPayment', had)).toEqual(['2026-11-01', CAME]);
	});
});
