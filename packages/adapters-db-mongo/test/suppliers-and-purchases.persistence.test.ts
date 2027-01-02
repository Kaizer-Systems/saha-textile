import type { Business, NumberSeriesKey, Supplier } from '@saha-textile/contracts';
import {
	CreditNoteUsedMeanwhileError,
	GstinTakenError,
	NumberAlreadyIssuedError,
	type ReturnCreditNote,
	StaleRevisionError,
	type StockHoldRecord,
	StockMovementRefusedError,
	SupplierIncompleteError,
} from '@saha-textile/core-domain';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { ExpenseBillModel } from '../src/models/bank.model';
import {
	InventoryLedgerModel,
	IssuedNumberModel,
	LedgerEntryModel,
	LocationStockModel,
	OrderModel,
	PartyOpeningModel,
	ProductModel,
	ProductVariantModel,
	PurchaseInvoiceModel,
	PurchaseOrderModel,
	SequenceModel,
	StockHoldModel,
	SupplierModel,
	SupplierPaymentModel,
	SupplierReturnNoteModel,
} from '../src/models/index';
import { SelfInvoiceModel } from '../src/models/self-invoices.model';
import {
	MongoNumberAllocator,
	MongoPurchaseEntryRepository,
	MongoPurchaseReturnRepository,
	MongoStockHoldRepository,
	MongoStockMovement,
	MongoStockReadRepository,
	MongoSupplierRepository,
} from '../src/repositories/purchasing.repository';
import { MongoBusinessRepository } from '../src/repositories/orders-build.repository';
import { MongoTransactionManager, sessionFrom } from '../src/transaction-manager';

import { hasMongoEnv } from './mongo-test-env';
import { allStored, type Doc, ownDatabase, put, refuseNext, stored } from './own-database';

/** Suppliers, their credit notes, bills waiting on an order, holds by reason and the document numbers. */
const AT = '2026-12-01T06:00:00.000Z';
const WB = '19DBYPS6736R1ZZ';
const MH = '27AAKFR1234M1ZY';

const supplier = (id: string, over: Partial<Supplier> = {}): Supplier => ({
	id,
	legalName: `Loom ${id}`,
	shortName: id,
	kind: 'regular',
	gstin: null,
	pan: null,
	stateCode: '19',
	stateName: 'West Bengal',
	address: { line: '4 Mill Road', city: 'Kolkata', pin: '700001' },
	contactName: null,
	phone: null,
	email: null,
	paymentTermsDays: 30,
	usesItemCodes: false,
	deliversParcels: false,
	notes: null,
	active: true,
	taxType: 'intra_state',
	createdAt: AT,
	updatedAt: AT,
	...over,
});

describe.skipIf(!hasMongoEnv())('suppliers, their credit notes and document numbers (integration, rs0)', () => {
	ownDatabase('suppliers');
	const transactions = new MongoTransactionManager();
	afterEach(() => {
		vi.restoreAllMocks();
	});

	describe('suppliers', () => {
		const suppliers = new MongoSupplierRepository();
		beforeAll(() => SupplierModel.createIndexes());
		const listed = async (filter: string, q = '', owed = new Map<string, number>()) => {
			const page = await suppliers.list({ filter, q, page: 1, pageSize: 10 } as never, owed);
			return [page.items.map((row) => row.id), page.total];
		};

		it('keeps one party per GSTIN, freed when the party that holds it is removed', async () => {
			await suppliers.save(supplier('s1', { gstin: WB, pan: 'DBYPS6736R' }));
			await suppliers.save(supplier('s2'));
			const refused = await suppliers.save(supplier('s3', { gstin: WB })).catch((error: unknown) => error);
			expect(refused).toBeInstanceOf(GstinTakenError);
			expect((refused as GstinTakenError).gstin).toBe(WB);
			await expect(suppliers.save(supplier('s2', { gstin: WB }))).rejects.toThrow(GstinTakenError);
			expect((await allStored(SupplierModel)).map((row) => [row._id, row.gstin])).toEqual([
				['s1', WB],
				['s2', null],
			]);
			await suppliers.softDelete('s1', 'adm_1', AT);
			await suppliers.save(supplier('s3', { gstin: WB }));
			expect(await stored(SupplierModel, 's1')).toMatchObject({
				active: false,
				deletedAt: AT,
				deletedBy: 'adm_1',
			});
			expect(await suppliers.findById('s1')).toBeNull();
			expect(await suppliers.findByGstin(WB)).toEqual({ id: 's3', legalName: 'Loom s3', gstin: WB });
			expect(await suppliers.findByGstin(MH)).toBeNull();
			expect(await suppliers.findByPan('DBYPS6736R')).toEqual([]);
		});

		it('is saved over the copy that was read, whichever form saved the party since', async () => {
			await suppliers.save(supplier('sup_rev'));
			const first = await suppliers.findById('sup_rev');
			expect(first?.revision).toBe(0);
			const row = {
				...{ id: 'dtl_1', from: null, recordedAt: AT, recordedBy: null, kind: 'first' as const, reason: null },
				...{ legalName: 'Loom sup_rev', gstin: null, pan: null, stateCode: '19' },
				address: { line: '4 Mill Road', city: 'Kolkata', pin: '700001' },
			};
			await suppliers.save(supplier('sup_rev', { legalName: 'Loom LLP', details: [row] }), undefined, 0);
			expect(await suppliers.findById('sup_rev')).toMatchObject({
				legalName: 'Loom LLP',
				revision: 1,
				details: [row],
			});
			const late = suppliers.save(supplier('sup_rev', { legalName: 'Loom & Co' }), undefined, 0);
			await expect(late).rejects.toThrow(StaleRevisionError);
			// The Businesses form counts on the same record.
			const businesses = new MongoBusinessRepository();
			const business = await businesses.findById('sup_rev');
			expect(business).toMatchObject({ revision: 1, details: [row] });
			await businesses.save({ ...(business as Business), notes: 'Pays by cheque' }, 1);
			await expect(suppliers.save(supplier('sup_rev'), undefined, 1)).rejects.toThrow(StaleRevisionError);
			// A change of its tax type with the home State, in that save's own step, counts nothing.
			await suppliers.save(supplier('sup_rev', { taxType: 'inter_state' }));
			expect(await suppliers.findById('sup_rev')).toMatchObject({ revision: 2, taxType: 'inter_state' });
		});

		it('passes on a refusal that is not about the GSTIN', async () => {
			refuseNext(SupplierModel, 'updateOne', 11000);
			await expect(suppliers.save(supplier('s1', { gstin: WB }))).rejects.not.toBeInstanceOf(GstinTakenError);
			refuseNext(SupplierModel, 'updateOne', 112, 'write conflict');
			await expect(suppliers.save(supplier('s1', { gstin: WB }))).rejects.toThrow('write conflict');
			expect(await allStored(SupplierModel)).toEqual([]);
		});

		it('gives a supplier only when its record is whole, and names what is missing or wrong', async () => {
			const whole = supplier('s1', { gstin: WB, pan: 'DBYPS6736R' });
			await suppliers.save(whole);
			const { id: _id, ...rest } = supplier('s2');
			await put(
				SupplierModel,
				{ ...rest, _id, deletedAt: null, taxType: undefined, address: { line: '', city: '', pin: '700001' } },
				{ _id: 's3', deletedAt: null, pan: 'DBYPS6736R', roles: { supplier: true } },
				{ _id: 's4', deletedAt: null, legalName: 'Buys only', roles: { supplier: false } },
			);
			expect(await transactions.withTransaction((context) => suppliers.findById('s1', context))).toEqual({
				...whole,
				revision: 0,
			});
			expect(await suppliers.findById('gone')).toBeNull();
			const refused = (await suppliers
				.findById('s2')
				.catch((error: unknown) => error)) as SupplierIncompleteError;
			expect(refused).toBeInstanceOf(SupplierIncompleteError);
			expect([refused.id, refused.legalName, refused.missing]).toEqual([
				's2',
				'Loom s2',
				['taxType', 'address.line'],
			]);
			await expect(suppliers.findById('s3')).rejects.toMatchObject({ id: 's3', legalName: '' });
			expect(await suppliers.findByPan('DBYPS6736R')).toEqual([
				{ id: 's1', legalName: 'Loom s1', gstin: WB },
				{ id: 's3', legalName: '', gstin: null },
			]);
			// To complete: a supplier with fields missing; not the whole one, nor a party that only buys.
			expect((await suppliers.listIncomplete()).map((row) => [row.id, row.legalName, row.missing])).toEqual([
				['s3', '', ['kind', 'paymentTermsDays', 'usesItemCodes', 'taxType']],
				['s2', 'Loom s2', ['taxType']],
			]);
			expect(await suppliers.countActive()).toEqual({ all: 1, inactive: 0 });
		});

		it('gives who is a small supplier, tells none from not asked, and asks nothing of one abroad', async () => {
			const msme = {
				udyam: 'UDYAM-WB-10-1234567',
				size: 'micro' as const,
				activity: 'manufacturer' as const,
				agreedDays: 30,
			};
			await suppliers.save(supplier('s1', { msme }));
			await suppliers.save(supplier('s2', { msme: null }));
			await suppliers.save(supplier('s3'));
			await suppliers.save(supplier('s4', { abroad: { countryCode: 'US', currency: 'USD' } }));
			expect((await suppliers.findById('s1'))?.msme).toEqual(msme);
			expect([...(await suppliers.registrations(['s1', 's2', 's3', 's4', 'gone']))].sort()).toEqual([
				['s1', msme],
				['s2', null],
				['s4', null],
			]);
		});

		it('never fills in a supplier term nobody saved', async () => {
			for (const field of ['kind', 'paymentTermsDays', 'usesItemCodes', 'taxType'] as const) {
				const { id: _id, ...rest } = supplier(`without_${field}`);
				await put(SupplierModel, { ...rest, _id, deletedAt: null, [field]: undefined });
				await expect(suppliers.findById(_id)).rejects.toMatchObject({ id: _id, missing: [field] });
				await SupplierModel.updateOne({ _id }, { $set: { [field]: null } }, { strict: false }).exec();
				await expect(suppliers.findById(_id)).rejects.toMatchObject({ id: _id, missing: [field] });
			}
		});

		it('lists whole suppliers by name, with the ones not in use, the ones owed and a search', async () => {
			await suppliers.save(supplier('s1', { legalName: 'Weavers of Phulia', shortName: 'Phulia', gstin: WB }));
			await suppliers.save(
				supplier('s2', {
					legalName: 'Asha Looms (Surat)',
					shortName: 'Asha',
					address: { line: '9 Ring Road', city: 'Surat', pin: '395002' },
				}),
			);
			await suppliers.save(supplier('s3', { legalName: 'Mill Three', shortName: 'M3', active: false }));
			await suppliers.save(supplier('s4', { legalName: 'Mill Four', shortName: 'M4' }));
			await SupplierModel.updateOne({ _id: 's4' }, { $set: { roles: { supplier: false } } }).exec();
			const owed = new Map([
				['s1', 250],
				['s2', 0],
				['s3', -10],
			]);
			expect(await listed('all')).toEqual([['s2', 's3', 's1'], 3]);
			expect(await listed('inactive')).toEqual([['s3'], 1]);
			expect(await listed('owed', '', owed)).toEqual([['s1'], 1]);
			expect(await listed('all', 'phulia')).toEqual([['s1'], 1]);
			expect(await listed('all', 'm3')).toEqual([['s3'], 1]);
			expect(await listed('all', '6736r')).toEqual([['s1'], 1]);
			expect(await listed('all', 'SURAT')).toEqual([['s2'], 1]);
			// Typed characters are the characters, not a pattern.
			expect(await listed('all', '(Surat)')).toEqual([['s2'], 1]);
			expect(await listed('all', 'M.')).toEqual([[], 0]);
			const second = await suppliers.list({ filter: 'all', q: '', page: 2, pageSize: 2 } as never, owed);
			expect([second.items.map((row) => row.id), second.total]).toEqual([['s1'], 3]);
			expect(await suppliers.countActive()).toEqual({ all: 3, inactive: 1 });
		});

		it('gives suppliers of one name one place each, the same on every page', async () => {
			for (const id of ['s2', 's1', 's3']) await suppliers.save(supplier(id, { legalName: 'Asha Looms' }));
			const pages = await Promise.all(
				[1, 2, 3].map((page) =>
					suppliers.list({ filter: 'all', q: '', page, pageSize: 1 } as never, new Map()),
				),
			);
			expect(pages.flatMap(({ items }) => items.map((row) => row.id))).toEqual(['s1', 's2', 's3']);
		});

		it('takes its money paid ahead in turn, and adds and takes back a use of it', async () => {
			const use = (id: string, amountINR: number) => ({
				id,
				date: '2026-12-01',
				amountINR,
				note: 'November messages',
				journalVoucherId: `jv_${id}`,
			});
			await suppliers.save(supplier('s1'));
			await suppliers.save(supplier('s2'));
			await transactions.withTransaction(async (context) => {
				await suppliers.claimPrepayments('s1', context);
				await suppliers.addPrepaidUse('s1', use('u1', 1200), '2026-12-02T06:00:00.000Z', context);
			});
			await transactions.withTransaction(async (context) => {
				await suppliers.claimPrepayments('s1', context);
				await suppliers.addPrepaidUse('s1', use('u2', 800), '2026-12-03T06:00:00.000Z', context);
			});
			expect((await suppliers.findById('s1'))?.prepaidUses).toEqual([use('u1', 1200), use('u2', 800)]);
			expect(await stored(SupplierModel, 's1')).toMatchObject({
				prepaymentsRevision: 2,
				updatedAt: '2026-12-03T06:00:00.000Z',
			});
			// A save of the supplier's form never writes the uses back over the stored ones.
			await suppliers.save(supplier('s1', { shortName: 'one', prepaidUses: [] }));
			expect((await suppliers.findById('s1'))?.prepaidUses).toHaveLength(2);
			await transactions.withTransaction((context) =>
				suppliers.removePrepaidUse('s1', 'u1', '2026-12-04T06:00:00.000Z', context),
			);
			expect(await suppliers.findById('s1')).toMatchObject({
				shortName: 'one',
				prepaidUses: [use('u2', 800)],
				updatedAt: '2026-12-04T06:00:00.000Z',
			});
			expect((await stored(SupplierModel, 's2'))?.prepaymentsRevision).toBeUndefined();
			await expect(
				transactions.withTransaction(async (context) => {
					await suppliers.addPrepaidUse('s1', use('u3', 5), AT, context);
					throw new Error('the journal was refused');
				}),
			).rejects.toThrow('the journal was refused');
			expect((await suppliers.findById('s1'))?.prepaidUses).toEqual([use('u2', 800)]);
		});

		it('has papers when any one purchase, order, expense bill or self-invoice names it', async () => {
			await put(PurchaseInvoiceModel, { _id: 'pe1', supplierId: 's1', status: 'void' });
			await put(PurchaseOrderModel, { _id: 'po1', supplierId: 's2' });
			await put(ExpenseBillModel, { _id: 'eb1', supplierId: 's3' });
			await put(SelfInvoiceModel, { _id: 'si1', supplierId: 's4' });
			expect(await Promise.all(['s1', 's2', 's3', 's4', 's5'].map((id) => suppliers.hasDocuments(id)))).toEqual([
				true,
				true,
				true,
				true,
				false,
			]);
		});

		it('has dealings on either side of the business: its papers, a payment, its account or an order it placed', async () => {
			const named = [
				[PurchaseInvoiceModel, { supplierId: 'd1', status: 'void' }],
				[PurchaseOrderModel, { supplierId: 'd2' }],
				[ExpenseBillModel, { supplierId: 'd3' }],
				[SelfInvoiceModel, { supplierId: 'd4' }],
				[SupplierPaymentModel, { supplierId: 'd5' }],
				[PartyOpeningModel, { businessId: 'd6' }],
				[LedgerEntryModel, { businessId: 'd7' }],
				[OrderModel, { orderNumber: 'ST-D8', buyer: { kind: 'business', businessId: 'd8' } }],
			] as const;
			for (const [index, [model, doc]] of named.entries()) await put(model, { _id: `deal_${index}`, ...doc });
			const found: string[] = [];
			for (const id of ['d1', 'd2', 'd3', 'd4', 'd5', 'd6', 'd7', 'd8', 'd9'])
				if (await suppliers.hasDealings(id)) found.push(id);
			expect(found).toEqual(['d1', 'd2', 'd3', 'd4', 'd5', 'd6', 'd7', 'd8']);
			// The papers alone are the purchase side's: an order the business placed is not one of them.
			expect(await suppliers.hasDocuments('d8')).toBe(false);
			// In a step it is read with the step: what the same step wrote counts.
			await transactions.withTransaction(async (context) => {
				await OrderModel.collection.insertOne(
					{ _id: 'deal_step', orderNumber: 'ST-D9', buyer: { businessId: 'd9' } } as never,
					{ session: sessionFrom(context) },
				);
				expect(await suppliers.hasDealings('d9', context)).toBe(true);
			});
		});
	});

	it('names the bills still waiting on an order, first made first', async () => {
		const bill = (id: string, status: string, day: number, purchaseOrderId: string | null = 'po1'): Doc => ({
			_id: id,
			purchaseOrderId,
			billNumber: `B-${id}`,
			status,
			supplierId: 's1',
			createdAt: new Date(`2026-12-0${day}T06:00:00.000Z`),
		});
		await put(
			PurchaseInvoiceModel,
			bill('pe1', 'checked', 3),
			bill('pe2', 'draft', 1),
			bill('pe3', 'posted', 2),
			bill('pe4', 'void', 2),
			bill('pe5', 'draft', 2, 'po2'),
			bill('pe6', 'draft', 2, null),
		);
		const entries = new MongoPurchaseEntryRepository();
		const waiting = [
			{ id: 'pe2', billNumber: 'B-pe2', status: 'draft' },
			{ id: 'pe1', billNumber: 'B-pe1', status: 'checked' },
		];
		expect(await entries.waitingOnOrder('po1')).toEqual(waiting);
		expect(await transactions.withTransaction((context) => entries.waitingOnOrder('po1', context))).toEqual(
			waiting,
		);
		expect(await entries.waitingOnOrder('po3')).toEqual([]);
	});

	describe("a supplier's credit note over several returns", () => {
		const returns = new MongoPurchaseReturnRepository();
		beforeAll(() => SupplierReturnNoteModel.createIndexes());
		const note = (over: Partial<ReturnCreditNote> = {}): ReturnCreditNote => ({
			key: 's1|CN7|2026-27',
			supplierId: 's1',
			number: 'CN/7',
			date: '2026-12-01',
			totalPaise: 500_000,
			usedPaise: 200_000,
			...over,
		});

		it('is kept once, then used further only from the amount that was read', async () => {
			expect(await returns.creditNote(note().key)).toBeNull();
			await transactions.withTransaction((context) => returns.saveCreditNote(note(), null, context));
			expect(await returns.creditNote(note().key)).toEqual(note());
			await expect(returns.saveCreditNote(note({ usedPaise: 1 }), null)).rejects.toThrow(
				CreditNoteUsedMeanwhileError,
			);
			await returns.saveCreditNote(note({ usedPaise: 350_000, totalPaise: 520_000 }), 200_000);
			await expect(returns.saveCreditNote(note({ usedPaise: 400_000 }), 200_000)).rejects.toMatchObject({
				key: note().key,
			});
			expect(await transactions.withTransaction((context) => returns.creditNote(note().key, context))).toEqual(
				note({ usedPaise: 350_000, totalPaise: 520_000 }),
			);
			expect(await SupplierReturnNoteModel.countDocuments().exec()).toBe(1);
		});

		it('passes on a refusal that is not about the same note', async () => {
			refuseNext(SupplierReturnNoteModel, 'create', 112, 'write conflict');
			await expect(returns.saveCreditNote(note(), null)).rejects.toThrow('write conflict');
			expect(await returns.creditNote(note().key)).toBeNull();
		});
	});

	it('adds up the pieces on hold by item and reason, at one place or everywhere', async () => {
		const holds = new MongoStockHoldRepository();
		const hold = (id: string, variantId: string, quantity: number, over: Partial<StockHoldRecord> = {}) => ({
			_id: id,
			variantId,
			productId: 'p1',
			quantity,
			reason: 'photoshoot',
			note: '',
			since: AT,
			status: 'open',
			locationId: 'loc_wb',
			...over,
		});
		await put(
			StockHoldModel,
			hold('h1', 'v1', 2),
			hold('h2', 'v1', 3, { locationId: 'loc_mh' }),
			hold('h3', 'v1', 4, { reason: 'waiting_for_supplier' }),
			hold('h4', 'v1', 5, { status: 'released' }),
			hold('h5', 'v2', 1, { locationId: null }),
			hold('h6', 'v3', 9),
		);
		expect(await holds.openByReason(['v1', 'v2'])).toEqual([
			{ variantId: 'v1', reason: 'photoshoot', quantity: 5 },
			{ variantId: 'v1', reason: 'waiting_for_supplier', quantity: 4 },
			{ variantId: 'v2', reason: 'photoshoot', quantity: 1 },
		]);
		expect(await holds.openByReason(['v1', 'v2'], { locationId: 'loc_wb', orUnplaced: true })).toEqual([
			{ variantId: 'v1', reason: 'photoshoot', quantity: 2 },
			{ variantId: 'v1', reason: 'waiting_for_supplier', quantity: 4 },
			{ variantId: 'v2', reason: 'photoshoot', quantity: 1 },
		]);
		expect(await holds.openByReason(['v1', 'v2'], { locationId: 'loc_mh', orUnplaced: false })).toEqual([
			{ variantId: 'v1', reason: 'photoshoot', quantity: 3 },
		]);
		expect(await holds.openByReason([])).toEqual([]);
	});

	describe('document numbers', () => {
		const numbers = new MongoNumberAllocator();
		beforeAll(() => IssuedNumberModel.createIndexes());
		const key = (over: Partial<NumberSeriesKey> = {}): NumberSeriesKey => ({
			series: 'debitNote',
			scope: WB,
			year: '2026-27',
			...over,
		});
		const line = (count: number, over: object = {}) => ({
			...key(),
			count,
			number: `DN/26-27/${count}`,
			day: '2026-12-01',
			holder: { kind: 'purchaseReturn' as const, id: `rt${count}` },
			issuedBy: 'adm_1',
			issuedAt: AT,
			source: 'issued' as const,
			...over,
		});
		const issue = (of = key()) =>
			transactions.withTransaction((context) =>
				numbers.issue(
					of,
					(count) => `DN/26-27/${count}`,
					{ day: '2026-12-01', holder: { kind: 'purchaseReturn', id: 'rt' }, by: 'adm_1', at: AT },
					context,
				),
			);

		it('passes over the next number, so the one after it is given', async () => {
			expect((await issue()).count).toBe(1);
			await numbers.skip(key());
			expect(await numbers.peek(key())).toBe(3);
			expect((await issue()).number).toBe('DN/26-27/3');
			// A year with no number yet: its first number is passed over.
			await numbers.skip(key({ year: '2027-28' }));
			expect(await numbers.peek(key({ year: '2027-28' }))).toBe(2);
			expect((await allStored(IssuedNumberModel)).map((row) => row.count)).toEqual([1, 3]);
		});

		it('keeps a number found on an old paper once, whoever finds it', async () => {
			const found = line(7, { source: 'found', issuedBy: null });
			expect(await transactions.withTransaction((context) => numbers.keepFound(found, context))).toBe(true);
			expect(await numbers.keepFound(found)).toBe(false);
			// The same count under another printed number is the same place in the series.
			expect(await numbers.keepFound({ ...found, number: 'DN/7' })).toBe(false);
			expect(await numbers.keepFound(line(8, { number: 'DN/8', issuedAt: '2026-11-01T06:00:00.000Z' }))).toBe(
				true,
			);
			expect(await numbers.keepFound(line(8, { scope: MH, number: 'DN/8', series: 'deliveryChallan' }))).toBe(
				true,
			);
			expect(await numbers.findIssued(['debitNote'], 'DN/8')).toEqual([
				line(8, { number: 'DN/8', issuedAt: '2026-11-01T06:00:00.000Z' }),
			]);
			expect(
				(await numbers.findIssued(['debitNote', 'deliveryChallan'], 'DN/8')).map((row) => row.scope),
			).toEqual([WB, MH]);
			expect(await numbers.findIssued(['purchaseEntry'], 'DN/8')).toEqual([]);
			// The series goes on after what was found.
			expect((await issue()).count).toBe(9);
		});

		it('refuses a printed number that is already in the register, and passes on any other refusal', async () => {
			await numbers.keepFound(line(1, { year: '2025-26', number: 'DN/26-27/1' }));
			await IssuedNumberModel.collection.createIndex({ number: 1, scope: 1 }, { unique: true, name: 'once' });
			await expect(issue()).rejects.toThrow(NumberAlreadyIssuedError);
			await IssuedNumberModel.collection.dropIndex('once');
			refuseNext(IssuedNumberModel, 'create', 121, 'not allowed');
			await expect(issue()).rejects.toThrow('not allowed');
			expect(await IssuedNumberModel.countDocuments().exec()).toBe(1);
			expect(await SequenceModel.countDocuments().exec()).toBe(0);
		});

		it('passes on a refusal to keep the opening number, and says nothing stands for no series', async () => {
			refuseNext(SequenceModel, 'updateOne', 121, 'not allowed');
			await expect(
				numbers.setOpeningNumber({ ...key(), lastNumber: 40, setBy: 'adm_1', setAt: AT } as never, null),
			).rejects.toThrow('not allowed');
			expect(await SequenceModel.countDocuments().exec()).toBe(0);
			expect(await numbers.stands([])).toEqual([]);
		});
	});

	it('reserves for a shop order only pieces the website may sell', async () => {
		const movement = new MongoStockMovement();
		await put(ProductVariantModel, {
			_id: 'v1',
			productId: 'p1',
			sku: 'LOOM-1',
			// Ten pieces, one on hold, two kept for orders and four at a shop that keeps its own: three for the website.
			stock: { tracked: true, quantity: 10, held: 1, reserved: 2, offWebsite: 4 },
		});
		const reserve = (reservedDelta: number, guardWebsite: boolean) =>
			movement.move({
				variantId: 'v1',
				productId: 'p1',
				quantityDelta: 0,
				heldDelta: 0,
				reservedDelta,
				source: 'reservation',
				reasonCode: null,
				note: null,
				referenceType: 'order',
				referenceId: 'o1',
				referenceNumber: 'ST-1',
				actorUserId: null,
				approverUserId: null,
				at: AT,
				guardWebsite,
			} as never);
		await expect(reserve(4, true)).rejects.toThrow(StockMovementRefusedError);
		expect(await InventoryLedgerModel.countDocuments().exec()).toBe(0);
		expect(await reserve(3, true)).toMatchObject({ onHandAfter: 10, heldAfter: 1 });
		await expect(reserve(1, true)).rejects.toThrow(StockMovementRefusedError);
		// Without the website's limit the shop's own pieces are free as well.
		await reserve(1, false);
		expect((await stored(ProductVariantModel, 'v1'))?.stock).toEqual({
			tracked: true,
			quantity: 10,
			held: 1,
			reserved: 6,
			offWebsite: 4,
		});
	});

	it('reads what lies at a place inside the writer’s own transaction, and as saved outside it', async () => {
		const movement = new MongoStockMovement();
		const row = { variantId: 'v1', productId: 'p1', locationId: 'loc_wb', updatedAt: AT };
		await put(LocationStockModel, { ...row, _id: 'v1:loc_wb', onHand: 5, held: 1, reserved: 0 });
		const [inside, outside] = await transactions.withTransaction(async (context) => {
			await LocationStockModel.updateOne(
				{ _id: 'v1:loc_wb' },
				{ $set: { onHand: 3 } },
				{ session: (context as unknown as { session: never }).session },
			).exec();
			return [await movement.locationStock(['v1'], context), await movement.locationStock(['v1'])];
		});
		expect(inside).toEqual([{ ...row, onHand: 3, held: 1, reserved: 0 }]);
		expect(outside).toEqual([{ ...row, onHand: 5, held: 1, reserved: 0 }]);
		// A caller's own context with no transaction in it reads what is saved.
		expect(await movement.locationStock(['v1'], {})).toEqual([{ ...row, onHand: 3, held: 1, reserved: 0 }]);
		expect(await movement.locationStock([], {})).toEqual([]);
	});

	it('says which of the items sold and still to ship are sold by the metre, whatever the page shows', async () => {
		await put(
			ProductModel,
			{ _id: 'p1', type: 'simple', sku: 'P1', title: { en: 'Tussar fabric' }, soldBy: 'metre', status: 'live' },
			{ _id: 'p2', type: 'simple', sku: 'P2', title: { en: 'Kantha saree' }, status: 'live' },
			{ _id: 'p3', type: 'bundle', sku: 'P3', title: { en: 'A set' }, status: 'live' },
		);
		const variant = (id: string, productId: string, quantity: number): Doc => ({
			_id: id,
			productId,
			sku: `SKU-${id}`,
			isBaseVariant: true,
			priceINR: 900,
			optionSelectionHash: id,
			stock: { tracked: true, quantity, held: 0, reserved: 0 },
		});
		await put(
			ProductVariantModel,
			variant('v1', 'p1', 12),
			variant('v2', 'p2', 0),
			variant('v3', 'p3', 4),
			variant('v4', 'p2', 6),
		);
		const page = (filter: string) =>
			new MongoStockReadRepository().list({
				filter,
				sold: ['v1', 'v2', 'v3', 'gone'],
				olderThan: AT,
				page: 1,
				pageSize: 1,
			} as never);
		const byItem = (rows: Array<{ variantId: string; metre: boolean }>) =>
			Object.fromEntries(rows.map((row) => [row.variantId, row.metre]));
		const toShip = await page('sold_to_ship');
		expect([toShip.items.map((item) => item.variantId), toShip.total]).toEqual([['v1'], 2]);
		expect(byItem(toShip.sold)).toEqual({ v1: true, v2: false });
		const all = await page('all');
		expect([all.items.map((item) => item.variantId), all.total]).toEqual([['v1'], 3]);
		expect(byItem(all.sold)).toEqual({ v1: true, v2: false });
		expect(all.counts).toEqual({ low: 0, out: 1, held: 0, older180: 0 });
	});
});
