import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	CustomerModel,
	CustomerWalletModel,
	MongoOrderPaymentRepository,
	MongoPaymentDisputeRepository,
	MongoTransactionManager,
	MongoWalletRepository,
	PaymentDisputeModel,
	WalletEntryModel,
} from '@saha-textile/adapters-db-mongo';
import {
	CancelAndRefundWrite,
	type CreditNote,
	CreditNoteRefundUndoWrite,
	CreditNoteRefundWrite,
	Order,
	OrderPayment,
	PaymentDispute,
	PaymentDisputeCloseWrite,
	PaymentDisputeConfirmWrite,
	PaymentDisputeDiscardWrite,
	PaypalRefundWrite,
	PriceAdjustmentWrite,
} from '@saha-textile/contracts';
import type { TransactionContext } from '@saha-textile/core-domain';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { PaymentDisputesService } from '../src/disputes/payment-disputes.service';
import { CustomerMoneyService } from '../src/reports/customer-money.service';
import { PaypalRefundsService } from '../src/returns/paypal-refunds.service';
import { RefundVouchersService } from '../src/returns/refund-vouchers.service';
import { CreditNotesController, ReturnsController } from '../src/returns/returns.controller';
import { ShopPaymentsService } from '../src/shop-checkout/shop-payments.service';
import { WalletService } from '../src/wallet/wallet.service';
import { bootOn, canRun, owner, OWNER_ID, refusal, service, shutDown } from './accuracy/boot';
import { meanwhile } from './accuracy/meanwhile';
import { ACTOR, TwoAccounts } from './accuracy/two-accounts';

/**
 * What an open payment dispute holds in the customer's wallet, on the whole API and the replica set: the money of the
 * disputed payment that is still in the wallet, from the draft until the case closes, whichever way a refund came in and
 * whenever it was made.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_dispute_wallet_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/dispute-wallet-hold-replica-set.test.ts
 */
const DATABASE = 'saha_textile_dispute_wallet_test';
const START = '2026-04-01';
const TODAY = '2026-11-20';
const ASKED = { how: 'phone', words: 'Keep it in my wallet' } as const;

describe.skipIf(!canRun())('the wallet money of a disputed payment', { timeout: 120_000 }, () => {
	let app: NestFastifyApplication;
	let shop: TwoAccounts;
	let made = 0;
	/** The order of the case under test, and its customer: each case has its own. */
	let id = '';
	let customerId = '';
	const at = <T>(type: abstract new (...args: never[]) => T): T => service(app, type);
	const wallets = new MongoWalletRepository();
	const payments = new MongoOrderPaymentRepository();
	const disputes = () => at(PaymentDisputesService);

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		vi.useFakeTimers({ toFake: ['Date'] });
		shop = new TwoAccounts(app);
		await shop.setUp(START, TODAY);
	}, 240_000);
	beforeEach(async () => {
		made += 1;
		id = `ord_${made}`;
		customerId = `cus_${made}`;
		await CustomerModel.create({
			_id: customerId,
			email: `priya${made}@example.test`,
			displayName: 'Priya Sharma',
			status: 'active',
		} as never);
	});
	afterEach(() => vi.restoreAllMocks());
	afterAll(async () => {
		vi.useRealTimers();
		await shutDown(app);
	});

	const address = {
		fullName: 'Priya Sharma',
		line1: '10 Sample Street',
		city: 'Kolkata',
		state: 'West Bengal',
		stateCode: '19',
		postalCode: '700016',
		country: 'IN',
	};

	/** An order of three sarees at ₹2,100 each; `held` says whether the shop's stock keeps them for it. */
	const placed = async (orderId = id, held = true) => {
		await shop.orders.create(
			Order.parse({
				id: orderId,
				orderNumber: `ST-${orderId}`,
				currency: 'INR',
				lines: [1, 2, 3].map((each) => ({
					lineId: `${orderId}_${each}`,
					productId: `p_${each}`,
					variationId: `v_${each}`,
					title: { en: 'Tant Saree' },
					sku: `ST-${each}`,
					quantity: 1,
					unitPriceINR: 2_100,
					unitPricePaid: 2_100,
					lineTotalINR: 2_100,
					lineTotalPaid: 2_100,
					held,
					fromLocationId: shop.storeId,
					tax: { hsn: '520852' },
				})),
				subtotalINR: 6_300,
				subtotalPaid: 6_300,
				totalINR: 6_300,
				totalPaid: 6_300,
				status: 'processing',
				paymentStatus: 'paid',
				channel: 'shop',
				shipsFromLocationId: shop.storeId,
				buyer: { kind: 'person', customerId, name: 'Priya Sharma' },
				addresses: { billing: address, delivery: address },
				createdAt: new Date().toISOString(),
			}),
			null,
		);
	};
	const paid = async (name: string, amountINR: number, over: Record<string, unknown>) => {
		const payment = OrderPayment.parse({
			id: `pay_${id}_${name}`,
			orderId: id,
			state: 'received',
			amountINR,
			currency: 'INR',
			amount: amountINR,
			reference: null,
			gateway: null,
			receivedOn: TODAY,
			receiptNumber: `RC/${id}/${name}`,
			recordedBy: null,
			recordedAt: `${TODAY}T06:00:00.000Z`,
			...over,
		});
		await payments.save(payment);
		return payment;
	};
	/** A PayPal payment at ₹105 to the pound. */
	const paypal = (name: string, amountINR: number) =>
		paid(name, amountINR, {
			method: 'gateway',
			currency: 'GBP',
			amount: amountINR / 105,
			reference: `CAP${id}${name}`,
			gateway: { id: 'paypal', attemptId: `att_${id}_${name}`, reference: `CAP${id}${name}`, requestId: null },
		});
	/** The order paid through PayPal alone, with its tax invoice. */
	const paidOrder = async () => {
		await placed();
		await paypal('a', 6_300);
		await shop.invoice(id);
	};

	/** A credit note for a price lowered on one of the order's sarees. */
	const lowered = async (line: number, lowerByINR: number): Promise<CreditNote> => {
		const note = await at(ReturnsController).priceAdjustment(
			id,
			PriceAdjustmentWrite.parse({
				lines: [{ lineId: `${id}_${line}`, lowerByINR }],
				reason: 'A pulled thread',
				refundTo: 'original_payment',
			}),
			owner,
		);
		return at(CreditNotesController).issue(note.id, { version: note.version }, owner);
	};
	const refund = (note: CreditNote, write: Record<string, unknown> = { how: 'wallet' }) =>
		at(CreditNotesController).refund(note.id, CreditNoteRefundWrite.parse(write), owner);
	const notice = (name = 'a', over: Record<string, unknown> = {}) =>
		disputes().draft({
			gateway: 'paypal',
			caseId: `PP-${id}-${name}`,
			paymentReference: `CAP${id}${name}`,
			amount: 60,
			currency: 'GBP',
			reason: 'Not received',
			kind: 'dispute',
			source: 'webhook',
			openedOn: TODAY,
			...over,
		}) as Promise<PaymentDispute>;
	const caseNow = async (disputeId: string) =>
		(await disputes().listForOrder(id)).find((each) => each.id === disputeId) as PaymentDispute;
	const confirmed = async (draft: PaymentDispute) =>
		disputes().confirm(
			draft.id,
			PaymentDisputeConfirmWrite.parse({ version: (await caseNow(draft.id)).version, heldINR: 6_300 }),
			OWNER_ID,
		);
	const closed = async (dispute: PaymentDispute, write: Record<string, unknown>) =>
		disputes().close(
			dispute.id,
			PaymentDisputeCloseWrite.parse({ version: (await caseNow(dispute.id)).version, on: TODAY, ...write }),
			OWNER_ID,
		);

	const discarded = (id_: string, version: number) =>
		disputes().discard(
			id_,
			PaymentDisputeDiscardWrite.parse({ version, reason: 'PayPal closed the case before it took money' }),
			OWNER_ID,
		);

	/** The wallet as it stands, and what each of the order's cases holds of it, the oldest first. */
	const wallet = async () => ({
		balance: await wallets.balance(customerId),
		held: await wallets.held(customerId),
		cases: (await disputes().listForOrder(id)).map((each) => each.walletHeldINR),
	});
	/** The wallet pays `rupees` of another order of the same customer, as Pay on the shop makes it. */
	const spends = async (rupees: number) => {
		const spent = `${id}_spent_${rupees}`;
		await placed(spent);
		const order = await shop.orderNow(spent);
		return () =>
			new MongoTransactionManager().withTransaction((context: TransactionContext) =>
				at(ShopPaymentsService).spendWallet(order, { takesINR: rupees, takes: rupees }, context, new Date()),
			);
	};

	describe('a refund made while the case is open', () => {
		beforeEach(paidOrder);

		it('is held as it comes in, draft or confirmed, and shown on My wallet', async () => {
			const draft = await notice();
			expect(await wallet()).toEqual({ balance: 0, held: 0, cases: [0] });
			await refund(await lowered(1, 500));
			expect(await wallet()).toEqual({ balance: 500, held: 500, cases: [500] });
			await confirmed(draft);
			await refund(await lowered(2, 200));
			expect(await wallet()).toEqual({ balance: 700, held: 700, cases: [700] });
			const view = await at(WalletService).view(customerId, { page: 1, pageSize: 20 });
			expect(view).toMatchObject({
				balanceINR: 700,
				heldINR: 700,
				holds: [{ orderNumber: `ST-${id}`, amountINR: 700 }],
			});
			expect(view.entries.map((entry) => 'from' in entry)).toEqual([false, false]);
			const spend = await spends(1);
			expect(await refusal(spend())).toBe('wallet_balance_changed');
		});

		it('is held up to the disputed amount in all, over three part refunds', async () => {
			// £10 of the £60: ₹1,050.
			await notice('a', { amount: 10 });
			await refund(await lowered(1, 500));
			await refund(await lowered(2, 500));
			expect(await wallet()).toEqual({ balance: 1_000, held: 1_000, cases: [1_000] });
			await refund(await lowered(3, 500));
			expect(await wallet()).toEqual({ balance: 1_500, held: 1_050, cases: [1_050] });
			await (
				await spends(450)
			)();
			expect(await wallet()).toEqual({ balance: 1_050, held: 1_050, cases: [1_050] });
		});

		it('is held up to what the wallet still has: money spent before the case is gone', async () => {
			await refund(await lowered(1, 500));
			await (
				await spends(400)
			)();
			await notice();
			expect(await wallet()).toEqual({ balance: 100, held: 100, cases: [100] });
			await refund(await lowered(2, 300));
			expect(await wallet()).toEqual({ balance: 400, held: 400, cases: [400] });
		});

		it('is let go when it is undone, and one spent before the case is not undone', async () => {
			await notice();
			const note = await refund(await lowered(1, 500));
			const undo = CreditNoteRefundUndoWrite.parse({ how: 'never_left', reason: 'Typed by mistake' });
			expect((await at(CreditNotesController).refundUndoChecks(note.id, {}, owner)).walletShortINR).toBe(0);
			await at(CreditNotesController).undoRefund(note.id, undo, owner);
			expect(await wallet()).toEqual({ balance: 0, held: 0, cases: [0] });
			// Refunded again: held again, once.
			const again = await refund((await at(CreditNotesController).get(note.id)) as CreditNote);
			expect(await wallet()).toEqual({ balance: 500, held: 500, cases: [500] });
			await at(CreditNotesController).undoRefund(again.id, undo, owner);
			expect(await wallet()).toEqual({ balance: 0, held: 0, cases: [0] });
		});

		it('is not undone when part of it was spent before the case, and the balance stays above nothing', async () => {
			const note = await refund(await lowered(1, 500));
			await (
				await spends(400)
			)();
			await notice();
			expect((await at(CreditNotesController).refundUndoChecks(note.id, {}, owner)).walletShortINR).toBe(400);
			const undo = CreditNoteRefundUndoWrite.parse({ how: 'never_left', reason: 'Typed by mistake' });
			expect(await refusal(at(CreditNotesController).undoRefund(note.id, undo, owner))).toBe(
				'credit_note_refund_undo_refused:wallet_short',
			);
			expect(await wallet()).toEqual({ balance: 100, held: 100, cases: [100] });
		});

		it('is let go when it was paid in PayPal instead', async () => {
			await notice();
			const note = await refund(await lowered(1, 500));
			await at(PaypalRefundsService).record(
				id,
				PaypalRefundWrite.parse({
					transactionId: '8AB12345CD678901E',
					date: TODAY,
					amount: 4.76,
					rupeesDebitedINR: 500,
					takenFrom: 'paypal_balance',
					reason: 'Settled by phone',
					against: { type: 'creditNote', id: note.id },
				}),
				OWNER_ID,
			);
			expect(await wallet()).toEqual({ balance: 0, held: 0, cases: [0] });
		});

		it('is free again once the case is won', async () => {
			const draft = await notice();
			await refund(await lowered(1, 500));
			await confirmed(draft);
			await closed(draft, { outcome: 'won', backINR: 6_300 });
			expect(await wallet()).toEqual({ balance: 500, held: 0, cases: [0] });
			await refund(await lowered(2, 200));
			expect(await wallet()).toEqual({ balance: 700, held: 0, cases: [0] });
		});

		it('is free again once the draft is discarded, and a later refund of the payment stays free', async () => {
			const draft = await notice();
			await refund(await lowered(1, 500));
			expect(await wallet()).toEqual({ balance: 500, held: 500, cases: [500] });
			// The refund changed what the case holds, so a pop-up opened before it is refused.
			expect(await refusal(discarded(draft.id, draft.version))).toBe('payment_dispute_changed');
			await discarded(draft.id, (await caseNow(draft.id)).version);
			expect(await wallet()).toEqual({ balance: 500, held: 0, cases: [0] });
			await refund(await lowered(2, 200));
			expect(await wallet()).toEqual({ balance: 700, held: 0, cases: [0] });
			// Told again by the hourly check: nothing is held. With news, the payment's money in the wallet is.
			await notice('a', { source: 'scheduled' });
			expect(await wallet()).toEqual({ balance: 700, held: 0, cases: [0] });
			await notice('a', { kind: 'chargeback' });
			expect(await wallet()).toEqual({ balance: 700, held: 700, cases: [700] });
		});

		it('is held when it lands while the draft is being discarded, and free once that is pressed again', async () => {
			const draft = await notice();
			const note = await lowered(1, 500);
			meanwhile(MongoPaymentDisputeRepository.prototype, 'get', 'after', () => refund(note));
			expect(await refusal(discarded(draft.id, draft.version))).toBe('payment_dispute_changed');
			expect(await wallet()).toEqual({ balance: 500, held: 500, cases: [500] });
			await discarded(draft.id, (await caseNow(draft.id)).version);
			expect(await wallet()).toEqual({ balance: 500, held: 0, cases: [0] });
		});

		it('goes first when the case is lost, and only the rest is owed by the customer', async () => {
			// £10 of the £60: ₹1,050.
			const draft = await notice('a', { amount: 10 });
			await confirmed(draft);
			await refund(await lowered(1, 500));
			expect(await disputes().lostPreview(draft.id, null)).toMatchObject({ walletINR: 500, receivableINR: 550 });
			const lost = await closed(draft, { outcome: 'lost' });
			expect(lost.close).toMatchObject({ owedINR: 1_050, walletINR: 500, receivableINR: 550 });
			expect(await wallet()).toEqual({ balance: 0, held: 0, cases: [0] });
		});

		it('is not lost sight of when it lands while the case is being closed', async () => {
			const draft = await notice('a', { amount: 10 });
			await confirmed(draft);
			const note = await lowered(1, 500);
			meanwhile(MongoPaymentDisputeRepository.prototype, 'get', 'after', () => refund(note));
			expect(
				await refusal(
					disputes().close(
						draft.id,
						PaymentDisputeCloseWrite.parse({ outcome: 'lost', version: 1, on: TODAY }),
						OWNER_ID,
					),
				),
			).toBe('payment_dispute_changed');
			const lost = await closed(draft, { outcome: 'lost' });
			expect(lost.close).toMatchObject({ walletINR: 500, receivableINR: 550 });
		});

		it('leaves the case as it is when a later notice names another amount', async () => {
			const draft = await notice('a', { amount: 10 });
			await refund(await lowered(1, 1_500));
			expect(await notice('a', { amount: 60 })).toMatchObject({ id: draft.id, amount: 10, walletHeldINR: 1_050 });
			expect(await disputes().listForOrder(id)).toHaveLength(1);
			expect(await wallet()).toEqual({ balance: 1_500, held: 1_050, cases: [1_050] });
		});
	});

	describe('a case from before refunds were held as they come in', () => {
		beforeEach(paidOrder);
		/** The records as they were saved then: the entries name no payment, and nothing of the refund is held. */
		const asBefore = async (disputeId: string) => {
			await WalletEntryModel.updateMany({ customerId }, { $unset: { from: 1, turn: 1 } });
			await CustomerWalletModel.updateOne({ _id: customerId }, { $set: { heldPaise: 0 }, $unset: { turns: 1 } });
			await PaymentDisputeModel.updateOne({ _id: disputeId }, { $set: { walletHeldINR: 0 } });
		};

		it('holds its refund from its confirming on', async () => {
			const draft = await notice();
			await refund(await lowered(1, 500));
			await asBefore(draft.id);
			await confirmed(draft);
			expect(await wallet()).toEqual({ balance: 500, held: 500, cases: [500] });
		});

		it('holds all its refunds from the next one on', async () => {
			const draft = await notice();
			await refund(await lowered(1, 500));
			await asBefore(draft.id);
			await refund(await lowered(2, 300));
			expect(await wallet()).toEqual({ balance: 800, held: 800, cases: [800] });
		});

		it('takes what is left of its refund first when it is lost', async () => {
			const draft = await notice('a', { amount: 10 });
			await confirmed(draft);
			await refund(await lowered(1, 500));
			await asBefore(draft.id);
			await (
				await spends(100)
			)();
			expect(await disputes().lostPreview(draft.id, null)).toMatchObject({ walletINR: 400, receivableINR: 650 });
			const lost = await closed(draft, { outcome: 'lost' });
			expect(lost.close).toMatchObject({ walletINR: 400, receivableINR: 650 });
			expect(await wallet()).toEqual({ balance: 0, held: 0, cases: [0] });
		});
	});

	describe('an order paid in two ways', () => {
		it('keeps the share of a rupee payment free, refunded before the case or after it', async () => {
			await placed();
			await paypal('a', 3_150);
			await paid('upi', 3_150, { method: 'upi', reference: 'UPI123456' });
			await shop.invoice(id);
			await refund(await lowered(1, 600), { how: 'wallet', buyerAsked: ASKED });
			await notice('a', { amount: 30 });
			expect(await wallet()).toEqual({ balance: 600, held: 300, cases: [300] });
			await refund(await lowered(2, 400), {
				how: 'each',
				payments: [{ paymentId: `pay_${id}_upi`, way: { how: 'wallet', buyerAsked: ASKED } }],
			});
			expect(await wallet()).toEqual({ balance: 1_000, held: 500, cases: [500] });
		});

		it('keeps the wallet’s own share free', async () => {
			await placed();
			await paypal('a', 3_150);
			await paid('wallet', 3_150, { method: 'wallet' });
			await shop.invoice(id);
			await notice('a', { amount: 30 });
			await refund(await lowered(1, 600));
			expect(await wallet()).toEqual({ balance: 600, held: 300, cases: [300] });
		});

		it('holds for each of two disputed payments its own money, and frees only that of the one won', async () => {
			await placed();
			await paypal('a', 3_150);
			await paypal('b', 3_150);
			await shop.invoice(id);
			const first = await notice('a', { amount: 30 });
			shop.minute();
			await notice('b', { amount: 30 });
			await refund(await lowered(1, 600));
			expect(await wallet()).toEqual({ balance: 600, held: 600, cases: [300, 300] });
			await confirmed(first);
			await closed(first, { outcome: 'won', backINR: 6_300 });
			expect(await wallet()).toEqual({ balance: 600, held: 300, cases: [0, 300] });
		});

		// A payment has one case at a time (audit A-44): the second waits, and the first holds the money for both.
		it('holds a payment’s money once for two cases on it, and for the other one when the first closes', async () => {
			await paidOrder();
			// £3 of the payment: ₹315.
			const first = await notice('a', { amount: 3, caseId: `PP-${id}-first` });
			shop.minute();
			expect((await notice('a', { caseId: `PP-${id}-second` })).id).toBe(first.id);
			await refund(await lowered(1, 500));
			expect(await wallet()).toEqual({ balance: 500, held: 500, cases: [500] });
			await confirmed(first);
			await closed(first, { outcome: 'won', backINR: 315 });
			expect(await wallet()).toEqual({ balance: 500, held: 500, cases: [0, 500] });
		});

		it('takes back the lost case’s own part, and goes on holding the rest for the case that waited', async () => {
			await paidOrder();
			await refund(await lowered(1, 500));
			const first = await notice('a', { amount: 3, caseId: `PP-${id}-first` });
			expect(await wallet()).toEqual({ balance: 500, held: 315, cases: [315] });
			shop.minute();
			// The notice comes after the refund: what it is about is held from then on.
			await notice('a', { caseId: `PP-${id}-second` });
			expect(await wallet()).toEqual({ balance: 500, held: 500, cases: [500] });
			await confirmed(first);
			expect(await disputes().lostPreview(first.id, null)).toMatchObject({ owedINR: 315, walletINR: 315 });
			const lost = await closed(first, { outcome: 'lost' });
			expect(lost.close).toMatchObject({ owedINR: 315, walletINR: 315, receivableINR: 0 });
			expect(await wallet()).toEqual({ balance: 185, held: 185, cases: [0, 185] });
			const [, next] = await disputes().listForOrder(id);
			expect(next).toMatchObject({ status: 'draft', caseId: `PP-${id}-second`, amount: 57 });
		});
	});

	describe('the other ways a refund comes into the wallet', () => {
		beforeEach(async () => {
			await placed(id, false);
			await paypal('a', 6_300);
		});

		it('holds the money of an order cancelled while its payment is disputed', async () => {
			await notice();
			await at(RefundVouchersService).cancelAndRefund(
				id,
				CancelAndRefundWrite.parse({
					comment: null,
					cancel: { reason: 'outOfStock', note: null },
					revision: (await shop.orderNow(id)).revision,
					refund: { how: 'wallet' },
				}),
				ACTOR,
			);
			expect(await wallet()).toEqual({ balance: 6_300, held: 6_300, cases: [6_300] });
		});

		it('holds the money of a gift card given back to its buyer', async () => {
			await notice();
			const refunds = at(RefundVouchersService);
			const order = await shop.orderNow(id);
			const vouchers = await new MongoTransactionManager().withTransaction((context: TransactionContext) =>
				refunds.giftCardIntents(order, `gc_${id}`, 2_000, ACTOR, new Date(), context),
			);
			await refunds.sendGiftCardRefund(vouchers, ACTOR);
			expect(await wallet()).toEqual({ balance: 2_000, held: 2_000, cases: [2_000] });
		});

		it('holds the money the shop gives back by itself', async () => {
			await notice();
			const [payment] = await payments.listByOrder(id);
			await at(RefundVouchersService).automatic(await shop.orderNow(id), payment as OrderPayment, {
				reference: `auto_${id}`,
				outcome: 'accepted',
				reason: 'paid_after_cancel',
			});
			expect(await wallet()).toEqual({ balance: 6_300, held: 6_300, cases: [6_300] });
		});
	});

	it('shows a customer who never had a wallet nothing more than before the case', async () => {
		await paidOrder();
		const seen = async () => ({
			page: await at(WalletService).view(customerId, { page: 1, pageSize: 20 }),
			order: await at(WalletService).forOrder(id),
			report: await at(CustomerMoneyService).report(owner),
			balances: await wallets.positiveBalances(),
		});
		const before = await seen();
		expect(before.page).toMatchObject({ balanceINR: 0, heldINR: 0, holds: [], entries: [], total: 0 });
		await confirmed(await notice());
		expect(await seen()).toEqual(before);
	});

	describe('a spend at the moment the case is recorded', () => {
		beforeEach(async () => {
			await paidOrder();
			await refund(await lowered(1, 500));
		});

		it('goes through when it is saved first, and the case holds what is left', async () => {
			meanwhile(MongoWalletRepository.prototype, 'takeTurn', 'before', await spends(400));
			await notice();
			expect(await wallet()).toEqual({ balance: 100, held: 100, cases: [100] });
		});

		it('is refused when the case is saved first, and the case holds all of it', async () => {
			const spend = await spends(400);
			meanwhile(MongoWalletRepository.prototype, 'apply', 'before', () => notice());
			expect(await refusal(spend())).toBe('wallet_balance_changed');
			expect(await wallet()).toEqual({ balance: 500, held: 500, cases: [500] });
		});
	});
});
