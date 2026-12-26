import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	LedgerEntryModel,
	MongoCreditNoteRepository,
	MongoOrderPaymentRepository,
	MongoPurchaseEntryRepository,
	OrderModel,
} from '@saha-textile/adapters-db-mongo';
import {
	BusinessReceiptWrite,
	ExpenseBillCreditNoteWrite,
	ExpenseBillSetOffWrite,
	LedgerEntry,
	PriceAdjustmentWrite,
	type PurchaseEntry,
	ReceiptBounced,
	SelfInvoiceCancel,
	SelfInvoiceWrite,
	SupplierAdvanceWrite,
	SupplierPaymentWrite,
} from '@saha-textile/contracts';
import { entryOutstanding } from '@saha-textile/core-domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { BusinessReceiptsService } from '../src/admin-orders/business-receipts.service';
import { ReceiptUndoService } from '../src/admin-orders/receipt-undo.service';
import { ExpenseBillsService } from '../src/expense-bills/expense-bills';
import { SupplierPrepaymentsService } from '../src/expense-bills/supplier-prepayments';
import { LedgerService } from '../src/ledger/ledger.service';
import { PurchaseEntriesService } from '../src/purchasing/purchase-entries.service';
import { SuppliersService } from '../src/purchasing/suppliers.service';
import { ReturnsService } from '../src/returns/returns.service';
import { SelfInvoicesService } from '../src/self-invoices/self-invoices.service';
import { bootOn, canRun, key, OWNER_ID, owner, refusal, service, shutDown } from './accuracy/boot';
import { buy } from './accuracy/buying';
import { addCatalogue, CATALOGUE } from './accuracy/catalogue';
import { ACTOR, TwoAccounts } from './accuracy/two-accounts';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('pur_problem_');

/**
 * What happens around a set-off (owner, 25 Dec 2026): each kind of paper it settles, and what a shop does to those papers
 * before and after it: credit notes from either side, a void, a refund, a bounced cheque, an advance, a business on
 * hold. After every step the books and the papers agree (`TwoAccounts.agree`).
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_set_off_papers_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/business-set-off-papers-replica-set.test.ts
 */
const DATABASE = 'saha_textile_set_off_papers_test';
const TODAY = '2026-11-20';

describe.skipIf(!canRun())('the papers a set-off settles', { timeout: 90_000 }, () => {
	let app: NestFastifyApplication;
	let shop: TwoAccounts;
	const entries = new MongoPurchaseEntryRepository();
	const payments = new MongoOrderPaymentRepository();
	const everyone: string[] = [];
	const business = async (...args: Parameters<TwoAccounts['business']>) => {
		const id = await shop.business(...args);
		everyone.push(id);
		return id;
	};
	const agree = (day = TODAY) => shop.agree(everyone, day);
	/** Ten pieces at a price, at 5% GST, posted on 2 November. */
	const bought = async (supplierId: string, unitPriceINR: number) =>
		(
			await buy(app, {
				supplierId,
				locationId: shop.storeId,
				number: `P/${key().slice(0, 8)}`,
				date: '2026-11-02',
				lines: [{ variantId: CATALOGUE.tant.variantId, quantity: 10, unitPriceINR }],
			})
		).entry;
	const entryNow = async (id: string) => (await entries.findById(id)) as PurchaseEntry;

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		vi.useFakeTimers({ toFake: ['Date'] });
		shop = new TwoAccounts(app);
		await shop.setUp('2026-04-01', TODAY);
		await addCatalogue();
		await shop.switches({ business_set_off: true });
	}, 240_000);
	beforeEach(() => shop.today(TODAY));
	afterAll(async () => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		await shutDown(app);
	});

	it('settles a purchase entry beside a payment, keeps it from being voided, and gives it back on undo', async () => {
		const biz = await business();
		const entry = await bought(biz, 100);
		await shop.order('goods', biz, 700);
		expect(entry.totals.totalINR).toBe(1_050);
		const row = await shop.record(biz, 700);
		expect(await entryNow(entry.id)).toMatchObject({
			paymentStatus: 'part_paid',
			businessSetOffs: [{ setOffId: row.documentId, amountINR: 700 }],
		});
		expect(await agree()).toMatchObject({ [biz]: { owesUs: 0, weOwe: 350 } });
		const buying = service(app, PurchaseEntriesService);
		expect(await refusal(buying.void(entry.id, { reason: 'Entered twice' }, OWNER_ID))).toBe('void_set_off');
		const pay = (amountINR: number) =>
			buying.recordPayment(
				entry.id,
				SupplierPaymentWrite.parse({ amountINR, paidOn: TODAY, mode: 'bank_transfer', reference: 'UTR 1' }),
				OWNER_ID,
			);
		await expect(pay(350.01)).rejects.toThrow();
		expect(await pay(350)).toMatchObject({ paymentStatus: 'paid' });
		await agree();
		await shop.undo(biz, row);
		const after = await entryNow(entry.id);
		expect([after.paymentStatus, entryOutstanding(after)]).toEqual(['part_paid', 700]);
		expect(await agree()).toMatchObject({ [biz]: { owesUs: 700, weOwe: 700 } });
	});

	it('settles bills of three kinds together, the oldest first, one entry line for the lot', async () => {
		const biz = await business({ kind: 'unregistered', gstin: null });
		const invoices = service(app, SelfInvoicesService);
		const draft = await invoices.create(
			SelfInvoiceWrite.parse({
				supplierId: biz,
				ruleKey: 'shop_rent',
				forMonth: '2026-11',
				receivedOn: '2026-11-05',
				taxableINR: 2_000,
				locationId: shop.storeId,
			}),
			owner,
		);
		const own = await invoices.issue(draft.id, draft.version, owner);
		const goods = await bought(biz, 100);
		const work = await shop.bill(biz, 500, '2026-11-10', { line: { gstRatePct: 0 } });
		await shop.order('three', biz, 3_100);
		expect(await agree()).toMatchObject({ [biz]: { owesUs: 3_100, weOwe: 3_500 } });
		const row = await shop.record(biz, 3_100);
		expect(row.setOff?.bills.map((bill) => [bill.kind, bill.amountINR])).toEqual([
			['purchaseEntry', goods.totals.totalINR],
			['expenseBill', 500],
			['selfInvoice', 3_100 - goods.totals.totalINR - 500],
		]);
		await agree();
		const { version } = await invoices.get(own.id);
		expect(
			await refusal(
				invoices.cancel(own.id, SelfInvoiceCancel.parse({ reason: 'Entered twice', version }), owner),
			),
		).toContain('self_invoice_set_off');
		await shop.undo(biz, row);
		expect(await agree()).toMatchObject({ [biz]: { owesUs: 3_100, weOwe: 3_500 } });
		expect(await shop.left(work.id)).toBe(500);
		expect(await invoices.get(own.id)).toMatchObject({ paidINR: 0 });
	});

	it('follows the supplier’s own credit note, before the set-off and after it', async () => {
		const biz = await business();
		const bill = await shop.bill(biz, 1_000, '2026-11-02');
		await shop.order('lowered', biz, 2_000);
		const lower = async (taxableINR: number) => {
			shop.minute();
			return service(app, ExpenseBillsService).creditNote(
				bill.id,
				ExpenseBillCreditNoteWrite.parse({
					number: `CN/${key().slice(0, 6)}`,
					date: '2026-11-18',
					lines: [{ line: 0, taxableINR }],
					version: (await shop.billNow(bill.id)).version,
				}),
				owner,
			);
		};
		await lower(100);
		expect(await agree()).toMatchObject({ [biz]: { owesUs: 2_000, weOwe: 1_062 } });
		expect(await refusal(shop.record(biz, 1_062.01))).toBe('setoff_moreThanSmallerBalance');
		const row = await shop.record(biz, 1_062);
		// They lower the settled bill later: it is overpaid by that much, and the business owes it to us.
		await lower(200);
		expect(await shop.left(bill.id)).toBe(-236);
		expect((await agree())[biz]).toEqual({ owesUs: 938, weOwe: -236 });
		// Nothing of a new bill can be set off past what we owe on all of them together.
		await shop.bill(biz, 500, '2026-11-15');
		expect((await agree())[biz]).toEqual({ owesUs: 938, weOwe: 354 });
		expect(await refusal(shop.record(biz, 355))).toBe('setoff_moreThanSmallerBalance');
		const second = await shop.record(biz, 354);
		await agree();
		await shop.undo(biz, row);
		expect((await agree())[biz]).toEqual({ owesUs: 1_646, weOwe: 1_062 });
		await shop.undo(biz, second);
		expect((await agree())[biz]).toEqual({ owesUs: 2_000, weOwe: 1_416 });
	});

	it('leaves the supplier’s advance out of what can be set off, and counts one set against the bill', async () => {
		const biz = await business();
		const bill = await shop.bill(biz, 1_000, '2026-11-02');
		await shop.order('ahead', biz, 2_000);
		const advances = service(app, SupplierPrepaymentsService);
		await advances.payAdvance(
			biz,
			SupplierAdvanceWrite.parse({
				amountINR: 300,
				paidOn: '2026-11-18',
				mode: 'bank_transfer',
				requestKey: key(),
			}),
			{ id: shop.bankId },
			owner,
		);
		const choices = await shop.setOffs.choices(biz, TODAY);
		expect(choices).toMatchObject({ weOweINR: 880, advanceINR: 300, mostINR: 880 });
		expect(await refusal(shop.record(biz, 900))).toBe('setoff_moreThanSmallerBalance');
		shop.minute();
		await advances.setOff(
			bill.id,
			ExpenseBillSetOffWrite.parse({
				amountINR: 300,
				date: TODAY,
				version: (await shop.billNow(bill.id)).version,
			}),
			owner,
		);
		await shop.record(biz, 880);
		expect(await shop.left(bill.id)).toBe(0);
		expect((await agree())[biz]).toEqual({ owesUs: 1_120, weOwe: 0 });
	});

	it('leaves out what is owed in another currency, on either side, and says which paper', async () => {
		const biz = await business();
		await shop.bill(biz, 1_000, '2026-11-02');
		await shop.order('rupees', biz, 500);
		await shop.order('dollars', biz, 900);
		await OrderModel.updateOne({ _id: 'dollars' }, { $set: { currency: 'USD' } });
		const choices = await shop.setOffs.choices(biz, TODAY);
		expect(choices).toMatchObject({ owesUsINR: 500, mostINR: 500 });
		expect(choices.leftOut).toEqual([{ id: 'dollars', number: 'ST-dollars', why: 'currency' }]);
		expect(await refusal(shop.record(biz, 100, { orders: [{ orderId: 'dollars', amountINR: 100 }] }))).toBe(
			'setoff_paper_currency',
		);
		expect(await refusal(shop.record(biz, 501))).toBe('setoff_moreThanSmallerBalance');
		await shop.record(biz, 500);
		await agree();
	});

	it('stands beside our credit note and its refund, and is not undone under a refund already given', async () => {
		const biz = await business();
		await shop.bill(biz, 5_000, '2026-11-02');
		await shop.order('credit', biz, 2_100);
		const returns = service(app, ReturnsService);
		const credit = async (orderId: string, lowerByINR: number) => {
			shop.minute();
			const draft = await returns.priceAdjustment(
				orderId,
				PriceAdjustmentWrite.parse({
					lines: [{ lineId: `${orderId}_1`, lowerByINR }],
					reason: 'Agreed lower',
					refundTo: 'customer_account',
				}),
				OWNER_ID,
			);
			return returns.issue(draft.id, draft.version, OWNER_ID);
		};
		await credit('credit', 100);
		expect((await agree())[biz]?.owesUs).toBe(2_000);
		const row = await shop.record(biz, 2_000);
		expect((await agree())[biz]).toEqual({ owesUs: 0, weOwe: 3_900 });
		// A price agreed lower once the invoice is settled: the money stays on the business's account, as ours to give back.
		const note = await credit('credit', 300);
		expect((await agree())[biz]).toEqual({ owesUs: -300, weOwe: 3_900 });
		const paid = (await payments.listByOrder('credit')).find((payment) => payment.method === 'setOff');
		const kept = await new MongoCreditNoteRepository().get(note.id);
		// Undone, the order is owed again, less the credit note.
		expect([paid?.refundedINR ?? 0, kept?.refund?.status]).toEqual([0, 'kept']);
		await shop.undo(biz, row);
		expect((await agree())[biz]).toEqual({ owesUs: 1_700, weOwe: 5_900 });
	});

	it('goes on standing when a cheque that paid the rest of the invoice bounces', async () => {
		const biz = await business();
		await shop.bill(biz, 1_000, '2026-11-02');
		await shop.order('cheque', biz, 1_500);
		await shop.record(biz, 600);
		shop.minute();
		const receipt = await service(app, BusinessReceiptsService).record(
			biz,
			BusinessReceiptWrite.parse({
				amountINR: 900,
				method: 'bankTransfer',
				reference: 'Cheque 001122',
				receivedOn: TODAY,
			}),
			ACTOR,
		);
		expect((await agree())[biz]).toEqual({ owesUs: 0, weOwe: 580 });
		shop.minute();
		await service(app, ReceiptUndoService).receiptBounced(
			biz,
			receipt.documentId,
			ReceiptBounced.parse({ returnedOn: TODAY, reason: 'Funds insufficient' }),
			owner,
			ACTOR,
		);
		expect((await agree())[biz]).toEqual({ owesUs: 900, weOwe: 580 });
		expect(await shop.due('cheque')).toBe(900);
		await shop.record(biz, 580);
		expect((await agree())[biz]).toEqual({ owesUs: 320, weOwe: 0 });
	});

	it('is still recorded for a business on hold, blocked, or that stopped buying from us or selling to us', async () => {
		for (const standing of ['creditOnHold', 'blocked'] as const) {
			const biz = await business();
			await shop.bill(biz, 1_000, '2026-11-02');
			await shop.order(standing, biz, 400);
			await shop.businesses.setStanding(biz, { standing, reason: 'Pays late' } as never, OWNER_ID);
			await shop.record(biz, 400);
			expect((await agree())[biz]).toEqual({ owesUs: 0, weOwe: 780 });
		}
	});

	it('undoes one recorded before set-offs entered the books: its two rows, and nothing in the books', async () => {
		const biz = await shop.business();
		await shop.bill(biz, 1_000, '2026-11-02');
		await shop.order('legacy', biz, 1_000);
		const documentId = `jv_${key()}`;
		for (const side of ['receivable', 'payable'] as const)
			await shop.ledger.append(
				LedgerEntry.parse({
					id: `led_${key()}`,
					businessId: biz,
					side,
					kind: 'setOff',
					amountINR: -250,
					documentType: 'journal',
					documentId,
					documentNumber: 'JV/26-27/900001',
					note: 'Agreed',
					at: '2026-11-10T06:00:00.000Z',
					by: OWNER_ID,
				}),
			);
		expect([await shop.businesses.receivableINR(biz), await shop.businesses.payableINR(biz)]).toEqual([750, 930]);
		// The supplier's page, its statement and a new set-off say the 930 the business page says.
		const page = await service(app, SuppliersService).summary(biz);
		expect([page.owedINR, page.statement.at(-1)?.balanceINR]).toEqual([930, 930]);
		expect(await shop.setOffs.choices(biz, TODAY)).toMatchObject({ weOweINR: 930 });
		const before = await shop.trial(TODAY);
		const undone = await shop.setOffs.undo(biz, documentId, { reason: 'Settled by payments', on: null }, ACTOR);
		expect(undone.map((row) => [row.side, row.amountINR]).sort()).toEqual([
			['payable', 250],
			['receivable', 250],
		]);
		expect(undone[0]?.documentNumber).toMatch(/^JV\//);
		expect(await shop.trial(TODAY)).toEqual(before);
		everyone.push(biz);
		expect((await agree())[biz]).toEqual({ owesUs: 1_000, weOwe: 1_180 });
		expect(await LedgerEntryModel.countDocuments({ businessId: biz, kind: 'reversal' })).toBe(2);
	});

	it('is refused until the books are set up, and its undo when its entry is gone from them', async () => {
		const biz = await business();
		await shop.bill(biz, 1_000, '2026-11-02');
		await shop.order('entry', biz, 500);
		const row = await shop.record(biz, 500);
		const books = service(app, LedgerService);
		const gone = vi.spyOn(books, 'undoByKeys').mockResolvedValue(null as never);
		expect(await refusal(shop.undo(biz, row))).toBe('setoff_entry_missing');
		gone.mockRestore();
		await agree();
	});
});
