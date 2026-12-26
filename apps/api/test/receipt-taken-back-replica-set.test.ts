import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	MongoAdminOrderRepository,
	MongoLocationRepository,
	MongoOrderPaymentRepository,
	MongoTransactionManager,
} from '@saha-textile/adapters-db-mongo';
import {
	BookPart,
	BusinessReceiptWrite,
	LocationWrite,
	ManualPaymentWrite,
	Order,
	PeriodLockWrite,
	PriceAdjustmentWrite,
	ReceiptBounced,
	type JournalVoucher,
} from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { AdminOrdersService } from '../src/admin-orders/admin-orders.service';
import { BusinessReceiptsService } from '../src/admin-orders/business-receipts.service';
import { ReceiptUndoService } from '../src/admin-orders/receipt-undo.service';
import { InvoicesService } from '../src/invoicing/invoices.service';
import { BooksCatchUpService } from '../src/ledger/books-catch-up';
import { BooksPostingService } from '../src/ledger/books-posting';
import { LedgerService } from '../src/ledger/ledger.service';
import { LocationsService } from '../src/locations/locations.service';
import { ReturnsService } from '../src/returns/returns.service';
import { bootOn, canRun, key, OWNER_ID, owner, refusal, rs, service, shutDown } from './accuracy/boot';
import { ACTOR, TwoAccounts } from './accuracy/two-accounts';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('ord_problem_', 'ord_request_problem_', 'ord_close_problem_', 'ord_rupees_problem_', 'undo_problem_');

/**
 * A payment on an order taken back, before and after its tax invoice, on the whole API and a real database. Each case is
 * worked out by hand first and stands beside its figures: what Customer advances holds, what Customers (the debtors'
 * ledger) owes, and what the order asks for. The trial balance comes to nothing after every step (`TwoAccounts.trial`),
 * and a business's account, statement and ageing agree with the ledger (`TwoAccounts.agree`).
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_receipt_taken_back_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/receipt-taken-back-replica-set.test.ts
 */
const DATABASE = 'saha_textile_receipt_taken_back_test';
const FAR = '2099-12-31';
const address = {
	fullName: 'Priya Sharma',
	line1: '10 Sample Street',
	city: 'Kolkata',
	state: 'West Bengal',
	stateCode: '19',
	postalCode: '700016',
	country: 'IN',
};

describe.skipIf(!canRun())('a payment on an order taken back', { timeout: 90_000 }, () => {
	let app: NestFastifyApplication;
	let shop: TwoAccounts;
	let second = '';
	const orders = new MongoAdminOrderRepository();
	const payments = new MongoOrderPaymentRepository();

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		vi.useFakeTimers({ toFake: ['Date'] });
		shop = new TwoAccounts(app);
		await shop.setUp('2026-04-01', '2026-11-10');
		const first = (await new MongoLocationRepository().list()).find((row) => row.id === shop.storeId);
		second = (
			await service(app, LocationsService).create(
				LocationWrite.parse({
					name: 'Second store',
					shortCode: 'TWO',
					warehouse: true,
					store: true,
					address: '4 Gariahat Road',
					pin: '700019',
					stateCode: '19',
					city: 'Kolkata',
					gstRegistrationId: first?.gstRegistrationId,
				}),
				OWNER_ID,
			)
		).id;
	}, 240_000);
	afterAll(async () => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		await shutDown(app);
	});

	const order = async (id: string) => (await orders.findById(id)) as Order;
	const due = async (id: string) => (await order(id)).balance?.dueINR;
	/** An order of a shopper, one line for each price (GST inside), packed and ready for its invoice. */
	const placed = async (id: string, prices: readonly number[], places: readonly string[] = []) => {
		const total = prices.reduce((sum, price) => sum + price, 0);
		await orders.create(
			Order.parse({
				id,
				orderNumber: `ST-${id}`,
				currency: 'INR',
				lines: prices.map((price, index) => ({
					lineId: `${id}_${index}`,
					productId: 'p_1',
					variationId: 'v_1',
					title: { en: 'Tant Saree' },
					sku: 'ST-1',
					quantity: 1,
					unitPriceINR: price,
					unitPricePaid: price,
					lineTotalINR: price,
					lineTotalPaid: price,
					held: true,
					fromLocationId: places[index] ?? shop.storeId,
					tax: { hsn: '520852' },
				})),
				subtotalINR: total,
				subtotalPaid: total,
				totalINR: total,
				totalPaid: total,
				wholeRupees: true,
				status: 'packed',
				paymentStatus: 'unpaid',
				channel: 'admin',
				shipsFromLocationId: shop.storeId,
				buyer: { kind: 'person', customerId: 'cus_1', name: 'Priya Sharma' },
				addresses: { billing: address, delivery: address },
				createdAt: new Date().toISOString(),
			}),
			null,
		);
	};
	const pay = async (id: string, amountINR: number, receivedOn: string) => {
		shop.minute();
		await service(app, AdminOrdersService).recordPayment(
			id,
			ManualPaymentWrite.parse({
				method: 'bankTransfer',
				amountINR,
				reference: `CHQ ${key().slice(0, 8)}`,
				receivedOn,
				revision: (await order(id)).revision,
			}),
			ACTOR,
		);
		return (await payments.listByOrder(id)).at(-1)?.id as string;
	};
	/** A tax invoice for some of an order's lines, from one place, as its stock-out note makes it. */
	const invoice = async (id: string, lines: readonly number[], locationId = shop.storeId) => {
		shop.minute();
		const at = await order(id);
		return new MongoTransactionManager().withTransaction((context) =>
			service(app, InvoicesService).issueFromNote(
				at,
				{ locationId, quantities: new Map(lines.map((index) => [`${id}_${index}`, 1])) },
				OWNER_ID,
				new Date().toISOString(),
				context,
			),
		);
	};
	const undo = () => service(app, ReceiptUndoService);
	const bounce = (id: string, paymentId: string, returnedOn: string, bookOn: string | null = null) => {
		shop.minute();
		return undo().paymentBounced(
			id,
			paymentId,
			ReceiptBounced.parse({ returnedOn, reason: 'Funds insufficient', bookOn }),
			owner,
			ACTOR,
		);
	};
	/** Customer advances (what we hold) and Customers (what is owed), in rupees, at the end of a day. */
	const books = async (day = FAR) => {
		const trial = await shop.trial(day);
		return [(0 - (trial['customer_advances'] ?? 0)) / 100, (trial['debtors_control'] ?? 0) / 100] as const;
	};
	/** What a case adds to the two ledgers, whatever the cases before it left there. */
	const since = async () => {
		const [advances, owed] = await books();
		return async (day = FAR) => {
			const now = await books(day);
			return [now[0] - advances, now[1] - owed].map((inr) => Math.round(inr * 100) / 100);
		};
	};
	const owedEntries = async (paymentId: string) =>
		(await service(app, LedgerService).vouchersOfSource('orderPayment', paymentId)).filter((voucher) =>
			voucher.idempotencyKey?.includes(':owed:'),
		);

	it('before the invoice: nothing is held and nothing is owed yet', async () => {
		shop.today('2026-11-10');
		const now = await since();
		await placed('before', [10_500]);
		const cheque = await pay('before', 10_500, '2026-11-10');
		expect(await now()).toEqual([10_500, 0]);
		await bounce('before', cheque, '2026-11-10');
		expect([await now(), await due('before')]).toEqual([[0, 0], 10_500]);
		expect(await owedEntries(cheque)).toEqual([]);
	});

	it('after the invoice, in the next month: the invoice is owed again on Customers from the day it is returned', async () => {
		shop.today('2026-11-10');
		const now = await since();
		await placed('after', [10_500]);
		const cheque = await pay('after', 10_500, '2026-11-10');
		const made = await invoice('after', [0]);
		expect([await now(), await due('after')]).toEqual([[0, 0], 0]);
		shop.today('2026-12-02');
		await bounce('after', cheque, '2026-12-02');
		expect([await now(), await due('after')]).toEqual([[0, 10_500], 10_500]);
		// November keeps what November held.
		expect(await now('2026-11-30')).toEqual([0, 0]);
		const [entry, more] = await owedEntries(cheque);
		expect(more).toBeUndefined();
		expect(entry).toMatchObject({
			kind: 'document',
			date: '2026-12-02',
			narration: `Owed again on order ST-after, tax invoice ${made.number}: a payment on it was taken back`,
			source: { type: 'orderPayment', id: cheque },
		});
		expect(entry?.lines.every((line) => line.locationId === shop.storeId)).toBe(true);
		// Paid again: the invoice is cleared on Customers, and a second bounce owes it again, once.
		const again = await pay('after', 10_500, '2026-12-02');
		expect([await now(), await due('after')]).toEqual([[0, 0], 0]);
		await bounce('after', again, '2026-12-02');
		expect([await now(), await due('after')]).toEqual([[0, 10_500], 10_500]);
		expect(await owedEntries(again)).toEqual([]);
	});

	it('entered wrongly, or for a wrong amount: the same, and the right amount typed after it clears the invoice', async () => {
		shop.today('2026-12-02');
		const now = await since();
		await placed('wrong', [10_500]);
		const typed = await pay('wrong', 10_500, '2026-12-02');
		await invoice('wrong', [0]);
		shop.minute();
		await undo().paymentEnteredWrongly('wrong', typed, { reason: 'It was ₹10,050' }, owner, ACTOR);
		expect([await now(), await due('wrong')]).toEqual([[0, 10_500], 10_500]);
		await pay('wrong', 10_050, '2026-12-02');
		expect([await now(), await due('wrong')]).toEqual([[0, 450], 450]);
	});

	it('returned by the bank before the invoice, entered after it: owed from the invoice’s day', async () => {
		shop.today('2026-12-10');
		const now = await since();
		await placed('earlier', [10_500]);
		const cheque = await pay('earlier', 10_500, '2026-12-10');
		shop.today('2026-12-15');
		await invoice('earlier', [0]);
		shop.today('2026-12-17');
		await bounce('earlier', cheque, '2026-12-12');
		expect(await now('2026-12-11')).toEqual([10_500, 0]);
		expect(await now('2026-12-12')).toEqual([0, 0]);
		expect(await now('2026-12-15')).toEqual([0, 10_500]);
		expect([await now(), await due('earlier')]).toEqual([[0, 10_500], 10_500]);
	});

	it('after a part delivery: what is invoiced is owed, the rest when it is invoiced', async () => {
		shop.today('2026-12-17');
		const now = await since();
		await placed('part', [6_000, 4_500]);
		const cheque = await pay('part', 10_500, '2026-12-17');
		await invoice('part', [0]);
		expect(await now()).toEqual([4_500, 0]);
		await bounce('part', cheque, '2026-12-17');
		expect([await now(), await due('part')]).toEqual([[0, 6_000], 10_500]);
		await invoice('part', [1]);
		expect(await now()).toEqual([0, 10_500]);
		await pay('part', 10_500, '2026-12-17');
		expect([await now(), await due('part')]).toEqual([[0, 0], 0]);
	});

	it('one of two payments: the other still pays its part', async () => {
		shop.today('2026-12-17');
		const now = await since();
		await placed('two', [10_500]);
		const first = await pay('two', 5_000, '2026-12-17');
		await pay('two', 5_500, '2026-12-17');
		await invoice('two', [0]);
		await bounce('two', first, '2026-12-17');
		expect([await now(), await due('two')]).toEqual([[0, 5_000], 5_000]);
	});

	it('invoiced from two shops: each shop’s invoice is owed at its own shop', async () => {
		shop.today('2026-12-17');
		const now = await since();
		await placed('shops', [6_000, 4_500], [shop.storeId, second]);
		const cheque = await pay('shops', 10_500, '2026-12-17');
		await invoice('shops', [0]);
		await invoice('shops', [1], second);
		await bounce('shops', cheque, '2026-12-17');
		expect([await now(), await due('shops')]).toEqual([[0, 10_500], 10_500]);
		const [entry] = (await owedEntries(cheque)) as [JournalVoucher];
		const debtors = entry.lines.filter((line) => line.debitPaise > 0);
		expect(Object.fromEntries(debtors.map((line) => [line.locationId, line.debitPaise]))).toEqual({
			// The money came to the first shop, so its advance is short of its own invoice only.
			[shop.storeId]: rs(6_000),
			[second]: rs(4_500),
		});
	});

	it('with a round off: to the paisa of what the invoice asks', async () => {
		shop.today('2026-12-17');
		const now = await since();
		await placed('round', [1_049.6]);
		const cheque = await pay('round', 1_050, '2026-12-17');
		const made = await invoice('round', [0]);
		await bounce('round', cheque, '2026-12-17');
		expect(made.roundOffINR).not.toBe(0);
		expect((await now())[1]).toBe(made.totalINR);
		expect(await due('round')).toBe(made.totalINR);
	});

	it('after a credit note: what is left of the invoice is owed', async () => {
		shop.today('2026-12-17');
		const now = await since();
		await placed('credited', [10_500]);
		const cheque = await pay('credited', 10_500, '2026-12-17');
		await invoice('credited', [0]);
		const returns = service(app, ReturnsService);
		shop.minute();
		const draft = await returns.priceAdjustment(
			'credited',
			PriceAdjustmentWrite.parse({
				lines: [{ lineId: 'credited_0', lowerByINR: 2_100 }],
				reason: 'Agreed lower',
				refundTo: 'original_payment',
			}),
			OWNER_ID,
		);
		await returns.issue(draft.id, draft.version, OWNER_ID);
		const [advances, owed] = await now();
		expect([advances, owed]).toEqual([0, -2_100]);
		await bounce('credited', cheque, '2026-12-17');
		expect([await now(), await due('credited')]).toEqual([[0, 8_400], 8_400]);
	});

	it('in a month closed since: booked on the first open day the person accepts, once', async () => {
		shop.today('2026-12-20');
		const now = await since();
		await placed('closed', [10_500]);
		const cheque = await pay('closed', 10_500, '2026-12-20');
		await invoice('closed', [0]);
		shop.today('2027-01-05');
		await service(app, LedgerService).lockPeriods(
			PeriodLockWrite.parse({
				months: ['2026-12'],
				parts: [...BookPart.options],
				state: 'locked',
				reason: 'December is done',
			}),
			owner,
		);
		const december = await books('2026-12-31');
		expect(await refusal(bounce('closed', cheque, '2026-12-28'))).toContain('period_locked');
		expect([await now(), await due('closed')]).toEqual([[0, 0], 0]);
		await bounce('closed', cheque, '2026-12-28', '2027-01-01');
		expect(await books('2026-12-31')).toEqual(december);
		expect([await now('2027-01-01'), await due('closed')]).toEqual([[0, 10_500], 10_500]);
	});

	it('after the year is closed: owed in the new year, the closed one unchanged', async () => {
		shop.today('2027-03-30');
		const now = await since();
		await placed('year', [10_500]);
		const cheque = await pay('year', 10_500, '2027-03-30');
		await invoice('year', [0]);
		shop.today('2027-04-06');
		await service(app, LedgerService).lockPeriods(
			PeriodLockWrite.parse({
				months: ['2027-01', '2027-02', '2027-03'],
				parts: [...BookPart.options],
				state: 'locked',
				reason: 'The year is closed',
			}),
			owner,
		);
		const march = await books('2027-03-31');
		await bounce('year', cheque, '2027-04-05');
		expect(await books('2027-03-31')).toEqual(march);
		expect([await now(), await due('year')]).toEqual([[0, 10_500], 10_500]);
	});

	it.each(['race', 'race2', 'race3'])('pressed twice, or by two copies at once: owed once (%s)', async (id) => {
		shop.today('2027-04-06');
		const now = await since();
		await placed(id, [10_500]);
		const cheque = await pay(id, 10_500, '2027-04-06');
		await invoice(id, [0]);
		const results = await raceAtOnce(2, () => bounce(id, cheque, '2027-04-06'));
		expect(results.map((one: { ok: boolean; error?: unknown }) => one.error ?? 'made')).toEqual(['made', 'made']);
		await bounce(id, cheque, '2027-04-06');
		expect([await now(), await due(id)]).toEqual([[0, 10_500], 10_500]);
		expect(await owedEntries(cheque)).toHaveLength(1);
	});

	it.each([
		['bounced', 'entered wrongly', 'receipt_already_bounced'],
		['entered wrongly', 'bounced', 'receipt_already_reversed'],
	])('%s, and at the same moment as %s: the second is told, and it is owed once', async (way, _other, said) => {
		shop.today('2027-04-06');
		const now = await since();
		const id = `ways_${way.slice(0, 3)}`;
		await placed(id, [10_500]);
		const cheque = await pay(id, 10_500, '2027-04-06');
		await invoice(id, [0]);
		const bounced = () => bounce(id, cheque, '2027-04-06');
		const wrongly = () => undo().paymentEnteredWrongly(id, cheque, { reason: 'Another order’s' }, owner, ACTOR);
		const [first, then] = way === 'bounced' ? [bounced, wrongly] : [wrongly, bounced];
		// The first is held once its entries are written, long enough for the second to meet them.
		const posting = service(app, BooksPostingService);
		const owedAgain = posting.owedAgain.bind(posting);
		const written = new Promise<void>((reached) => {
			vi.spyOn(posting, 'owedAgain').mockImplementationOnce(async (...args) => {
				const posted = await owedAgain(...args);
				reached();
				await new Promise((resolve) => setTimeout(resolve, 500));
				return posted;
			});
		});
		const undoing = first();
		await written;
		expect(await refusal(then())).toBe(said);
		await undoing;
		expect([await now(), await due(id)]).toEqual([[0, 10_500], 10_500]);
		expect(await owedEntries(cheque)).toHaveLength(1);
	});

	it('a business on account: its account, statement and ageing say what the ledger says', async () => {
		const everyone: string[] = [];
		const [, before] = await books();
		const biz = await shop.business({}, null);
		everyone.push(biz);
		const agree = async () => {
			const trial = await shop.trial('2027-04-06');
			const owes = await shop.businesses.receivableINR(biz);
			expect((trial['debtors_control'] ?? 0) - rs(before)).toBe(rs(owes));
			const query = { page: 1, pageSize: 200, side: 'receivable' } as const;
			expect((await shop.businesses.statement(biz, query)).closingINR).toBe(owes);
			return owes;
		};
		// Paid by cheque before the invoice, bounced after it.
		await shop.order('account', biz, 10_500, false);
		const cheque = await pay('account', 10_500, '2027-04-06');
		await shop.invoice('account');
		expect([await agree(), await due('account')]).toEqual([0, 0]);
		await bounce('account', cheque, '2027-04-06');
		expect([await agree(), await due('account')]).toEqual([10_500, 10_500]);
		// A receipt on the account with TDS: the money goes back, the TDS stands.
		shop.minute();
		const receipt = await service(app, BusinessReceiptsService).record(
			biz,
			BusinessReceiptWrite.parse({
				amountINR: 10_490,
				method: 'bankTransfer',
				reference: 'Cheque 001122',
				receivedOn: '2027-04-06',
				tdsDeducted: { amountINR: 10, section: '194Q' },
			}),
			ACTOR,
		);
		expect([await agree(), await due('account')]).toEqual([0, 0]);
		shop.minute();
		await undo().receiptBounced(
			biz,
			receipt.documentId,
			ReceiptBounced.parse({ returnedOn: '2027-04-06', reason: 'Funds insufficient' }),
			owner,
			ACTOR,
		);
		expect([await agree(), await due('account')]).toEqual([10_490, 10_490]);
	});

	it('what an older bounce left on Customer advances is counted and put right by Post them, once', async () => {
		shop.today('2027-04-06');
		const now = await since();
		const catchUp = service(app, BooksCatchUpService);
		await placed('older', [10_500]);
		const cheque = await pay('older', 10_500, '2027-04-06');
		await invoice('older', [0]);
		// As a bounce was booked before: the receipt turned round and nothing more, the debt left on Customer advances.
		vi.spyOn(service(app, BooksPostingService), 'owedAgain').mockResolvedValueOnce([]);
		await bounce('older', cheque, '2027-04-06');
		expect(await now()).toEqual([-10_500, 0]);
		expect((await catchUp.summary(owner)).waiting).toMatchObject({ takenBackReceipts: 1, receipts: 0 });
		const [once, twice] = await Promise.all([catchUp.run(owner), catchUp.run(owner)]);
		expect(once.posted.takenBackReceipts + twice.posted.takenBackReceipts).toBeGreaterThanOrEqual(1);
		expect(await now()).toEqual([0, 10_500]);
		expect(await owedEntries(cheque)).toHaveLength(1);
		expect((await catchUp.summary(owner)).waiting.takenBackReceipts).toBe(0);
		await pay('older', 10_500, '2027-04-06');
		expect([await now(), await due('older')]).toEqual([[0, 0], 0]);
	});
});
