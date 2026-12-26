import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	MongoOrderPaymentRepository,
	MongoPartyOpeningRepository,
	MongoPurchaseEntryRepository,
	MongoTdsRepository,
	YearCloseModel,
} from '@saha-textile/adapters-db-mongo';
import {
	AccountMoneyWrite,
	BusinessReceiptWrite,
	ExpenseBillSetOffWrite,
	ImportBringIn,
	type PartyOpening,
	PartyOpeningPayWrite,
	PartyOpeningWrite,
	type PurchaseEntry,
	ReceiptBounced,
	ReceiptEnteredWrongly,
	SupplierAdvanceWrite,
} from '@saha-textile/contracts';
import { entryOutstanding } from '@saha-textile/core-domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { AccountMoneyService } from '../src/party-openings/account-money.service';
import { AdminOrdersService } from '../src/admin-orders/admin-orders.service';
import { BusinessReceiptsService } from '../src/admin-orders/business-receipts.service';
import { ReceiptUndoService } from '../src/admin-orders/receipt-undo.service';
import { SupplierPrepaymentsService } from '../src/expense-bills/supplier-prepayments';
import { BooksImportService } from '../src/ledger/books-import';
import { LedgerService } from '../src/ledger/ledger.service';
import { AdvanceUsesService } from '../src/party-openings/advance-uses.service';
import { PartyOpeningsService } from '../src/party-openings/party-openings.service';
import { SelfInvoicesService } from '../src/self-invoices/self-invoices.service';
import { bootOn, canRun, key, owner, refusal, rs, service, shutDown } from './accuracy/boot';
import { buy } from './accuracy/buying';
import { addCatalogue, CATALOGUE } from './accuracy/catalogue';
import { ACTOR, TwoAccounts } from './accuracy/two-accounts';

/**
 * The opening balances of customers and suppliers, bill by bill, on the whole API and a replica set (owner, 25 Dec
 * 2026). The books start on 1 April 2026, so each stands from 31 March. After every step the trial balance comes to
 * nothing and the ledgers, both accounts, the papers, the statements and the aged lists agree (`TwoAccounts.agree`).
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_party_openings_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/party-openings-replica-set.test.ts
 */
const TODAY = '2026-11-20';
const EVE = '2026-03-31';

const suite = (database: string) => {
	const held = {
		app: null as unknown as NestFastifyApplication,
		shop: null as unknown as TwoAccounts,
		everyone: [] as string[],
	};
	beforeAll(async () => {
		held.app = await bootOn(database);
		vi.useFakeTimers({ toFake: ['Date'] });
		held.shop = new TwoAccounts(held.app);
		await held.shop.setUp('2026-04-01', TODAY);
		await addCatalogue();
		// The app is composed, not started: its listener to every voucher is what start-up adds.
		service(held.app, PartyOpeningsService).onModuleInit();
		await held.shop.switches({ business_set_off: true });
	}, 240_000);
	beforeEach(() => held.shop.today(TODAY));
	afterAll(async () => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		await shutDown(held.app);
	});
	const business = async (...args: Parameters<TwoAccounts['business']>) => {
		const id = await held.shop.business(...args);
		held.everyone.push(id);
		return id;
	};
	const openings = () => service(held.app, PartyOpeningsService);
	const write = (over: Record<string, unknown>): PartyOpeningWrite =>
		PartyOpeningWrite.parse({
			requestKey: key(),
			side: 'payable',
			kind: 'bill',
			number: `OLD/${key().slice(0, 6)}`,
			date: '2026-02-10',
			dueOn: over['kind'] === 'advance' ? null : '2026-02-25',
			amountINR: 1_000,
			...over,
		});
	return {
		held,
		business,
		openings,
		write,
		add: (biz: string, over: Record<string, unknown>): Promise<PartyOpening> => {
			held.shop.minute();
			return openings().add(biz, write(over), owner);
		},
		undo: (biz: string, opening: PartyOpening) => {
			held.shop.minute();
			return openings().undo(biz, opening.id, { reason: 'Typed on the wrong party' }, owner);
		},
		pay: (biz: string, opening: PartyOpening, amountINR: number, over: Record<string, unknown> = {}) => {
			held.shop.minute();
			return openings().pay(
				biz,
				opening.id,
				PartyOpeningPayWrite.parse({
					amountINR,
					paidOn: TODAY,
					mode: 'bank_transfer',
					reference: 'UTR 1',
					version: opening.version,
					...over,
				}),
				owner,
			);
		},
		receipt: (biz: string, amountINR: number, over: Record<string, unknown> = {}) => {
			held.shop.minute();
			return service(held.app, BusinessReceiptsService).record(
				biz,
				BusinessReceiptWrite.parse({
					method: 'bankTransfer',
					amountINR,
					reference: 'NEFT 1',
					receivedOn: TODAY,
					placeLocationId: held.shop.storeId,
					...over,
				}),
				ACTOR,
			);
		},
		agree: (notInvoicedINR = 0) => held.shop.agree(held.everyone, TODAY, notInvoicedINR),
		trial: (day = TODAY) => held.shop.trial(day),
	};
};

describe.skipIf(!canRun())('opening balances of customers and suppliers', { timeout: 90_000 }, () => {
	const { held, business, openings, write, add, undo, pay, receipt, agree, trial } = suite(
		'saha_textile_party_openings_test',
	);
	const store = new MongoPartyOpeningRepository();
	const entries = new MongoPurchaseEntryRepository();
	const now = async (opening: PartyOpening) => (await store.get(opening.id)) as PartyOpening;

	it('a supplier’s unpaid bill: owed from the day before the books, aged, on their statement, paid in parts', async () => {
		const biz = await business();
		const opening = await add(biz, { number: 'NT/118', amountINR: 47_200, note: 'Loom parts' });
		expect(opening).toMatchObject({ bookedOn: EVE, paidINR: 0, status: 'standing', partyName: 'Nila Traders 1' });
		expect((await agree())[biz]).toEqual({ owesUs: 0, weOwe: 47_200 });
		// Standing from the eve: the opening figures of the first year hold it, against Opening balance difference.
		expect(await trial(EVE)).toEqual({
			creditors_control: -rs(47_200),
			opening_balance_difference: rs(47_200),
		});

		const first = await pay(biz, opening, 20_000);
		expect(first.voucher).toMatchObject({
			paper: 'supplierPayment',
			amountINR: 20_000,
			paidFromLedgerId: held.shop.bankId,
			against: { kind: 'openingBill', id: opening.id, number: 'NT/118' },
		});
		expect(first.opening).toMatchObject({ paidINR: 20_000, version: 1 });
		expect((await agree())[biz]).toEqual({ owesUs: 0, weOwe: 27_200 });

		// Settled in part: it can't go, a stale page can't pay it, and nothing above what is left is taken.
		expect(await refusal(undo(biz, opening))).toBe('opening_settled');
		expect(await refusal(pay(biz, opening, 100))).toBe('opening_changed');
		expect(await refusal(pay(biz, first.opening, 27_200.01))).toBe('overpayment');
		expect(await refusal(pay(biz, first.opening, 1, { paidOn: '2026-11-21' }))).toBe('paid_in_future');
		expect(await refusal(pay(biz, first.opening, 1, { paidOn: EVE }))).toBe('opening_paid_before_books');

		// The payment cancelled, the bill is owed whole again; then it is undone, on the eve, and can be entered again.
		await service(held.app, SelfInvoicesService).cancelPaymentVoucher(
			first.voucher.id,
			{ reason: 'Paid to someone else' },
			owner,
		);
		expect((await agree())[biz]).toEqual({ owesUs: 0, weOwe: 47_200 });
		expect(await undo(biz, opening)).toMatchObject({ status: 'undone' });
		expect((await agree())[biz]).toEqual({ owesUs: 0, weOwe: 0 });
		expect(await trial(EVE)).toEqual({});
		expect(await undo(biz, opening)).toMatchObject({ status: 'undone', version: 3 });
		expect(await refusal(pay(biz, await now(opening), 1))).toBe('opening_not_payable');
		expect(await add(biz, { number: 'NT/118', amountINR: 47_200 })).toMatchObject({ status: 'standing' });
		await agree();
	});

	it('pays one in cash within the day’s limit for one person', async () => {
		const biz = await business();
		const opening = await add(biz, { amountINR: 30_000 });
		expect(await refusal(pay(biz, opening, 10_001, { mode: 'cash', reference: null }))).toBe(
			'cash_payment_over_limit',
		);
		expect(
			(await pay(biz, opening, 10_000, { mode: 'cash', reference: null })).voucher.paidFromLedgerId,
		).toBeNull();
		expect((await agree())[biz]).toEqual({ owesUs: 0, weOwe: 20_000 });
	});

	it('a customer’s unpaid bill: on their account with its due day, settled by receipts before newer orders', async () => {
		const biz = await business();
		const opening = await add(biz, {
			side: 'receivable',
			number: 'ST/25-26/91',
			date: '2026-03-05',
			dueOn: '2026-04-04',
			amountINR: 30_000,
		});
		await held.shop.order('after', biz, 1_050);
		expect((await agree())[biz]).toEqual({ owesUs: 31_050, weOwe: 0 });
		const { rows } = await held.shop.businesses.statement(biz, { side: 'receivable', page: 1, pageSize: 50 });
		expect(rows[0]).toMatchObject({
			kind: 'openingBalance',
			documentNumber: 'ST/25-26/91',
			dueOn: '2026-04-04',
			balanceINR: 30_000,
		});

		// ₹29,700 received and ₹300 of TDS deducted settle the bill; ₹600 more goes on the order after it.
		const row = await receipt(biz, 30_300, { tdsDeducted: { amountINR: 300, section: '194Q' } });
		expect(await now(opening)).toMatchObject({ paidINR: 30_000 });
		expect(await held.shop.due('after')).toBe(450);
		expect((await agree())[biz]).toEqual({ owesUs: 450, weOwe: 0 });
		expect(await refusal(undo(biz, opening))).toBe('opening_settled');

		// The cheque bounces: all of it is owed again but the ₹300 of TDS, which stands on the older bill.
		held.shop.minute();
		await service(held.app, ReceiptUndoService).receiptBounced(
			biz,
			row.documentId,
			ReceiptBounced.parse({ returnedOn: TODAY, reason: 'Funds insufficient' }),
			owner,
			ACTOR,
		);
		expect(await now(opening)).toMatchObject({ paidINR: 300 });
		expect(await held.shop.due('after')).toBe(1_050);
		expect((await agree())[biz]).toEqual({ owesUs: 30_750, weOwe: 0 });
	});

	it('gives the bill back when a receipt was entered wrongly', async () => {
		const biz = await business();
		const opening = await add(biz, { side: 'receivable', amountINR: 5_000 });
		const row = await receipt(biz, 2_000, { tdsDeducted: { amountINR: 20, section: '194Q' } });
		expect(await now(opening)).toMatchObject({ paidINR: 2_020 });
		await agree();
		held.shop.minute();
		await service(held.app, ReceiptUndoService).receiptEnteredWrongly(
			biz,
			row.documentId,
			ReceiptEnteredWrongly.parse({ reason: 'Another customer’s' }),
			owner,
			ACTOR,
		);
		expect(await now(opening)).toMatchObject({ paidINR: 0 });
		expect((await agree())[biz]).toEqual({ owesUs: 5_000, weOwe: 0 });
		const receivables = await new MongoTdsRepository().receivables('2026-04-01', '2027-03-31');
		expect(receivables.filter((each) => each.businessId === biz)).toMatchObject([
			{ amountINR: 20, reversed: true },
		]);
	});

	it('counts cash on an opening bill towards the limit on cash from one person', async () => {
		const biz = await business();
		await add(biz, { side: 'receivable', number: 'ST/25-26/92', amountINR: 3_00_000 });
		await receipt(biz, 1_50_000, { method: 'cash', receivedOn: '2026-11-18' });
		expect(await refusal(receipt(biz, 60_000, { method: 'cash' }))).toBe('cash_receipt_over_limit');
		await receipt(biz, 40_000, { method: 'cash' });
		expect((await agree())[biz]).toEqual({ owesUs: 1_10_000, weOwe: 0 });
	});

	it('sets both sides’ opening bills off against each other, and one undo gives both back', async () => {
		const biz = await business();
		const theirs = await add(biz, { amountINR: 8_000 });
		const ours = await add(biz, { side: 'receivable', amountINR: 5_000 });
		await held.shop.order('newer', biz, 1_050);
		await held.shop.bill(biz, 1_000, '2026-11-02');
		expect(await held.shop.setOffs.choices(biz, TODAY)).toMatchObject({
			owesUsINR: 6_050,
			weOweINR: 9_180,
			bills: [{ kind: 'openingBill', id: theirs.id, leftBeforeGstINR: 0 }, { kind: 'expenseBill' }],
			orders: [{ orderId: ours.id, opening: true, leftINR: 5_000 }, { orderId: 'newer' }],
		});
		const requestKey = key();
		const papers = {
			requestKey,
			bills: [{ kind: 'openingBill' as const, id: theirs.id, amountINR: 5_500 }],
			orders: [
				{ orderId: ours.id, amountINR: 5_000 },
				{ orderId: 'newer', amountINR: 500 },
			],
		};
		const row = await held.shop.record(biz, 5_500, papers);
		// The same press again: the opening bills it named are the ones it kept, so it is the same set-off.
		expect(await held.shop.record(biz, 5_500, papers)).toMatchObject({ documentId: row.documentId });
		expect(row.setOff).toMatchObject({
			bills: [{ kind: 'openingBill', amountINR: 5_500 }],
			openings: [{ id: ours.id, amountINR: 5_000 }],
			orders: [{ orderId: 'newer', amountINR: 500 }],
		});
		expect((await agree())[biz]).toEqual({ owesUs: 550, weOwe: 3_680 });
		expect(await held.shop.due('newer')).toBe(550);
		expect(await refusal(undo(biz, theirs))).toBe('opening_settled');

		await held.shop.undo(biz, row);
		expect((await agree())[biz]).toEqual({ owesUs: 6_050, weOwe: 9_180 });
		expect([(await now(theirs)).paidINR, (await now(ours)).paidINR]).toEqual([0, 0]);
	});

	it('an advance a supplier held is set against each kind of their bills, and each use has its undo', async () => {
		const biz = await business();
		const uses = service(held.app, AdvanceUsesService);
		const advance = await add(biz, { kind: 'advance', number: 'PV/25-26/7', amountINR: 5_000 });
		expect(await trial(EVE)).toMatchObject({ advances_to_suppliers: rs(5_000) });
		const { entry } = await buy(held.app, {
			supplierId: biz,
			locationId: held.shop.storeId,
			number: `P/${key().slice(0, 8)}`,
			date: '2026-11-02',
			lines: [{ variantId: CATALOGUE.tant.variantId, quantity: 10, unitPriceINR: 200 }],
		});
		const old = await add(biz, { amountINR: 4_000 });
		const bill = await held.shop.bill(biz, 1_000, '2026-11-03');
		// 2,100 of goods, 4,000 from before and 1,180 of repairs; the 5,000 they hold is beside it, never taken off it.
		expect((await agree())[biz]).toEqual({ owesUs: 0, weOwe: 7_280 });

		held.shop.minute();
		const sent = { requestKey: key(), kind: 'purchaseEntry' as const, id: entry.id, amountINR: 2_100, date: TODAY };
		const [one, other] = await raceAtOnce(2, () => uses.use(biz, sent, owner));
		expect([one?.ok, other?.ok]).toContain(true);
		let view = await uses.use(biz, sent, owner);
		expect(view).toMatchObject({ advanceHeldINR: 2_900, openingINR: 5_000 });
		expect(view.uses).toMatchObject([{ kind: 'purchaseEntry', id: entry.id, amountINR: 2_100 }]);
		expect((await entries.findById(entry.id)) as PurchaseEntry).toMatchObject({ paymentStatus: 'paid' });
		expect((await agree())[biz]).toEqual({ owesUs: 0, weOwe: 5_180 });

		const use = (over: object) => uses.use(biz, { ...sent, requestKey: key(), ...over }, owner);
		expect(await refusal(use({ amountINR: 1 }))).toBe('overpayment');
		expect(await refusal(use({ kind: 'openingBill', id: old.id, amountINR: 3_000 }))).toBe('advance_short');
		expect(await refusal(use({ kind: 'openingBill', id: advance.id, amountINR: 1 }))).toBe('opening_not_found');
		expect(await refusal(use({ id: 'pe_none', amountINR: 1 }))).toBe('advance_paper_not_found');
		expect(await refusal(use({ date: '2026-11-21' }))).toBe('paid_in_future');
		view = await use({ kind: 'openingBill', id: old.id, amountINR: 2_000 });
		expect(view.advanceHeldINR).toBe(900);
		const prepayments = service(held.app, SupplierPrepaymentsService);
		const part = await prepayments.setOff(
			bill.id,
			ExpenseBillSetOffWrite.parse({ amountINR: 500, date: TODAY, version: bill.version }),
			owner,
		);
		await prepayments.setOff(
			bill.id,
			ExpenseBillSetOffWrite.parse({ amountINR: 400, date: '2026-11-19', version: part.version }),
			owner,
		);
		expect((await prepayments.view(biz)).setOffs.map(({ date }) => date)).toEqual(['2026-11-19', TODAY]);
		expect((await agree())[biz]).toEqual({ owesUs: 0, weOwe: 2_280 });
		expect(await trial()).not.toHaveProperty('advances_to_suppliers');
		expect(await refusal(undo(biz, advance))).toBe('opening_advance_used');

		for (const { useId } of view.uses) {
			held.shop.minute();
			await uses.undo(biz, useId, { reason: 'Wrong bill' }, owner);
			await uses.undo(biz, useId, { reason: 'Wrong bill' }, owner);
		}
		expect(await refusal(uses.undo(biz, 'adv_none', { reason: 'Wrong bill' }, owner))).toBe(
			'advance_use_not_found',
		);
		expect((await agree())[biz]).toEqual({ owesUs: 0, weOwe: 6_380 });
		expect(entryOutstanding((await entries.findById(entry.id)) as PurchaseEntry)).toBe(2_100);
		expect(await now(old)).toMatchObject({ paidINR: 0 });
		// An advance paid since is held beside the opening one; cancelling it leaves the opening one alone.
		const prepaid = await service(held.app, SupplierPrepaymentsService).payAdvance(
			biz,
			SupplierAdvanceWrite.parse({ amountINR: 300, paidOn: TODAY, mode: 'bank_transfer', requestKey: key() }),
			{ id: held.shop.bankId },
			owner,
		);
		await service(held.app, SelfInvoicesService).cancelPaymentVoucher(prepaid.id, { reason: 'Not sent' }, owner);
		expect(await service(held.app, SupplierPrepaymentsService).view(biz)).toMatchObject({ advanceHeldINR: 4_100 });
	});

	it('a customer’s advance lies on their account until it is put on their orders and opening bills', async () => {
		const biz = await business();
		const money = service(held.app, AccountMoneyService);
		const advance = await add(biz, {
			side: 'receivable',
			kind: 'advance',
			number: 'RC/25-26/4',
			amountINR: 2_000,
		});
		expect((await agree())[biz]).toEqual({ owesUs: -2_000, weOwe: 0 });
		await held.shop.order('ahead', biz, 1_500);
		const bill = await add(biz, { side: 'receivable', amountINR: 1_000 });
		expect((await agree())[biz]).toEqual({ owesUs: 500, weOwe: 0 });
		expect(await money.of(biz)).toMatchObject({
			unspentINR: 2_000,
			papers: [
				{ orderId: bill.id, dueINR: 1_000, opening: true },
				{ orderId: 'ahead', dueINR: 1_500 },
			],
		});
		const put = (over: object = {}) =>
			money.use(biz, AccountMoneyWrite.parse({ requestKey: key(), amountINR: 2_000, ...over }), ACTOR);
		expect(await refusal(put({ amountINR: 2_000.01 }))).toBe('account_money_short');
		expect(await refusal(put({ allocations: [{ orderId: 'ahead', amountINR: 1_501 }] }))).toBe(
			'account_money_split',
		);
		held.shop.minute();
		const requestKey = key();
		const row = await put({ requestKey });
		expect(await put({ requestKey })).toEqual(row);
		expect(row).toMatchObject({ kind: 'accountMoneyUsed', amountINR: 0 });
		// Nothing moved on the account or in the books: the orders alone stopped asking for it.
		expect((await agree())[biz]).toEqual({ owesUs: 500, weOwe: 0 });
		expect([await held.shop.due('ahead'), (await now(bill)).paidINR]).toEqual([500, 1_000]);
		expect(await money.of(biz)).toMatchObject({ unspentINR: 0 });
		expect(await refusal(undo(biz, advance))).toBe('opening_advance_used');

		held.shop.minute();
		const undone = await money.undo(biz, row.documentId, 'Wrong order', ACTOR);
		expect(await money.undo(biz, row.documentId, 'Wrong order', ACTOR)).toEqual(undone);
		expect(await refusal(money.undo(biz, 'use_none', 'Wrong order', ACTOR))).toBe('account_money_not_found');
		expect([await held.shop.due('ahead'), (await now(bill)).paidINR]).toEqual([1_500, 0]);
		await undo(biz, advance);
		expect((await agree())[biz]).toEqual({ owesUs: 2_500, weOwe: 0 });
	});

	it('keeps a receipt whose left-over money was put on an order until that is undone', async () => {
		const biz = await business();
		const money = service(held.app, AccountMoneyService);
		const row = await receipt(biz, 900);
		await held.shop.order('left', biz, 600);
		expect(await money.of(biz)).toMatchObject({ unspentINR: 900 });
		const used = await money.use(biz, AccountMoneyWrite.parse({ requestKey: key(), amountINR: 600 }), ACTOR);
		const wrongly = () =>
			service(held.app, ReceiptUndoService).receiptEnteredWrongly(
				biz,
				row.documentId,
				ReceiptEnteredWrongly.parse({ reason: 'Another customer’s' }),
				owner,
				ACTOR,
			);
		expect(await refusal(wrongly())).toBe('receipt_left_over_used');
		held.shop.minute();
		await money.undo(biz, used.documentId, 'Receipt was wrong', ACTOR);
		await wrongly();
		expect((await agree())[biz]).toEqual({ owesUs: 600, weOwe: 0 });
	});

	describe('a receipt taken back while the money it left is put on an order', () => {
		const wrongly = (biz: string, receiptId: string) =>
			service(held.app, ReceiptUndoService).receiptEnteredWrongly(
				biz,
				receiptId,
				ReceiptEnteredWrongly.parse({ reason: 'Another customer’s' }),
				owner,
				ACTOR,
			);
		const bounced = (biz: string, receiptId: string) =>
			service(held.app, ReceiptUndoService).receiptBounced(
				biz,
				receiptId,
				ReceiptBounced.parse({ returnedOn: TODAY, reason: 'Funds insufficient' }),
				owner,
				ACTOR,
			);
		const ways = [
			['entered wrongly', wrongly],
			['bounced', bounced],
		] as const;
		/** ₹10,000 received: ₹6,000 paid the first order and ₹4,000 lies on the account, then a ₹4,000 order comes. */
		const paidAhead = async (name: string) => {
			const biz = await business();
			await held.shop.order(`${name}_1`, biz, 6_000);
			const { documentId } = await receipt(biz, 10_000);
			await held.shop.order(`${name}_2`, biz, 4_000);
			held.shop.minute();
			const requestKey = key();
			return {
				biz,
				receiptId: documentId,
				put: () =>
					service(held.app, AccountMoneyService).use(
						biz,
						AccountMoneyWrite.parse({ requestKey, amountINR: 4_000 }),
						ACTOR,
					),
				due: async () => [await held.shop.due(`${name}_1`), await held.shop.due(`${name}_2`)],
			};
		};
		/**
		 * Holds the next call of `method` once its work is done, long enough for another transaction to end if nothing
		 * makes it wait. `reached` answers when it is held.
		 */
		const holdAfter = <T extends object>(on: T, method: keyof T & string): Promise<void> => {
			const real = (on[method] as (...args: unknown[]) => Promise<unknown>).bind(on);
			return new Promise((reached) => {
				vi.spyOn(on as Record<string, () => Promise<unknown>>, method).mockImplementationOnce(
					async (...args: unknown[]) => {
						const answer = await real(...args);
						reached();
						await new Promise((resolve) => setTimeout(resolve, 500));
						return answer;
					},
				);
			});
		};

		it.each(ways)('%s first: the order is not paid with money that has gone', async (way, takeBack) => {
			const { biz, receiptId, put, due } = await paidAhead(`undo_${way.slice(0, 3)}`);
			const reached = holdAfter(service(held.app, AccountMoneyService), 'usedOf');
			const undoing = takeBack(biz, receiptId);
			await reached;
			expect(await refusal(put())).toBe('account_money_short');
			await undoing;
			expect(await due()).toEqual([6_000, 4_000]);
			expect((await agree())[biz]).toEqual({ owesUs: 10_000, weOwe: 0 });
		});

		it.each(ways)('put on the order first: the receipt is not %s', async (way, takeBack) => {
			const { biz, receiptId, put, due } = await paidAhead(`use_${way.slice(0, 3)}`);
			const reached = holdAfter(service(held.app, AdminOrdersService), 'settleFromReceipt');
			const putting = put();
			await reached;
			expect(await refusal(takeBack(biz, receiptId))).toBe('receipt_left_over_used');
			await putting;
			expect(await due()).toEqual([0, 0]);
			expect((await agree())[biz]).toEqual({ owesUs: 0, weOwe: 0 });
		});

		it.each(ways)(
			'%s pressed twice at once is done once, and both are answered the same',
			async (way, takeBack) => {
				const { biz, receiptId, due } = await paidAhead(`twice_${way.slice(0, 3)}`);
				const [one, two] = await raceAtOnce(2, () => takeBack(biz, receiptId));
				const answer = (each: typeof one) =>
					each?.ok ? { ...(each.value as object), orderIds: null } : each?.error;
				expect(answer(one)).toEqual(answer(two));
				expect(answer(one)).toMatchObject({ voucherId: expect.any(String) });
				expect(await due()).toEqual([6_000, 4_000]);
				expect((await agree())[biz]).toEqual({ owesUs: 10_000, weOwe: 0 });
			},
		);

		it('settles an order once when two receipts for it are recorded at the same moment', async () => {
			const biz = await business();
			await held.shop.order('meet', biz, 4_000);
			held.shop.minute();
			const reached = holdAfter(service(held.app, AccountMoneyService), 'papers');
			const first = receipt(biz, 4_000);
			await reached;
			await Promise.all([first, receipt(biz, 4_000)]);
			const paid = (await new MongoOrderPaymentRepository().listByOrder('meet')).map((each) => each.amountINR);
			expect(paid).toEqual([4_000]);
			// The other ₹4,000 lies on the account, for the next order.
			expect(await service(held.app, AccountMoneyService).of(biz)).toMatchObject({ unspentINR: 4_000 });
			expect((await agree())[biz]).toEqual({ owesUs: -4_000, weOwe: 0 });
		});

		it.each([
			['entered wrongly', 'bounced', wrongly, bounced, 'receipt_already_reversed'],
			['bounced', 'entered wrongly', bounced, wrongly, 'receipt_already_bounced'],
		] as const)('%s, and at the same moment as %s: the second is told', async (way, _other, first, then, said) => {
			const { biz, receiptId, due } = await paidAhead(`both_${way.slice(0, 3)}`);
			const reached = holdAfter(service(held.app, AccountMoneyService), 'usedOf');
			const undoing = first(biz, receiptId);
			await reached;
			expect(await refusal(then(biz, receiptId))).toBe(said);
			await undoing;
			expect(await due()).toEqual([6_000, 4_000]);
			expect((await agree())[biz]).toEqual({ owesUs: 10_000, weOwe: 0 });
		});

		it('is not taken back in the other way later on', async () => {
			for (const [first, then, said] of [
				[wrongly, bounced, 'receipt_already_reversed'],
				[bounced, wrongly, 'receipt_already_bounced'],
			] as const) {
				const { biz, receiptId, due } = await paidAhead(said.slice(16, 20));
				await first(biz, receiptId);
				expect(await refusal(then(biz, receiptId))).toBe(said);
				expect(await due()).toEqual([6_000, 4_000]);
				expect((await agree())[biz]).toEqual({ owesUs: 10_000, weOwe: 0 });
			}
		});
	});

	it('enters each once: a double press, two copies at once, the same number, a bill entered elsewhere', async () => {
		const biz = await business();
		const sent = write({ number: 'NT/7', amountINR: 700 });
		const ended = await raceAtOnce(2, () => openings().add(biz, sent, owner));
		expect(ended.filter((each) => each.ok).length).toBeGreaterThan(0);
		expect(await openings().add(biz, sent, owner)).toMatchObject({ amountINR: 700 });
		expect(await refusal(openings().add(biz, { ...sent, amountINR: 800 }, owner))).toBe('opening_already_entered');
		expect((await agree())[biz]).toEqual({ owesUs: 0, weOwe: 700 });
		// The same number again: the register of supplier papers holds it; a customer's is held by its own index.
		await expect(add(biz, { number: 'nt / 7' })).rejects.toMatchObject({
			response: { message: 'bill_seen_before:paper:partyOpening:NT/7' },
		});
		await add(biz, { side: 'receivable', number: 'ST/9' });
		expect(await refusal(add(biz, { side: 'receivable', number: 'st/ 9' }))).toBe('opening_already_entered');
		// Two people entering one bill from two forms at the same moment: one is entered.
		const two = await raceAtOnce(2, () => openings().add(biz, write({ number: 'NT/8', amountINR: 80 }), owner));
		expect(two.filter((each) => each.ok)).toHaveLength(1);
		const paid = await raceAtOnce(2, () =>
			pay(biz, { ...(two.find((each) => each.ok)?.value as PartyOpening) }, 80),
		);
		expect(paid.filter((each) => each.ok)).toHaveLength(1);
		expect((await agree())[biz]).toEqual({ owesUs: 1_000, weOwe: 700 });
	});

	it('refuses, in words, what doesn’t belong to a day before the books', async () => {
		const seller = await business({ customer: null }, null);
		// Neither has a supplier account in rupees, which is what the comparison reads.
		const buyer = await held.shop.business({ sellsToUs: false, supplier: null }, null);
		const abroad = await held.shop.business(
			{ kind: 'unregistered', gstin: null, stateCode: '96', abroad: { countryCode: 'BD', currency: 'USD' } },
			null,
		);
		expect(await refusal(add(seller, { side: 'receivable' }))).toBe('opening_not_a_customer');
		expect(await refusal(add(buyer, {}))).toBe('opening_not_a_supplier');
		expect(await refusal(add(abroad, {}))).toBe('opening_supplier_abroad');
		expect(await refusal(add(seller, { date: '2026-04-01', dueOn: '2026-04-30' }))).toBe('opening_in_these_books');
		expect(await refusal(add(seller, { broughtIn: { voucherId: 'jv_none', line: 0 } }))).toBe(
			'opening_line_unknown',
		);
		expect(await refusal(undo(buyer, await add(seller, { amountINR: 10 })))).toBe('opening_not_found');
		await agree();
	});

	it('is shut once the first year of the books is closed, and opens with it', async () => {
		const biz = await business();
		const opening = await add(biz, { amountINR: 60 });
		await YearCloseModel.collection.insertOne({
			_id: '2026-27' as never,
			closedAt: '2027-05-01T06:00:00.000Z',
			revision: 1,
		} as never);
		expect(await openings().list(biz)).toMatchObject({
			closed: 'opening_year_closed',
			items: [{ id: opening.id }],
		});
		expect(await refusal(add(biz, {}))).toBe('opening_year_closed');
		expect(await refusal(undo(biz, opening))).toBe('opening_year_closed');
		await YearCloseModel.collection.deleteOne({ _id: '2026-27' as never });
		expect(await undo(biz, opening)).toMatchObject({ status: 'undone' });
		await agree();
	});
});

describe.skipIf(!canRun())('opening balances an import brought in, broken up into bills', { timeout: 90_000 }, () => {
	const { held, business, openings, add, undo, pay, agree, trial } = suite('saha_textile_brought_in_test');

	it('says what each balance is made of, adds nothing to the books, and keeps the import in place', async () => {
		const biz = await business();
		const imports = service(held.app, BooksImportService);
		const brought = await imports.bringIn(
			ImportBringIn.parse({
				source: 'template_csv',
				startOn: '2026-04-01',
				fileName: 'tally.csv',
				text: [
					'Ledger,Group,Debit,Credit',
					'Capital,Capital Account,,12800',
					'Nila (goods),Sundry Creditors,,47200',
					'Nila (sales),Sundry Debtors,30000,',
					'Nila (ahead),Sundry Creditors,30000,',
				].join('\n'),
				locationId: held.shop.storeId,
			}),
			owner,
		);
		// Hand-worked: suppliers 47,200 − 30,000 = 17,200 Cr; customers 30,000 Dr; capital 12,800 Cr.
		const before = { creditors_control: -rs(17_200), debtors_control: rs(30_000) };
		expect(await trial(EVE)).toMatchObject(before);
		const lines = (await openings().list(biz)).broughtIn;
		expect(lines.map(({ name, side, kind, leftINR }) => [name, side, kind, leftINR])).toEqual([
			['Nila (goods)', 'payable', 'bill', 47_200],
			['Nila (sales)', 'receivable', 'bill', 30_000],
			['Nila (ahead)', 'payable', 'advance', 30_000],
		]);
		const [goods, sales, ahead] = lines.map(({ voucherId, line }) => ({ voucherId, line }));

		const first = await add(biz, { number: 'NT/1', amountINR: 40_000, broughtIn: goods });
		expect(first.journalVoucherId).toBeNull();
		expect(await refusal(add(biz, { amountINR: 7_200.01, broughtIn: goods }))).toBe('opening_over_line');
		expect(await refusal(add(biz, { kind: 'advance', amountINR: 1, broughtIn: goods }))).toBe(
			'opening_line_unknown',
		);
		await add(biz, { number: 'NT/2', amountINR: 7_200, broughtIn: goods });
		await add(biz, { side: 'receivable', number: 'ST/1', amountINR: 30_000, broughtIn: sales });
		// The advance leaves Suppliers for the ledger advances are set off from; nothing else moved.
		const advance = await add(biz, { kind: 'advance', number: 'PV/1', amountINR: 30_000, broughtIn: ahead });
		expect(advance.journalVoucherId).not.toBeNull();
		expect(await trial(EVE)).toMatchObject({
			creditors_control: -rs(47_200),
			debtors_control: rs(30_000),
			advances_to_suppliers: rs(30_000),
		});
		expect(await trial(EVE)).not.toHaveProperty('opening_balance_difference');
		expect((await agree())[biz]).toEqual({ owesUs: 30_000, weOwe: 47_200 });
		expect((await openings().list(biz)).broughtIn).toEqual([]);

		await undo(biz, advance);
		expect(await trial(EVE)).toMatchObject(before);
		expect((await openings().list(biz)).broughtIn).toMatchObject([{ name: 'Nila (ahead)', leftINR: 30_000 }]);
		await pay(biz, first, 40_000);
		expect(await refusal(imports.undo(brought.id, owner))).toBe('import_books_in_use');
	});

	it('refuses the import’s undo while bills rest on it, though they posted nothing', async () => {
		const biz = await business();
		const imports = service(held.app, BooksImportService);
		const brought = await imports.bringIn(
			ImportBringIn.parse({
				source: 'template_csv',
				startOn: '2026-04-01',
				fileName: 'more.csv',
				text: ['Ledger,Group,Debit,Credit', 'Capital,Capital Account,900,', 'Bela,Sundry Creditors,,900'].join(
					'\n',
				),
				locationId: held.shop.storeId,
			}),
			owner,
		);
		const line = (await openings().list(biz)).broughtIn.find((each) => each.name === 'Bela');
		const opening = await add(biz, {
			amountINR: 900,
			broughtIn: { voucherId: line?.voucherId, line: line?.line },
		});
		expect(await refusal(imports.undo(brought.id, owner))).toBe('import_has_openings');
		await undo(biz, opening);
		await imports.undo(brought.id, owner);
		expect((await openings().list(biz)).broughtIn.map((each) => each.name)).toEqual(['Nila (ahead)']);
		expect(await service(held.app, LedgerService).voucher(brought.voucherId)).toMatchObject({
			reversedById: expect.any(String),
		});
	});
});
