import { AccountsListQuery, type JournalVoucher, TaxInvoice, VoucherDraft } from '@saha-textile/contracts';
import { beforeAll, describe, expect, it } from 'vitest';

import { InsightOrderChangeModel, OrderModel, SupplierModel } from '../src/models/index';
import { INVOICED_LINE_KEY } from '../src/models/guarded-indexes';
import { TaxInvoiceModel, VoucherDraftModel } from '../src/models/ledger.model';
import { LedgerEntryModel, PaymentModel } from '../src/models/orders-build.model';
import { MongoAccountsListsReader } from '../src/repositories/accounts-lists.reader';
import { MongoGeneralLedgerRepository, MongoTaxInvoiceRepository } from '../src/repositories/ledger.repository';
import { MongoTransactionManager } from '../src/transaction-manager';

import { hasMongoEnv } from './mongo-test-env';
import { type Doc, ownDatabase, put, stored } from './own-database';
import { AT, invoiceLineRow, journal, orderRow, paymentRow, taxInvoiceRow } from './row-fixtures';

/** Entries in the books by what they stand for, drafts posted once, one invoice per order line, and what a receipt settled. */
describe.skipIf(!hasMongoEnv())('the journal, drafts, invoices and receipts (integration, rs0)', () => {
	ownDatabase('journal');
	const books = new MongoGeneralLedgerRepository();
	const transactions = new MongoTransactionManager();
	const ids = (vouchers: readonly JournalVoucher[]) => vouchers.map((voucher) => voucher.id);
	const lines = [
		['cash', 5_000, 0],
		['sales', 0, 5_000],
	] as const;
	const source = (type: string, id: string) => ({ source: { type, id, number: null } });

	it('lists what still stands from before the books started, without the opening balances', async () => {
		const EVE = '2026-03-31';
		await journal('jv1', lines, { date: '2026-03-10' });
		await journal('jv2', lines, { date: '2026-03-11', reversedById: 'jv3' });
		await journal('jv3', lines, { date: '2026-03-12', reversalOfId: 'jv2' });
		await journal('jv4', lines, { date: EVE, kind: 'opening' });
		await journal('jv5', lines, { date: EVE, ...source('import', 'run1') });
		await journal('jv6', lines, { date: EVE });
		await journal('jv7', lines, { date: '2026-03-20', kind: 'opening' });
		await journal('jv8', lines, { date: '2026-03-21', ...source('import', 'run2') });
		await journal('jv9', lines, { date: '2026-03-22', replaced: true });
		// Kept without the two fields at all: neither undone nor an undoing.
		await journal('jv0', lines, { date: '2026-03-01', reversedById: undefined, reversalOfId: undefined });
		await journal('late', lines, { date: '2026-04-01' });
		const query = { from: '2026-01-01', to: EVE, kinds: [], search: '', page: 1, pageSize: 10 };
		const before = await books.listVouchers({ ...query, standingBefore: EVE });
		expect([ids(before.items), before.total]).toEqual([['jv6', 'jv8', 'jv7', 'jv1', 'jv0'], 5]);
		expect((await books.listVouchers(query)).total).toBe(9);
	});

	it('finds the entries of one document, and the ones that still stand of several kinds in a period', async () => {
		await journal('jv1', lines, { ...source('invoice', 'ti1'), createdAt: '2026-12-03T06:00:00.000Z' });
		await journal('jv2', lines, { ...source('invoice', 'ti1'), createdAt: '2026-12-01T06:00:00.000Z' });
		await journal('jv3', lines, source('receipt', 'ti1'));
		await journal('jv4', lines, { ...source('receipt', 'rc1'), date: '2026-12-05' });
		await journal('jv5', lines, { ...source('receipt', 'rc2'), date: '2026-12-02', reversedById: 'jv6' });
		await journal('jv6', lines, { ...source('receipt', 'rc2'), date: '2026-12-02', reversalOfId: 'jv5' });
		await journal('jv7', lines, { ...source('receipt', 'rc3'), date: '2026-12-02', replaced: true });
		await journal('jv8', lines, { ...source('receipt', 'rc4'), date: '2027-01-01' });
		await journal('jv9', lines, { ...source('expense', 'eb1'), date: '2026-12-02' });
		expect(ids(await books.vouchersOfSource('invoice', 'ti1'))).toEqual(['jv2', 'jv1']);
		expect(
			ids(await transactions.withTransaction((context) => books.vouchersOfSource('receipt', 'ti1', context))),
		).toEqual(['jv3']);
		expect(await books.vouchersOfSource('invoice', 'ti2')).toEqual([]);
		expect(ids(await books.standingFrom(['invoice', 'receipt'], '2026-12-01', '2026-12-31'))).toEqual([
			'jv1',
			'jv2',
			'jv3',
			'jv4',
		]);
		expect(await books.standingFrom([], '2026-12-01', '2026-12-31')).toEqual([]);
		// Those whose document's own month was shut, by the day kept beside the entry's.
		await journal('jv10', lines, { ...source('receipt', 'rc5'), date: '2026-12-01', ownDate: '2026-11-20' });
		expect(ids(await books.standingFrom(['receipt'], '2026-12-01', '2026-12-31', { moved: true }))).toEqual([
			'jv10',
		]);
	});

	it('gives a draft to the first posting only', async () => {
		const draft = VoucherDraft.parse({
			id: 'd1',
			kind: 'journal',
			date: '2026-12-01',
			createdAt: AT,
			updatedAt: AT,
		});
		await books.saveDraft(draft, null);
		const posting = (voucherId: string) => ({
			voucherId,
			number: `JV/${voucherId}`,
			at: '2026-12-02T06:00:00.000Z',
		});
		const first = await transactions.withTransaction((context) => books.claimDraft('d1', posting('jv1'), context));
		expect(first).toEqual({
			...draft,
			postedVoucherId: 'jv1',
			postedNumber: 'JV/jv1',
			updatedAt: '2026-12-02T06:00:00.000Z',
		});
		// The second is told which entry it became; nothing changes.
		expect(await books.claimDraft('d1', posting('jv2'), {})).toEqual(first);
		expect(await books.claimDraft('gone', posting('jv3'), {})).toBeNull();
		expect((await stored(VoucherDraftModel, 'd1'))?.postedVoucherId).toBe('jv1');
	});

	describe('tax invoices', () => {
		const invoices = new MongoTaxInvoiceRepository();
		const invoice = (id: string, over: Doc = {}) => {
			const { _id, ...row } = taxInvoiceRow(id, 'o1', over);
			return TaxInvoice.parse({ ...row, id: _id });
		};
		beforeAll(async () => {
			await TaxInvoiceModel.createIndexes();
			await TaxInvoiceModel.collection.createIndex(INVOICED_LINE_KEY.key, {
				name: INVOICED_LINE_KEY.name,
				unique: true,
				partialFilterExpression: INVOICED_LINE_KEY.partialFilterExpression,
			});
			await InsightOrderChangeModel.createCollection();
		});

		it('are refused for an order line another issued invoice has, and by their own reason for a taken number', async () => {
			await invoices.insert(invoice('ti1'));
			await expect(invoices.insert(invoice('ti2'))).rejects.toThrow('tax_invoice_line_taken');
			const other = { lines: [invoiceLineRow('b')] };
			await expect(invoices.insert(invoice('ti3', { ...other, number: 'TI/ti1' }))).rejects.toThrow(
				'duplicate_tax_invoice',
			);
			await invoices.insert(invoice('ti4', other));
			await invoices.cancel('ti1', { reason: 'wrong_buyer', at: AT, by: 'adm_1' } as never);
			await invoices.insert(invoice('ti5'));
			expect((await invoices.listForOrder('o1')).map((each) => [each.id, each.status]).sort()).toEqual([
				['ti1', 'cancelled'],
				['ti4', 'issued'],
				['ti5', 'issued'],
			]);
		});
	});

	describe('Accounts › Receipts', () => {
		const reader = new MongoAccountsListsReader();
		const december = (over: Partial<AccountsListQuery> = {}) =>
			AccountsListQuery.parse({ from: '2026-12-01', to: '2026-12-31', ...over });

		it('names the orders a business’s receipt paid, and none for one kept on its account', async () => {
			const receipt = (id: string, businessId: string, over: Doc = {}): Doc => ({
				_id: id,
				businessId,
				side: 'receivable',
				kind: 'receipt',
				documentType: 'receipt',
				documentId: `doc_${id}`,
				documentNumber: `RC/${id}`,
				amountINR: -1_500,
				note: 'NEFT 5521',
				at: AT,
				by: 'adm_1',
				...over,
			});
			await put(
				LedgerEntryModel,
				receipt('r1', 'b1'),
				receipt('r2', 'b1', { note: null, amountINR: -250.5, at: '2026-12-02T06:00:00.000Z' }),
				receipt('r3', 'gone', { at: '2026-12-03T06:00:00.000Z' }),
			);
			await put(SupplierModel, { _id: 'b1', legalName: 'Boutique Nila' });
			await put(OrderModel, orderRow('o1'), orderRow('o2'));
			await put(
				PaymentModel,
				paymentRow('p1', 'o2', 500, { method: 'onAccount', receiptNumber: 'RC/r1' }),
				paymentRow('p2', 'o1', 900, { method: 'onAccount', receiptNumber: 'RC/r1' }),
				// Its order is gone: it can't be named.
				paymentRow('p3', 'o_gone', 100, { method: 'onAccount', receiptNumber: 'RC/r1' }),
				paymentRow('p4', 'o_gone', 100, { method: 'onAccount', receiptNumber: 'RC/r3' }),
			);
			const page = await reader.list('receipts', december({ chip: 'on_account' }), null);
			expect(
				page.items.map((row) => [row.number, row.date, row.party, row.against, row.reference, row.moneyInINR]),
			).toEqual([
				['RC/r3', '2026-12-03', null, null, 'NEFT 5521', 1_500],
				['RC/r2', '2026-12-02', 'Boutique Nila', null, null, 250.5],
				['RC/r1', '2026-12-01', 'Boutique Nila', 'ST-o2, ST-o1', 'NEFT 5521', 1_500],
			]);
			expect(page.total).toBe(3);
		});

		it('gives nothing for a chip the list does not have', async () => {
			await put(OrderModel, orderRow('o1'));
			await put(PaymentModel, paymentRow('p1', 'o1', 500));
			await journal('jv1', lines);
			expect((await reader.list('receipts', december(), null)).total).toBe(1);
			const receipts = await reader.list('receipts', december({ chip: 'nothing_like_it' }), null);
			expect([receipts.items, receipts.total, receipts.counts.all]).toEqual([[], 0, 1]);
			const day = await reader.dayBook(december({ chip: 'nothing_like_it' }));
			expect([day.items, day.total, day.counts.all]).toEqual([[], 0, 2]);
		});
	});
});
