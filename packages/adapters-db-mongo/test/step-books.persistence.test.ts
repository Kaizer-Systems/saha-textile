import { afterEach, describe, expect, it, vi } from 'vitest';

import { listAdvancesReadWrongly } from '../src/migrations/advances-read-wrongly';
import { listDebtsLeftOnAdvances } from '../src/migrations/debts-left-on-advances';
import { compareBooksStartWithImport } from '../src/migrations/books-start-with-import';
import { fillCounterBillLineCategories } from '../src/migrations/counter-bill-line-categories';
import { startNewDatabaseWithFeaturesOn } from '../src/migrations/features-at-start';
import { giveFixedAssetLedgersTheirRoles } from '../src/migrations/fixed-asset-ledgers';
import { BooksImportModel } from '../src/models/bank.model';
import { CompanyProfileModel, FeatureSwitchesModel, GstRegistrationModel } from '../src/models/company.model';
import { FixedAssetModel, OrderModel, ProductModel } from '../src/models/index';
import { LedgerModel, TaxInvoiceModel } from '../src/models/ledger.model';
import { PaymentModel } from '../src/models/orders-build.model';
import { RefundVoucherModel } from '../src/models/returns.model';

import { hasMongoEnv } from './mongo-test-env';
import { allStored, type Doc, everything, meanwhile, ownDatabase, put, stored } from './own-database';
import {
	AT,
	chart,
	groupRow,
	journal,
	ledgerRow,
	paymentRow,
	refundVoucherRow,
	registrationRow,
	taxInvoiceRow,
} from './row-fixtures';

/**
 * Release steps 0059 (features of a new database), 0071 (categories on counter bill lines), 0088 (fixed asset ledgers,
 * the parts its own suite does not reach), 0096 (the books' first day against the opening balances) and 0105 (advances
 * an entry counted after their receipt was taken back).
 */
describe.skipIf(!hasMongoEnv())('the books from before (integration, rs0)', () => {
	ownDatabase('books_steps');
	afterEach(() => vi.restoreAllMocks());

	describe('step 0105: advances read wrongly', () => {
		const none = 'no invoice, debit note or receipt used an advance whose receipt had been taken back';
		const books = () =>
			chart(
				[],
				[
					ledgerRow('adv', { roles: ['customer_advances'], nature: 'liability' }),
					ledgerRow('deb', { roles: ['debtors_control'] }),
					ledgerRow('bank'),
				],
			);
		const day = (n: number) => `2026-12-${String(n).padStart(2, '0')}T06:00:00.000Z`;
		const receipt = (id: string, n: number, lines: Parameters<typeof journal>[1], over: Doc = {}) =>
			journal(`jv_${id}`, lines, {
				idempotencyKey: `receipt:${id}`,
				source: { type: 'orderPayment', id, number: null },
				createdAt: day(n),
				...over,
			});

		it('finds nothing without a ledger for advances, or where no receipt was taken back', async () => {
			expect(await listAdvancesReadWrongly()).toBe(none);
			await books();
			await put(PaymentModel, paymentRow('p1', 'o1', 1_000));
			await receipt('p1', 1, [
				['bank', 100_000, 0],
				['adv', 0, 100_000],
			]);
			expect(await listAdvancesReadWrongly()).toBe(none);
		});

		it('names each entry after the taking back that still counted the money, and what is short now', async () => {
			await books();
			await put(OrderModel, {
				_id: 'o1',
				orderNumber: 'ST-1',
				currency: 'INR',
				lines: [],
				subtotalINR: 0,
				subtotalPaid: 0,
				totalINR: 0,
				totalPaid: 0,
				status: 'placed',
				moneyLeft: { usedOn: [{ orderId: 'o9', orderNumber: 'ST-9', paymentId: 'p9', amountINR: 1, at: AT }] },
			});
			await put(PaymentModel, paymentRow('p1', 'o1', 1_000, { state: 'void' }), paymentRow('p2', 'o1', 700));
			// 1 Dec: ₹1,000 on account; 2 Dec: taken back; 3 Dec: the invoice of ₹1,050 used the ₹1,000 all the same.
			await receipt(
				'p1',
				1,
				[
					['bank', 100_000, 0],
					['adv', 0, 100_000],
				],
				{ reversedById: 'jv_undo' },
			);
			await journal(
				'jv_undo',
				[
					['adv', 100_000, 0],
					['bank', 0, 100_000],
				],
				{ reversalOfId: 'jv_p1', createdAt: day(2) },
			);
			await put(TaxInvoiceModel, taxInvoiceRow('i1', 'o1'));
			await journal(
				'jv_i1',
				[
					['adv', 100_000, 0],
					['deb', 5_000, 0],
					['sales', 0, 105_000],
				],
				{ idempotencyKey: 'taxInvoice:i1', createdAt: day(3) },
			);
			// 4 Dec: the next ₹700 went to the customer's balance: ₹700 of the ₹1,000 short should have filled the advance.
			await receipt('p2', 4, [
				['bank', 70_000, 0],
				['deb', 0, 70_000],
			]);

			// Another order, gone since: its receipt taken back by an entry of its own, and the invoice before that.
			await put(PaymentModel, paymentRow('p5', 'o5', 200, { state: 'void' }));
			await receipt(
				'p5',
				1,
				[
					['bank', 20_000, 0],
					['adv', 0, 20_000],
				],
				{ reversedById: 'jv_p5_undo' },
			);
			await journal(
				'jv_p5_undo',
				[
					['adv', 20_000, 0],
					['bank', 0, 20_000],
				],
				{ createdAt: day(5) },
			);
			// And one whose money was only taken back.
			await put(PaymentModel, paymentRow('p6', 'o6', 50, { state: 'void' }));
			await receipt(
				'p6',
				1,
				[
					['bank', 5_000, 0],
					['adv', 0, 5_000],
				],
				{ reversedById: 'jv_p6_undo' },
			);
			await journal(
				'jv_p6_undo',
				[
					['adv', 5_000, 0],
					['bank', 0, 5_000],
				],
				{ createdAt: day(2) },
			);
			await put(TaxInvoiceModel, taxInvoiceRow('i5', 'o5'));
			await journal(
				'jv_i5',
				[
					['adv', 20_000, 0],
					['sales', 0, 20_000],
				],
				{
					idempotencyKey: 'taxInvoice:i5',
					createdAt: day(6),
				},
			);

			// And one that gave ₹30 of its ₹80 back before the receipt was taken back: a refund uses nothing by mistake.
			await put(PaymentModel, paymentRow('p7', 'o7', 80, { state: 'void' }));
			await receipt(
				'p7',
				1,
				[
					['bank', 8_000, 0],
					['adv', 0, 8_000],
				],
				{ reversedById: 'jv_p7_undo' },
			);
			await put(RefundVoucherModel, refundVoucherRow('r7', 'o7', 30, { paymentId: 'p7' }));
			await journal(
				'jv_r7',
				[
					['adv', 3_000, 0],
					['bank', 0, 3_000],
				],
				{ idempotencyKey: 'refundVoucher:r7', createdAt: day(2) },
			);
			await journal(
				'jv_p7_undo',
				[
					['adv', 8_000, 0],
					['bank', 0, 8_000],
				],
				{ createdAt: day(3) },
			);

			const before = await everything();
			expect(await listAdvancesReadWrongly()).toBe(
				'FOR THE ACCOUNTANT: a receipt on these orders was taken back, and an entry after it still counted its money: ' +
					'order ST-1: JV/jv_i1 by ₹1000.00, JV/jv_p2 by ₹700.00; Customer advances is short by ₹1000.00 for it now. Also ' +
					'order o5: JV/jv_i5 by ₹200.00; Customer advances is short by ₹200.00 for it now. ' +
					'Post them on Accounts › Periods and locks moves what is short to Customers, where it is owed. Nothing was changed',
			);
			// Step 0137 names the same debts, whichever entry read the advance wrongly.
			const list = (orders: string) =>
				`FOR THE ACCOUNTANT: a payment on these orders was taken back after its money was used, and what the customer owes again still sits on Customer advances: ${orders}. Post them on Accounts › Periods and locks owes each again on Customers. Nothing was changed`;
			// Order o7's ₹30 went back to the customer before the cheque bounced: they owe it, invoice or no invoice.
			expect(await listDebtsLeftOnAdvances()).toBe(
				list('order ST-1 ₹1000.00; order o5 ₹200.00; order o7 ₹30.00'),
			);
			expect(await everything()).toEqual(before);

			// Owed again on Customers since: nothing is short for that order any more, and no entry is named for it anew.
			await journal(
				'jv_p5_owed',
				[
					['deb', 20_000, 0],
					['adv', 0, 20_000],
				],
				{
					idempotencyKey: 'receipt:p5:owed:1',
					source: { type: 'orderPayment', id: 'p5', number: null },
					createdAt: day(6),
				},
			);
			expect(await listDebtsLeftOnAdvances()).toBe(list('order ST-1 ₹1000.00; order o7 ₹30.00'));
			expect(await listAdvancesReadWrongly()).toContain(
				'order o5: JV/jv_i5 by ₹200.00; Customer advances is short by ₹0.00 for it now',
			);
		});

		it('step 0137: says what is certain, and apart what is short for another reason', async () => {
			const none = 'no payment taken back left its debt on Customer advances';
			expect(await listDebtsLeftOnAdvances()).toBe(none);
			await books();
			// Taken back before any invoice: nothing is owed.
			await put(PaymentModel, paymentRow('p1', 'o1', 300, { state: 'void' }));
			expect(await listDebtsLeftOnAdvances()).toBe(none);
			// ₹300 never reached the books, and the invoice took ₹500 for it all the same.
			await put(TaxInvoiceModel, taxInvoiceRow('i1', 'o1'));
			await journal(
				'jv_i1',
				[
					['adv', 50_000, 0],
					['sales', 0, 50_000],
				],
				{ idempotencyKey: 'taxInvoice:i1', createdAt: day(3) },
			);
			expect(await listDebtsLeftOnAdvances()).toContain(
				'order o1 ₹300.00 (and ₹200.00 short for another reason, to be looked at). Post them',
			);
		});

		it('reads a receipt undone by an entry apart, and a chart with no ledger for debtors', async () => {
			await chart([], [ledgerRow('adv', { roles: ['customer_advances'] }), ledgerRow('bank')]);
			await put(PaymentModel, paymentRow('p1', 'o1', 100, { state: 'void' }), paymentRow('p2', 'o1', 40));
			await receipt(
				'p1',
				1,
				[
					['bank', 10_000, 0],
					['adv', 0, 10_000],
				],
				{ reversedById: 'jv_none' },
			);
			await receipt('p2', 2, [
				['bank', 4_000, 0],
				['adv', 0, 4_000],
			]);
			await journal(
				'jv_p2_void',
				[
					['adv', 4_000, 0],
					['bank', 0, 4_000],
				],
				{
					idempotencyKey: 'receipt:p2:void',
					createdAt: day(3),
				},
			);
			// Nothing held after 2 of the 3 receipts went; p1's undoing cannot be read, so its ₹100 stands.
			await put(TaxInvoiceModel, taxInvoiceRow('i1', 'o1'));
			await journal(
				'jv_i1',
				[
					['adv', 14_000, 0],
					['sales', 0, 14_000],
				],
				{
					idempotencyKey: 'taxInvoice:i1',
					createdAt: day(4),
				},
			);
			expect(await listAdvancesReadWrongly()).toContain(
				'order o1: JV/jv_i1 by ₹40.00; Customer advances is short by ₹40.00 for it now',
			);
		});
	});

	describe('step 0096: the day the books start', () => {
		const profile = (over: Doc = {}) =>
			put(CompanyProfileModel, { _id: 'company', booksStartOn: '2026-04-01', ...over });
		const brought = (id: string, startOn: string, over: Doc = {}) =>
			put(BooksImportModel, {
				_id: id,
				source: 'tally_xml',
				fileName: 'balances.xml',
				startOn,
				locationId: 'loc',
				voucherId: 'v',
				ledgersMade: [],
				debitPaise: 1,
				createdBy: null,
				createdAt: AT,
				undoneAt: null,
				...over,
			});
		const opening = (date: string) =>
			journal(
				'jv_open',
				[
					['a', 1, 0],
					['b', 0, 1],
				],
				{ kind: 'opening', date },
			);

		it('says when no day is set', async () => {
			const unset = 'no books start day is set yet: Settings › Company asks for it';
			expect(await compareBooksStartWithImport()).toBe(unset);
			await profile({ booksStartOn: null });
			expect(await compareBooksStartWithImport()).toBe(unset);
		});

		it('compares it with the opening balances that stand', async () => {
			await profile();
			const right = 'the books start on 2026-04-01, which nobody has confirmed, as the opening balances have it';
			expect(await compareBooksStartWithImport()).toBe(right);
			await brought('undone', '2025-04-01', { undoneAt: AT });
			await brought('same', '2026-04-01');
			expect(await compareBooksStartWithImport()).toBe(right);
			await BooksImportModel.collection.updateOne({ _id: 'same' } as never, { $set: { startOn: '2026-07-01' } });
			expect(await compareBooksStartWithImport()).toBe(
				'FOR A PERSON: Settings › Company says the books start on 2026-04-01, which nobody has confirmed, but the opening balances were brought in for books starting on 2026-07-01. Set the right day there. Nothing was changed',
			);
			await CompanyProfileModel.collection.updateOne({ _id: 'company' } as never, {
				$set: { booksStartConfirmedAt: AT },
			});
			expect(await compareBooksStartWithImport()).toContain(
				'the books start on 2026-04-01, but the opening balances were brought in',
			);
		});

		it('compares a day nobody confirmed with the opening entry, where nothing was brought in', async () => {
			await profile();
			await opening('2026-06-30');
			const before = await everything();
			expect(await compareBooksStartWithImport()).toBe(
				'FOR A PERSON: Settings › Company says the books start on 2026-04-01, which nobody has confirmed; the opening balances give 2026-07-01. Set the right day there. Nothing was changed',
			);
			expect(await everything()).toEqual(before);
			await CompanyProfileModel.collection.updateOne({ _id: 'company' } as never, {
				$set: { booksStartConfirmedAt: AT },
			});
			expect(await compareBooksStartWithImport()).toBe(
				'the books start on 2026-04-01, as the opening balances have it',
			);
		});
	});

	describe('step 0059: the features a new database starts with', () => {
		const saved = () => stored(FeatureSwitchesModel, 'features');

		it('switches them on once in a new database', async () => {
			expect(await startNewDatabaseWithFeaturesOn()).toBe(
				'a new database: Settings › Features starts with tax_invoices on',
			);
			const first = await saved();
			expect(first?.on).toMatchObject({ tax_invoices: true });
			expect(Object.entries(first?.on as Doc).filter(([, on]) => on)).toEqual([['tax_invoices', true]]);
			expect(await startNewDatabaseWithFeaturesOn()).toBe(
				'Settings › Features is already saved here: left as it is (tax_invoices not touched)',
			);
			expect(await saved()).toEqual(first);
		});

		it('leaves a database in use for a person to answer', async () => {
			const asks =
				') and Settings › Features was never saved: left as it is, and Worklist › Setup to finish asks for tax_invoices';
			await put(OrderModel, { _id: 'o1' });
			expect(await startNewDatabaseWithFeaturesOn()).toBe(`this database is in use (it has orders${asks}`);
			await put(GstRegistrationModel, registrationRow('reg', '19DBYPS6736R1ZZ'));
			expect(await startNewDatabaseWithFeaturesOn()).toBe(
				`this database is in use (it has a GST registration${asks}`,
			);
			expect(await saved()).toBeNull();
		});

		it('leaves what a person or another runner saves meanwhile, and stops when the server refuses', async () => {
			const meanwhile = 'Settings › Features was saved meanwhile: left as it is (tax_invoices not touched)';
			const look = (value: unknown) =>
				vi.spyOn(FeatureSwitchesModel, 'exists').mockReturnValueOnce({ exec: async () => value } as never);
			await put(FeatureSwitchesModel, { _id: 'features', on: {} });
			look(null);
			expect(await startNewDatabaseWithFeaturesOn()).toBe(meanwhile);
			expect((await saved())?.on).toEqual({});
			const refuse = (code: number) =>
				vi.spyOn(FeatureSwitchesModel, 'updateOne').mockReturnValueOnce({
					exec: () => Promise.reject(Object.assign(new Error('refused'), { code })),
				} as never);
			look(null);
			refuse(11000);
			expect(await startNewDatabaseWithFeaturesOn()).toBe(meanwhile);
			look(null);
			refuse(13);
			await expect(startNewDatabaseWithFeaturesOn()).rejects.toThrow('refused');
		});
	});

	describe('step 0088: fixed asset ledgers', () => {
		it('gives one its role in the singular, counts none it has by its key, and names several assets', async () => {
			await chart(
				[groupRow('fixed', { systemKey: 'fixed_assets' })],
				[
					ledgerRow('veh', { name: 'Vehicles', groupId: 'fixed' }),
					// Before roles: known by its key, with no list of roles.
					ledgerRow('soft', {
						name: 'Software',
						groupId: 'fixed',
						systemKey: 'fixed_asset_software',
						roles: undefined,
					}),
					ledgerRow('comp', { name: 'My computers', groupId: 'fixed', roles: ['fixed_asset_computers'] }),
				],
			);
			const asset = (tag: string, over: Doc) =>
				put(FixedAssetModel, { _id: tag, tag, name: `Asset ${tag}`, ...over });
			await asset('FA-2', { status: 'disposed', disposal: null });
			await asset('FA-1', { status: 'disposed' });
			await asset('FA-3', { status: 'active', method: 'wdv', residualINR: 0 });
			await asset('FA-4', { status: 'active', method: 'wdv', residualINR: -1 });
			await asset('FA-5', { status: 'active', method: 'slm', residualINR: 0 });
			const answers =
				"2 disposed assets have no entry in the books, to be posted or named on the asset's page: FA-1 Asset FA-1; FA-2 Asset FA-2; " +
				'2 written-down-value assets have no residual value, to be given one or moved to straight line: FA-3 Asset FA-3; FA-4 Asset FA-4';
			expect(await giveFixedAssetLedgersTheirRoles()).toBe(`gave 1 fixed asset ledger a role; ${answers}`);
			expect((await allStored(LedgerModel)).map((row) => [row._id, row.roles])).toEqual([
				['comp', ['fixed_asset_computers']],
				['soft', ['fixed_asset_software']],
				['veh', ['fixed_asset_vehicles']],
			]);
			const before = await everything();
			expect(await giveFixedAssetLedgersTheirRoles()).toBe(`gave 0 fixed asset ledgers a role; ${answers}`);
			expect(await everything()).toEqual(before);
		});
	});

	describe('step 0071: categories on the lines of counter bills', () => {
		const right = "every counter bill's lines have their products' categories";
		const bill = (id: string, lines: Doc[] | undefined, channel = 'counter') =>
			put(OrderModel, { _id: id, channel, lines });
		const linesOf = async (id: string) =>
			((await stored(OrderModel, id))?.lines as Doc[]).map((line) => [
				line.lineId,
				line.categoryIds,
				line.mainCategoryId,
			]);

		it('fills the lines that have none from their products, once', async () => {
			expect(await fillCounterBillLineCategories()).toBe(right);
			await put(
				ProductModel,
				{ _id: 'saree', categoryIds: ['cat_silk', 'cat_new'] },
				{ _id: 'bare', categoryIds: [] },
				{ _id: 'older' },
			);
			await bill('b1', [
				{ lineId: 'a', productId: 'saree', categoryIds: [] },
				{ lineId: 'b', productId: 'saree', categoryIds: null },
				{ lineId: 'c', productId: 'saree' },
				{ lineId: 'd', productId: 'saree', categoryIds: ['cat_as_sold'], mainCategoryId: 'cat_as_sold' },
				{ lineId: 'e', categoryIds: [] },
				{ lineId: 'f', productId: 'bare', categoryIds: [] },
			]);
			await bill('b2', [{ lineId: 'a', productId: 'saree', categoryIds: [] }]);
			await bill('b3', [
				{ lineId: 'a', productId: 'gone' },
				{ lineId: 'b', productId: 'older' },
			]);
			await bill('b4', undefined);
			await bill('web', [{ lineId: 'a', productId: 'saree', categoryIds: [] }], 'online');
			const left = '; 3 lines stayed without a category (the product is gone or has none)';
			expect(await fillCounterBillLineCategories()).toBe(
				`4 lines on 2 counter bills got the categories of their products${left}`,
			);
			const silk = [['cat_silk', 'cat_new'], 'cat_silk'];
			expect(await linesOf('b1')).toEqual([
				['a', ...silk],
				['b', ...silk],
				['c', ...silk],
				['d', ['cat_as_sold'], 'cat_as_sold'],
				['e', [], undefined],
				['f', [], undefined],
			]);
			expect(await linesOf('b2')).toEqual([['a', ...silk]]);
			expect(await linesOf('web')).toEqual([['a', [], undefined]]);
			const before = await everything();
			expect(await fillCounterBillLineCategories()).toBe(`${right}${left}`);
			expect(await everything()).toEqual(before);
		});

		it('counts only the lines it fills itself, and leaves a bill somebody else filled first as it is', async () => {
			await put(ProductModel, { _id: 'saree', categoryIds: ['cat_silk'] });
			const saved = new Date(AT);
			const empty = (lineId: string) => ({ lineId, productId: 'saree', categoryIds: [] });
			const filled = (lineId: string) => ({ ...empty(lineId), categoryIds: ['cat_theirs'] });
			await put(
				OrderModel,
				{ _id: 'b1', channel: 'counter', updatedAt: saved, lines: [empty('a')] },
				{ _id: 'b2', channel: 'counter', updatedAt: saved, lines: [empty('a'), empty('b'), empty('c')] },
			);
			// The app saves both bills between this step's reading of the products and its first write.
			meanwhile(ProductModel, 'findOne', {
				after: async () => {
					const write = (_id: string, lines: Doc[]) =>
						OrderModel.collection.updateOne({ _id } as never, { $set: { lines } });
					await write('b1', [filled('a')]);
					await write('b2', [filled('a'), empty('b'), empty('c')]);
				},
			});
			expect(await fillCounterBillLineCategories()).toBe(
				'2 lines on 1 counter bill got the categories of their products',
			);
			expect(await stored(OrderModel, 'b1')).toMatchObject({ updatedAt: saved, lines: [filled('a')] });
			expect(await linesOf('b2')).toEqual([
				['a', ['cat_theirs'], undefined],
				['b', ['cat_silk'], 'cat_silk'],
				['c', ['cat_silk'], 'cat_silk'],
			]);
		});

		it('says one line and one bill in the singular, and counts none of a bill gone meanwhile', async () => {
			await put(ProductModel, { _id: 'saree', categoryIds: ['cat_silk'] });
			await bill('b1', [
				{ lineId: 'a', productId: 'saree' },
				{ lineId: 'b', productId: 'gone' },
			]);
			const left = '; 1 line stayed without a category (the product is gone or has none)';
			const read = ProductModel.findOne.bind(ProductModel);
			vi.spyOn(ProductModel, 'findOne').mockImplementationOnce(((filter: never) => ({
				select: () => ({
					lean: () => ({
						exec: async () => {
							await OrderModel.collection.deleteOne({ _id: 'b1' } as never);
							return read(filter).lean().exec();
						},
					}),
				}),
			})) as never);
			expect(await fillCounterBillLineCategories()).toBe(`${right}${left}`);
			await bill('b1', [
				{ lineId: 'a', productId: 'saree' },
				{ lineId: 'b', productId: 'gone' },
			]);
			expect(await fillCounterBillLineCategories()).toBe(
				`1 line on 1 counter bill got the categories of their products${left}`,
			);
		});
	});
});
