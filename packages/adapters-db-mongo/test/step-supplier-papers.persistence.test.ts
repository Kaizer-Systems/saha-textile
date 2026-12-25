import { describe, expect, it } from 'vitest';

import { fillSupplierBillRegister } from '../src/migrations/supplier-bill-keys';
import { keepSuppliersOnPapers } from '../src/migrations/suppliers-on-papers';
import { listSuppliersToComplete } from '../src/migrations/suppliers-to-complete';
import { ExpenseBillModel, FeeInvoiceModel } from '../src/models/bank.model';
import { ExpenseClaimModel, PettyExpenseModel } from '../src/models/cash.model';
import { MediaAssetModel } from '../src/models/media.model';
import {
	PurchaseInvoiceModel,
	PurchaseOrderModel,
	PurchaseReturnModel,
	SupplierBillKeyModel,
	SupplierModel,
} from '../src/models/purchasing.model';

import { hasMongoEnv } from './mongo-test-env';
import { type Doc, allStored, everything, ownDatabase, put, stored } from './own-database';
import { AT } from './row-fixtures';

/** The suppliers' papers: which bill was entered already (0078), who they were printed for (0079), what is missing (0077). */
const GSTIN = '19DBYPS6736R1ZZ';
const day = (n: number) => `2026-12-${String(n).padStart(2, '0')}`;
const time = (n: number) => `${day(n)}T06:00:00.000Z`;

const supplier = (id: string, over: Doc = {}): Doc => ({
	_id: id,
	legalName: `Supplier ${id}`,
	shortName: '',
	kind: 'goods',
	gstin: null,
	pan: null,
	stateCode: '19',
	stateName: 'West Bengal',
	address: { line: '4 Mill Road', city: 'Howrah', pin: '711101' },
	phone: null,
	email: null,
	active: true,
	deletedAt: null,
	paymentTermsDays: 30,
	usesItemCodes: false,
	taxType: 'regular',
	roles: { supplier: true },
	createdAt: AT,
	updatedAt: AT,
	...over,
});

describe.skipIf(!hasMongoEnv())('supplier papers', () => {
	ownDatabase('step_supplier_papers');

	describe('0078: the register of supplier bills', () => {
		const entry = (id: string, over: Doc = {}): Doc => ({
			_id: id,
			number: null,
			status: 'draft',
			supplierId: 'sup_a',
			supplierGstin: null,
			billNumber: 'W/1',
			billNumberKey: 'W/1',
			billDate: day(1),
			createdAt: time(1),
			...over,
		});
		const keys = async () =>
			(await allStored(SupplierBillKeyModel)).map((row) => [row['holderKind'], row['holderId'], row['key']]);

		it('answers with nothing to hold on an empty database', async () => {
			expect(await fillSupplierBillRegister()).toBe(
				'0 documents hold their supplier papers in the register; none was entered twice',
			);
			expect(await allStored(SupplierBillKeyModel)).toEqual([]);
		});

		it('holds each paper of every live document under its supplier, its number and its year', async () => {
			await put(
				PurchaseInvoiceModel,
				entry('pe_1', { number: 'PE/1', status: 'posted', supplierGstin: GSTIN.toLowerCase() }),
				entry('pe_void', { status: 'void', billNumber: 'W/9' }),
			);
			await put(ExpenseBillModel, {
				_id: 'eb_1',
				number: null,
				status: 'draft',
				supplierId: 'sup_b',
				supplierGstin: null,
				billNumber: 'E-7',
				billDate: '2026-03-31',
				againstBillId: null,
				creditNotes: [{ id: 'cn_1', number: 'CN-2', date: '2026-04-02' }],
				createdAt: time(2),
			});
			await put(ExpenseBillModel, {
				_id: 'eb_2',
				number: 'EB/2',
				status: 'posted',
				supplierId: 'sup_b',
				supplierGstin: null,
				billNumber: 'E-7',
				billDate: '2026-03-31',
				againstBillId: 'eb_1',
				createdAt: time(3),
			});
			await put(
				FeeInvoiceModel,
				{
					_id: 'fee_1',
					number: 'F-1',
					status: 'matched',
					supplierId: 'sup_c',
					supplierGstin: null,
					date: day(4),
					lines: [{ how: 'kept' }],
					createdAt: time(4),
				},
				// Still to be paid as an expense bill: that bill holds the paper.
				{
					_id: 'fee_2',
					number: 'F-2',
					status: 'matched',
					supplierId: 'sup_c',
					date: day(4),
					lines: [{ how: 'toBePaid' }],
				},
			);
			await put(
				SupplierModel,
				supplier('sup_d', { gstin: GSTIN }),
				supplier('sup_gone', { gstin: GSTIN, deletedAt: AT }),
			);
			await put(MediaAssetModel, { _id: 'med_1', sha256: 'aa11' }, { _id: 'med_2' });
			await put(
				PettyExpenseModel,
				{
					_id: 'pty_1',
					number: 'PC/1',
					billMediaId: 'med_1',
					gst: { supplierGstin: GSTIN, billNumber: 'P 5', billDate: day(5) },
					createdAt: time(5),
				},
				{ _id: 'pty_2', number: 'PC/2', billMediaId: null, gst: null, createdAt: time(5) },
				// A bill of someone who is no supplier here is held under their GSTIN alone.
				{
					_id: 'pty_3',
					number: 'PC/3',
					billMediaId: null,
					gst: { supplierGstin: '27AAKFR1234M1ZY', billNumber: 'Q-1', billDate: day(5) },
					createdAt: time(5),
				},
			);
			await put(
				ExpenseClaimModel,
				{ _id: 'clm_1', number: 'EC/1', status: 'approved', billMediaId: 'med_2', createdAt: time(6) },
				{ _id: 'clm_2', number: 'EC/2', status: 'rejected', billMediaId: 'med_2', createdAt: time(6) },
				{ _id: 'clm_3', number: 'EC/3', status: 'approved', billMediaId: 'med_lost', createdAt: time(6) },
			);

			expect(await fillSupplierBillRegister()).toBe(
				'8 documents hold their supplier papers in the register; none was entered twice',
			);
			expect((await keys()).sort((a, b) => String(a).localeCompare(String(b)))).toEqual([
				['expenseBill', 'eb_1', 'bill|supplier:sup_b|E7|2025-04-01'],
				['expenseBill', 'eb_2', 'debit_note|supplier:sup_b|E7|2025-04-01'],
				['expenseBillCreditNote', 'cn_1', 'credit_note|supplier:sup_b|CN2|2026-04-01'],
				['expenseClaim', 'clm_1', 'photo|file:med_2'],
				['feeInvoice', 'fee_1', 'bill|supplier:sup_c|F1|2026-04-01'],
				['pettyExpense', 'pty_1', 'bill|gstin:19DBYPS6736R1ZZ|P5|2026-04-01'],
				['pettyExpense', 'pty_1', 'bill|supplier:sup_d|P5|2026-04-01'],
				['pettyExpense', 'pty_1', 'photo|file:med_1'],
				['pettyExpense', 'pty_1', 'photo|sha256:aa11'],
				['pettyExpense', 'pty_3', 'bill|gstin:27AAKFR1234M1ZY|Q1|2026-04-01'],
				['purchaseEntry', 'pe_1', 'bill|gstin:19DBYPS6736R1ZZ|W1|2026-04-01'],
				['purchaseEntry', 'pe_1', 'bill|supplier:sup_a|W1|2026-04-01'],
			]);
			expect((await allStored(SupplierBillKeyModel, { holderId: 'cn_1' }))[0]).toMatchObject({
				holderParentId: 'eb_1',
				holderNumber: 'CN-2',
				paperNumber: 'CN-2',
				claimedAt: '2026-04-02T23:59:59.999Z',
			});

			const before = await allStored(SupplierBillKeyModel);
			expect(await fillSupplierBillRegister()).toBe(
				'8 documents hold their supplier papers in the register; none was entered twice',
			);
			expect(await allStored(SupplierBillKeyModel)).toEqual(before);
		});

		it('leaves a paper with the document entered first and names every later one', async () => {
			await put(PurchaseInvoiceModel, entry('pe_late', { number: 'PE/2', status: 'posted', createdAt: time(9) }));
			await put(ExpenseBillModel, {
				_id: 'eb_first',
				number: null,
				status: 'draft',
				supplierId: 'sup_a',
				billNumber: 'w-1',
				billDate: day(1),
				createdAt: time(2),
			});
			await put(
				ExpenseClaimModel,
				{ _id: 'clm_1', number: 'EC/1', status: 'approved', billMediaId: 'med_1', createdAt: time(3) },
				{ _id: 'clm_2', number: 'EC/2', status: 'approved', billMediaId: 'med_1', createdAt: time(4) },
			);
			await put(MediaAssetModel, { _id: 'med_1', sha256: null });

			expect(await fillSupplierBillRegister()).toBe(
				'2 documents hold their supplier papers in the register; 2 entered twice, to be cancelled by staff: expense claim EC/2 repeats expense claim EC/1; purchase entry PE/2 (bill W/1) repeats expense bill draft eb_first (bill w-1)',
			);
			expect(await keys()).toHaveLength(2);
		});

		it('says one document when one paper is held', async () => {
			await put(PurchaseInvoiceModel, entry('pe_1'));
			expect(await fillSupplierBillRegister()).toBe(
				'1 document holds their supplier papers in the register; none was entered twice',
			);
		});
	});

	describe('0079: the supplier as each issued paper names them', () => {
		const block = (over: Doc = {}) => ({
			legalName: 'Supplier sup_a',
			gstin: GSTIN,
			stateCode: '19',
			stateName: 'West Bengal',
			address: { line: '4 Mill Road', city: 'Howrah', pin: '711101' },
			phone: '+919800000001',
			email: 'mill@example.test',
			copied: 'atMigration',
			...over,
		});
		const paper = (id: string, supplierId: string, over: Doc = {}): Doc => ({
			_id: id,
			number: `N/${id}`,
			status: 'posted',
			supplierId,
			...over,
		});

		it('changes nothing on an empty database', async () => {
			expect(await keepSuppliersOnPapers()).toBe('0 purchase papers keep its supplier as on today');
		});

		it('keeps the supplier on papers already issued, never on a draft or one that has its own', async () => {
			const own = { legalName: 'As it was printed' };
			await put(
				SupplierModel,
				supplier('sup_a', {
					gstin: GSTIN,
					phone: '+919800000001',
					email: 'mill@example.test',
					updatedAt: time(1),
				}),
				// Saved before the Businesses form: a name of the older field, no address, never changed since.
				{ _id: 'sup_old', name: 'Old Weaver', stateCode: '19', deletedAt: null },
			);
			await put(
				PurchaseInvoiceModel,
				paper('pe_1', 'sup_a', { postedAt: time(3) }),
				paper('pe_own', 'sup_a', { postedAt: time(3), supplierOnPaper: own }),
				paper('pe_draft', 'sup_a', { number: null, status: 'draft' }),
				paper('pe_waiting', 'sup_a', { status: 'draft', postedAt: null }),
			);
			await put(PurchaseReturnModel, paper('pr_1', 'sup_old', { status: 'sent', sentAt: time(4) }));
			await put(
				PurchaseOrderModel,
				paper('po_1', 'sup_a', { status: 'sent', sentAt: time(5) }),
				paper('po_draft', 'sup_a', { status: 'draft', sentAt: null }),
			);

			expect(await keepSuppliersOnPapers()).toBe('3 purchase papers keep its supplier as on today');
			expect((await stored(PurchaseInvoiceModel, 'pe_1'))?.['supplierOnPaper']).toEqual(block());
			expect((await stored(PurchaseOrderModel, 'po_1'))?.['supplierOnPaper']).toEqual(block());
			expect((await stored(PurchaseReturnModel, 'pr_1'))?.['supplierOnPaper']).toEqual({
				legalName: 'Old Weaver',
				gstin: null,
				stateCode: '19',
				stateName: '',
				address: { line: '', city: '', pin: '' },
				phone: null,
				email: null,
				copied: 'atMigration',
			});
			expect((await stored(PurchaseInvoiceModel, 'pe_own'))?.['supplierOnPaper']).toEqual(own);
			for (const id of ['pe_draft', 'pe_waiting'])
				expect(await stored(PurchaseInvoiceModel, id)).not.toHaveProperty('supplierOnPaper');
			expect(await stored(PurchaseOrderModel, 'po_draft')).not.toHaveProperty('supplierOnPaper');

			const before = await everything();
			expect(await keepSuppliersOnPapers()).toBe('0 purchase papers keep its supplier as on today');
			expect(await everything()).toEqual(before);
		});

		it('names the papers issued before their supplier was changed, and those with no supplier left', async () => {
			await put(SupplierModel, supplier('sup_a', { updatedAt: time(8) }), {
				_id: 'sup_old',
				name: 'Old Weaver',
				stateCode: '19',
				updatedAt: time(9),
			});
			await put(PurchaseInvoiceModel, paper('pe_1', 'sup_a', { postedAt: time(3) }));
			await put(
				PurchaseReturnModel,
				paper('pr_1', 'sup_old', { sentAt: time(4) }),
				paper('pr_2', 'sup_none', { sentAt: time(4) }),
			);
			expect(await keepSuppliersOnPapers()).toBe(
				'2 purchase papers keep its supplier as on today; 2 issued before their supplier was last changed, to compare with the copy the supplier holds: purchase entry N/pe_1 (issued 2026-12-03; Supplier sup_a changed 2026-12-08); purchase return N/pr_1 (issued 2026-12-04; Old Weaver changed 2026-12-09); 1 with no supplier record, printing the name they hold: purchase return N/pr_2',
			);
			expect(await stored(PurchaseReturnModel, 'pr_2')).not.toHaveProperty('supplierOnPaper');
		});

		it('says one paper when one is kept', async () => {
			await put(SupplierModel, supplier('sup_a'));
			await put(PurchaseInvoiceModel, paper('pe_1', 'sup_a', { postedAt: time(3) }));
			expect(await keepSuppliersOnPapers()).toBe('1 purchase paper keeps its supplier as on today');
		});
	});

	describe('0077: businesses that sell to us without supplier details', () => {
		it('says so when none is waiting, an empty database included', async () => {
			const none = 'every business that sells to us has its supplier details saved';
			expect(await listSuppliersToComplete()).toBe(none);
			await put(
				SupplierModel,
				supplier('sup_a'),
				supplier('sup_buyer', { taxType: undefined, roles: { supplier: false } }),
				supplier('sup_gone', { taxType: undefined, deletedAt: AT }),
			);
			expect(await listSuppliersToComplete()).toBe(none);
		});

		it('names each with what it lacks, and changes nothing', async () => {
			await put(SupplierModel, supplier('sup_a', { taxType: undefined, usesItemCodes: undefined }));
			const before = await everything();
			expect(await listSuppliersToComplete()).toBe(
				'1 business sells to us without supplier details, to be opened under Businesses and saved: Supplier sup_a (sup_a: usesItemCodes, taxType)',
			);
			expect(await everything()).toEqual(before);
			await put(SupplierModel, supplier('sup_b', { paymentTermsDays: undefined }));
			expect(await listSuppliersToComplete()).toMatch(
				/^2 businesses sell to us without supplier details, .*Supplier sup_b \(sup_b: paymentTermsDays\)/,
			);
		});
	});
});
