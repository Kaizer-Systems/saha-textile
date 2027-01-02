import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	DATA_MIGRATIONS,
	JournalVoucherModel,
	MongoAdminOrderRepository,
	MongoOrderPaymentRepository,
} from '@saha-textile/adapters-db-mongo';
import { ManualPaymentWrite, MoneyLandingWrite, Order, ReceiptBounced } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { AccountsTemplatesService } from '../src/accounts-templates/accounts-templates.service';
import { AdminOrdersService } from '../src/admin-orders/admin-orders.service';
import { ReceiptUndoService } from '../src/admin-orders/receipt-undo.service';
import { CompanyService } from '../src/company/company.service';
import { InvoicesService } from '../src/invoicing/invoices.service';
import { BooksCatchUpService } from '../src/ledger/books-catch-up';
import { BooksPostingService } from '../src/ledger/books-posting';
import { MoneyLandingService } from '../src/ledger/money-landing';
import { bootOn, type Books, canRun, OWNER_ID, owner, rs, service, shutDown } from './accuracy/boot';
import { oneStore } from './accuracy/one-store';

/**
 * An order's advance after its receipt is taken back (R2-06), on the real books: ₹10,500 received, taken back with
 * "Cheque bounced" or "Payment entered wrongly", then invoiced on credit. The invoice must leave the customer owing
 * ₹10,500 in Customers (the debtors' ledger). Release step 0105 names an invoice the old code posted from the money that had gone back, and
 * changes nothing.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_advance_after_bounce_test -- pnpm --filter @saha-textile/api exec vitest run test/advance-after-bounce-replica-set.test.ts
 */
const DATABASE = 'saha_textile_advance_after_bounce_test';
const DAY = '2026-11-10';
const ACTOR = { id: OWNER_ID, name: 'Owner' } as never;
const address = {
	fullName: 'Priya Sharma',
	line1: '10 Sample Street',
	city: 'Kolkata',
	state: 'West Bengal',
	stateCode: '19',
	postalCode: '700016',
	country: 'IN',
};
const step = async () => (await DATA_MIGRATIONS.find((row) => row.id.startsWith('0105'))?.up()) as string;

describe.skipIf(!canRun())('an order’s advance once its receipt is taken back', () => {
	let app: NestFastifyApplication;
	let books: Books;
	let storeId = '';
	const orders = new MongoAdminOrderRepository();

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date(`${DAY}T06:00:00.000Z`));
		const made = await oneStore(app, '2026-04-01');
		({ books, storeId } = made);
		await service(app, CompanyService).saveFeatures({ tax_invoices: true }, OWNER_ID, true, null);
		await service(app, MoneyLandingService).save(
			MoneyLandingWrite.parse({ receivedByBank: made.bankId, expectedUpdatedAt: null }),
			OWNER_ID,
		);
	}, 240_000);
	afterAll(async () => {
		vi.useRealTimers();
		await shutDown(app);
	});

	const minute = () => vi.setSystemTime(new Date(Date.now() + 60_000));
	/** An order of one ₹10,500 saree, packed and ready for its invoice. */
	const placed = async (id: string) => {
		await orders.create(
			Order.parse({
				id,
				orderNumber: `ST-${id}`,
				currency: 'INR',
				lines: [
					{
						lineId: `${id}_1`,
						productId: 'p_1',
						variationId: 'v_1',
						title: { en: 'Tant Saree' },
						sku: 'ST-1',
						quantity: 1,
						unitPriceINR: 10_500,
						unitPricePaid: 10_500,
						lineTotalINR: 10_500,
						lineTotalPaid: 10_500,
						held: true,
						fromLocationId: storeId,
						tax: { hsn: '520852' },
					},
				],
				subtotalINR: 10_500,
				subtotalPaid: 10_500,
				totalINR: 10_500,
				totalPaid: 10_500,
				status: 'packed',
				paymentStatus: 'unpaid',
				channel: 'admin',
				shipsFromLocationId: storeId,
				buyer: { kind: 'person', customerId: 'cus_1', name: 'Priya Sharma' },
				addresses: { billing: address, delivery: address },
				createdAt: `${DAY}T05:00:00.000Z`,
			}),
			null,
		);
	};
	const pay = async (id: string) => {
		minute();
		const order = (await orders.findById(id)) as Order;
		await service(app, AdminOrdersService).recordPayment(
			id,
			ManualPaymentWrite.parse({
				method: 'bankTransfer',
				amountINR: 10_500,
				reference: `CHQ ${id}`,
				receivedOn: DAY,
				revision: order.revision,
			}),
			ACTOR,
		);
	};
	const paymentId = async (id: string) =>
		(await new MongoOrderPaymentRepository().listByOrder(id)).at(-1)?.id as string;
	const invoice = async (id: string) => {
		minute();
		return service(app, InvoicesService).issueBeforeDispatch((await orders.findById(id)) as Order, OWNER_ID);
	};
	const held = (id: string) => service(app, BooksPostingService).advanceHeldINR(id);
	const owed = async () => {
		const trial = await books.trial(DAY);
		return [trial['Customer advances'] ?? 0, trial['Customers'] ?? 0];
	};

	it('leaves the customer owing the invoice after a bounced cheque, and the next receipt clears it', async () => {
		await placed('bounced');
		await pay('bounced');
		expect([await held('bounced'), await owed()]).toEqual([10_500, [rs(-10_500), 0]]);
		minute();
		await service(app, ReceiptUndoService).paymentBounced(
			'bounced',
			await paymentId('bounced'),
			ReceiptBounced.parse({ returnedOn: DAY, reason: 'Funds insufficient' }),
			owner,
			ACTOR,
		);
		expect([await held('bounced'), await owed()]).toEqual([0, [0, 0]]);
		await invoice('bounced');
		expect(await owed()).toEqual([0, rs(10_500)]);
		await pay('bounced');
		expect(await owed()).toEqual([0, 0]);
		expect(await step()).toBe(
			'no invoice, debit note or receipt used an advance whose receipt had been taken back',
		);
	});

	it('and after a payment entered wrongly', async () => {
		await placed('wrong');
		await pay('wrong');
		minute();
		await service(app, ReceiptUndoService).paymentEnteredWrongly(
			'wrong',
			await paymentId('wrong'),
			{ reason: 'Typed on the wrong order' },
			owner,
			ACTOR,
		);
		expect(await held('wrong')).toBe(0);
		await invoice('wrong');
		expect(await owed()).toEqual([0, rs(10_500)]);
	});

	it('names an invoice the old code posted from money that had gone back, and changes nothing', async () => {
		// What was posted before the fix: the debt on Customer advances instead of Customers.
		const [made] = await service(app, InvoicesService).listForOrder('wrong');
		const lines = (await JournalVoucherModel.findOne({ idempotencyKey: `taxInvoice:${made?.id}` }).lean())
			?.lines as { ledgerId: string }[];
		await JournalVoucherModel.updateOne(
			{ idempotencyKey: `taxInvoice:${made?.id}` },
			{
				$set: {
					lines: lines.map((line) =>
						line.ledgerId === books.ledgerId('Customers')
							? { ...line, ledgerId: books.ledgerId('Customer advances') }
							: line,
					),
				},
			},
		);
		const before = await JournalVoucherModel.find().sort({ _id: 1 }).lean();
		const said = await step();
		expect(said).toContain('order ST-wrong: ');
		expect(said).toContain('by ₹10500.00; Customer advances is short by ₹10500.00 for it now');
		expect(said).not.toContain('ST-bounced');
		expect(await step()).toBe(said);
		expect(await JournalVoucherModel.find().sort({ _id: 1 }).lean()).toEqual(before);
	});

	it('owes the invoice again on Customers when its cheque bounces after it', async () => {
		const [advances, debtors] = await owed();
		await placed('later');
		await pay('later');
		await invoice('later');
		minute();
		await service(app, ReceiptUndoService).paymentBounced(
			'later',
			await paymentId('later'),
			ReceiptBounced.parse({ returnedOn: DAY, reason: 'Funds insufficient' }),
			owner,
			ACTOR,
		);
		expect(await owed()).toEqual([advances, (debtors as number) + rs(10_500)]);
		await pay('later');
		expect(await owed()).toEqual([advances, debtors]);
	});

	/**
	 * "Post them" and an undo at the same moment, on a payment of ₹10,500 the books never took. Whichever is first, the
	 * bank ends with nothing of it and the order is owed ₹10,500 again: on Customers when its invoice was made, and
	 * nowhere yet when it was not.
	 */
	describe('taken back while "Post them" posts it', () => {
		const post = () => service(app, BooksCatchUpService).run(owner);
		const money = async () => {
			const trial = await books.trial(DAY);
			return ['HDFC current account', 'Customer advances', 'Customers'].map((name) => (trial[name] ?? 0) / 100);
		};
		/** Received while the books took nothing, as before they were set up. */
		const paidUnposted = async (id: string) => {
			await placed(id);
			const setUp = vi.spyOn(service(app, AccountsTemplatesService), 'booksSetUp').mockResolvedValue(false);
			await pay(id);
			setUp.mockRestore();
			return paymentId(id);
		};
		const together = async (undo: () => Promise<unknown>) => {
			const results = await raceAtOnce<unknown>(2, (copy) => (copy ? undo() : post()));
			expect(results.filter((one) => !one.ok)).toEqual([]);
		};
		const moved = async (before: number[]) => (await money()).map((inr, at) => inr - (before[at] as number));
		const due = async (id: string) => (await orders.findById(id))?.balance?.dueINR;

		it.each(['bounce1', 'bounce2', 'bounce3'])('a cheque that bounces after its invoice (%s)', async (id) => {
			await post();
			const before = await money();
			const payment = await paidUnposted(id);
			await invoice(id);
			await together(() =>
				service(app, ReceiptUndoService).paymentBounced(
					id,
					payment,
					ReceiptBounced.parse({ returnedOn: DAY, reason: 'Funds insufficient' }),
					owner,
					ACTOR,
				),
			);
			expect([await moved(before), await due(id)]).toEqual([[0, 0, 10_500], 10_500]);
			expect((await post()).posted).toMatchObject({ receipts: 0, takenBackReceipts: 0 });
			expect(await moved(before)).toEqual([0, 0, 10_500]);
		});

		it.each(['wrong1', 'wrong2', 'wrong3'])('a payment entered wrongly, with no invoice yet (%s)', async (id) => {
			await post();
			const before = await money();
			const payment = await paidUnposted(id);
			await together(() =>
				service(app, ReceiptUndoService).paymentEnteredWrongly(
					id,
					payment,
					{ reason: 'Typed on the wrong order' },
					owner,
					ACTOR,
				),
			);
			expect([await moved(before), await due(id)]).toEqual([[0, 0, 0], 10_500]);
			expect((await post()).posted).toMatchObject({ receipts: 0, takenBackReceipts: 0 });
			expect(await moved(before)).toEqual([0, 0, 0]);
		});

		it('an undo asked for a day before the payment’s own entry is dated with that entry', async () => {
			const before = await money();
			await placed('early');
			await pay('early');
			expect(
				await service(app, ReceiptUndoService).paymentEnteredWrongly(
					'early',
					await paymentId('early'),
					{ reason: 'Typed on the wrong order', on: '2026-11-09' },
					owner,
					ACTOR,
				),
			).toMatchObject({ on: '2026-11-09', bookedOn: DAY });
			expect(await moved(before)).toEqual([0, 0, 0]);
		});

		it('pressed twice at once on one that stands: posted once, and counted once', async () => {
			await post();
			const before = await money();
			await paidUnposted('stands');
			const runs = await Promise.all([post(), post()]);
			expect(runs.map((one) => one.posted.receipts).reduce((a, b) => a + b)).toBe(1);
			expect(await moved(before)).toEqual([10_500, -10_500, 0]);
		});
	});
});
