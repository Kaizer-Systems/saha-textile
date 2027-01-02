import { JournalVoucher, type Ledger, type PeriodLock } from '@saha-textile/contracts';
import { StaleRevisionError, EVERY_PLACE, type TransactionContext } from '@saha-textile/core-domain';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { ROWS_AT_A_TIME } from '../src/insert-in-groups';
import {
	AccountGroupModel,
	DocumentLockModel,
	JournalLineModel,
	JournalVoucherModel,
	LedgerModel,
	PeriodLockModel,
	GstReturnModel,
	TaxInvoiceModel,
	VoucherDraftModel,
} from '../src/models/ledger.model';
import {
	MongoDocumentLockRepository,
	MongoGeneralLedgerRepository,
	MongoGstReturnRepository,
	MongoTaxInvoiceRepository,
	MongoPeriodLockRepository,
} from '../src/repositories/ledger.repository';
import { MongoTransactionManager } from '../src/transaction-manager';

import { hasMongoEnv } from './mongo-test-env';

/**
 * General ledger persistence (accounts brief Q, T, D10) against a real replica set:
 *   node scripts/secrets/test-login.mjs run saha_textile_ledger_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/ledger.persistence.test.ts
 */
describe.skipIf(!hasMongoEnv())('general ledger persistence (integration, rs0)', () => {
	const repo = new MongoGeneralLedgerRepository();
	const at = '2026-11-23T10:00:00.000Z';
	const models = [
		AccountGroupModel,
		LedgerModel,
		JournalVoucherModel,
		JournalLineModel,
		PeriodLockModel,
		DocumentLockModel,
		VoucherDraftModel,
		GstReturnModel,
		TaxInvoiceModel,
	];
	const wipe = () => Promise.all(models.map((m) => m.deleteMany({})));
	const inStep = <T>(work: (context: TransactionContext) => Promise<T>) =>
		new MongoTransactionManager().withTransaction(work);
	const ledger = (id: string, systemKey: string | null): Ledger => ({
		id,
		systemKey,
		roles: systemKey ? [systemKey] : [],
		name: id,
		groupId: 'g_cash',
		nature: 'asset',
		handPosting: true,
		active: true,
		createdAt: at,
		updatedAt: at,
		updatedBy: null,
	});
	const voucher = (id: string, key: string, date: string, amount: number) =>
		JournalVoucher.parse({
			id,
			number: `JV/26-27/${id}`,
			kind: 'journal',
			date,
			narration: 'Rent',
			lines: [
				{ ledgerId: 'rent', locationId: 'loc_bar', gstRegistrationId: 'reg_wb', debitPaise: amount },
				{ ledgerId: 'cash', locationId: 'loc_bar', gstRegistrationId: 'reg_wb', creditPaise: amount },
			],
			idempotencyKey: key,
			totalPaise: amount,
			createdAt: at,
		});

	beforeAll(async () => {
		await connectMongo();
		await Promise.all(models.map((m) => m.syncIndexes()));
		await wipe();
	});
	afterAll(async () => {
		await wipe();
		await disconnectMongo();
	});
	afterEach(() => vi.restoreAllMocks());

	it('seeds the chart once and saves ledgers only over the copy read', async () => {
		const chart = {
			groups: [
				{
					id: 'g_cash',
					systemKey: 'cash_in_hand',
					roles: ['cash_in_hand'],
					name: 'Cash in hand',
					parentId: null,
					nature: 'asset' as const,
					tradingAccount: false,
					order: 0,
					createdAt: at,
					updatedAt: at,
				},
			],
			ledgers: [ledger('cash', 'cash'), ledger('rent', null)],
		};
		// A server that stops between the groups and their ledgers leaves neither: the next start seeds both.
		vi.spyOn(LedgerModel, 'insertMany').mockRejectedValueOnce(new Error('the server stopped') as never);
		await expect(repo.seedChart(chart)).rejects.toThrow('the server stopped');
		expect(await repo.chart()).toEqual({ groups: [], ledgers: [] });
		// Two servers that start together write it once.
		const wrote = await Promise.all([repo.seedChart(chart), repo.seedChart(chart)]);
		expect(wrote.sort()).toEqual([false, true]);
		expect(await repo.seedChart(chart)).toBe(false);
		// Asked for in a step that is undone, it stays: the service asks once.
		await Promise.all([AccountGroupModel.deleteMany({}), LedgerModel.deleteMany({})]);
		const undone = inStep(async () => {
			expect(await repo.seedChart(chart)).toBe(true);
			throw new Error('refused');
		});
		await expect(undone).rejects.toThrow('refused');
		expect((await repo.chart()).ledgers.map((l) => l.id).sort()).toEqual(['cash', 'rent']);
		// Roles (accounts templates T1) are kept with the books.
		expect((await repo.chart()).groups[0]?.roles).toEqual(['cash_in_hand']);
		expect((await repo.chart()).ledgers.find((l) => l.id === 'cash')?.roles).toEqual(['cash']);
		const renamed = { ...ledger('rent', null), name: 'Shop rent', updatedAt: '2026-11-23T11:00:00.000Z' };
		await inStep((context) => repo.changeLedger(renamed, at, context));
		await expect(
			inStep((context) => repo.changeLedger({ ...renamed, name: 'Again' }, at, context)),
		).rejects.toBeInstanceOf(StaleRevisionError);
	});

	it('adds many ledgers in one go with the step they are made for, or none of them', async () => {
		const tx = new MongoTransactionManager();
		const many = ['tea', 'loan', 'van'].map((id) => ledger(id, null));
		const standing = async () => (await repo.chart()).ledgers.filter((l) => many.some((m) => m.id === l.id));
		await expect(
			tx.withTransaction(async (context) => {
				await repo.addLedgers(many, context);
				// Nobody else sees them before the step is saved, the chart included; the step itself does.
				expect(await standing()).toEqual([]);
				const inStep = await repo.ledgersIn(['g_cash'], context);
				expect(inStep).toEqual(expect.arrayContaining(many));
				expect(await repo.ledgersIn(['g_other'], context)).toEqual([]);
				expect(await repo.ledgersOf(['van', 'tea', 'none'], context)).toEqual([many[0], many[2]]);
				throw new Error('journal_refused');
			}),
		).rejects.toThrow('journal_refused');
		expect(await standing()).toEqual([]);
		await tx.withTransaction((context) => repo.addLedgers(many, context));
		expect(await standing()).toEqual(expect.arrayContaining(many));
		expect(await standing()).toHaveLength(3);
		await LedgerModel.deleteMany({ _id: { $in: many.map((l) => l.id) } });
	});

	it('adds and changes a ledger and adds a group with the step they are part of, or not at all', async () => {
		const add = (after: () => void) =>
			inStep(async (context) => {
				await repo.addLedger(ledger('till', null), context);
				after();
			});
		/** The till's name and the groups as they are saved, whatever step is running. */
		const names = async () => {
			const { ledgers, groups } = await repo.chart();
			return [ledgers.filter((one) => one.id === 'till').map((one) => one.name), groups.map((one) => one.id)];
		};
		await expect(
			add(() => {
				throw new Error('entry_refused');
			}),
		).rejects.toThrow('entry_refused');
		expect(await names()).toEqual([[], ['g_cash']]);
		await add(() => undefined);
		const group = (await repo.chart()).groups[0]!;
		const step = (work: () => void) =>
			inStep(async (context) => {
				await repo.changeLedger({ ...ledger('till', null), name: 'Front till' }, at, context);
				await repo.saveGroup({ ...group, id: 'g_tills', systemKey: null }, context);
				// The step reads what it changed; read as saved, nothing is changed yet.
				expect((await repo.ledgersIn(['g_cash'], context)).map((one) => one.name)).toContain('Front till');
				expect(await names()).toEqual([['till'], ['g_cash']]);
				const { groups, ledgers } = await repo.chartIn(context);
				expect([groups.map((one) => one.id).sort(), ledgers.map((one) => one.name)]).toEqual([
					['g_cash', 'g_tills'],
					expect.arrayContaining(['Front till']),
				]);
				work();
			});
		await expect(
			step(() => {
				throw new Error('box_refused');
			}),
		).rejects.toThrow('box_refused');
		expect(await names()).toEqual([['till'], ['g_cash']]);
		await step(() => undefined);
		expect(await names()).toEqual([['Front till'], ['g_cash', 'g_tills']]);
		// Somebody else saved it since it was read: refused, and nothing of the step stays.
		await expect(
			inStep((context) => repo.changeLedger(ledger('till', null), '2026-04-01', context)),
		).rejects.toBeInstanceOf(StaleRevisionError);
		await Promise.all([LedgerModel.deleteOne({ _id: 'till' }), AccountGroupModel.deleteOne({ _id: 'g_tills' })]);
	});

	it('writes a voucher with its lines in one transaction and refuses a repeated key', async () => {
		const tx = new MongoTransactionManager();
		await tx.withTransaction((context) =>
			repo.insertVoucher(voucher('v1', 'key-one-0001', '2026-11-05', 1_500_000), context),
		);
		expect(await JournalLineModel.countDocuments({ voucherId: 'v1' })).toBe(2);
		expect((await repo.findVoucherByKey('key-one-0001'))?.id).toBe('v1');
		await expect(repo.insertVoucher(voucher('v1b', 'key-one-0001', '2026-11-05', 10))).rejects.toThrow(
			'duplicate_voucher_key',
		);
		// A failed transaction leaves neither the voucher nor its lines.
		await expect(
			tx.withTransaction(async (context) => {
				await repo.insertVoucher(voucher('v9', 'key-nine-0009', '2026-11-06', 500), context);
				// The step's own lines count in it.
				expect(await repo.balanceBefore('rent', '2026-11-30', EVERY_PLACE, context)).toBe(1_500_500);
				throw new Error('document_failed');
			}),
		).rejects.toThrow('document_failed');
		expect(await JournalVoucherModel.exists({ _id: 'v9' })).toBeNull();
		expect(await JournalLineModel.countDocuments({ voucherId: 'v9' })).toBe(0);
	});

	it('saves a voucher of very many lines a group after the other, and all of them with its step or none', async () => {
		const tx = new MongoTransactionManager();
		const small = voucher('v8', 'key-eight-0008', '2026-10-05', 100);
		const long = {
			...small,
			lines: Array.from({ length: 2 * ROWS_AT_A_TIME + 2 }, (_, at) => ({
				...(small.lines[at % 2] as JournalVoucher['lines'][number]),
				narration: `Line ${at}`,
			})),
		};
		const saves = vi.spyOn(JournalLineModel, 'insertMany');
		const lines = () => JournalLineModel.find({ voucherId: 'v8' }).lean();
		await expect(
			tx.withTransaction(async (context) => {
				await repo.insertVoucher(long, context);
				throw new Error('document_failed');
			}),
		).rejects.toThrow('document_failed');
		expect(await lines()).toEqual([]);
		await tx.withTransaction((context) => repo.insertVoucher(long, context));
		expect(saves.mock.calls.map(([rows]) => (rows as unknown as unknown[]).length)).toEqual([
			ROWS_AT_A_TIME,
			ROWS_AT_A_TIME,
			2,
			ROWS_AT_A_TIME,
			ROWS_AT_A_TIME,
			2,
		]);
		saves.mockRestore();
		// Each line has its place in the voucher as its id, whichever group it came in.
		const narrations = new Map((await lines()).map((line) => [line._id, line['narration']]));
		expect(narrations.size).toBe(long.lines.length);
		expect(long.lines.every(({ narration }, at) => narrations.get(`v8:${at}`) === narration)).toBe(true);
		await JournalLineModel.deleteMany({ voucherId: 'v8' });
		await JournalVoucherModel.deleteOne({ _id: 'v8' });
	});

	it('reads balances, statement lines, the list and due reversals', async () => {
		await repo.insertVoucher({ ...voucher('v2', 'key-two-0002', '2026-11-20', 250_000), reverseOn: '2026-12-01' });
		expect(await repo.balanceBefore('rent', '2026-11-10', EVERY_PLACE)).toBe(1_500_000);
		expect(await repo.balanceBefore('cash', '2026-11-30', { every: false, ids: ['loc_bar'] })).toBe(-1_750_000);
		expect(await repo.balanceBefore('cash', '2026-11-30', { every: false, ids: ['loc_other'] })).toBe(0);
		const lines = await repo.statementLines('rent', '2026-11-10', '2026-11-30', EVERY_PLACE);
		expect(lines.map((l) => [l.number, l.debitPaise])).toEqual([['JV/26-27/v2', 250_000]]);
		const page = await repo.listVouchers({
			from: '2026-11-01',
			to: '2026-11-30',
			kinds: ['journal'],
			search: 'v2',
			page: 1,
			pageSize: 10,
		});
		expect(page.total).toBe(1);
		expect((await repo.dueReversals('2026-12-01')).map((v) => v.id)).toEqual(['v2']);
		await repo.markReversed('v2', 'v2r');
		await expect(repo.markReversed('v2', 'v2r2')).rejects.toThrow('already_reversed');
		expect(await repo.dueReversals('2026-12-01')).toEqual([]);
		expect(await repo.ledgerInUse('rent')).toBe(true);
		expect(await repo.balancesAt('2026-11-30', EVERY_PLACE)).toEqual({ rent: 1_750_000, cash: -1_750_000 });
	});

	it('keeps one lock per month and part, saved and read in the step that shuts it', async () => {
		const locks = new MongoPeriodLockRepository();
		const lock = (state: PeriodLock['state'], reason: string): PeriodLock => ({
			month: '2026-10',
			part: 'sales',
			state,
			reason,
			by: 'adm_1',
			at,
			reopenedOn: null,
		});
		const save = (...rows: PeriodLock[]) =>
			new MongoTransactionManager().withTransaction((context) => locks.save(rows, undefined, context));
		await save(lock('closed_for_staff', 'October done'));
		await save(lock('locked', 'GSTR-1 filed'));
		await save();
		expect(await locks.list()).toMatchObject([{ month: '2026-10', part: 'sales', state: 'locked' }]);
		// A step sees its own rows; undone with the step, they were never there.
		const undone = new MongoTransactionManager().withTransaction(async (context) => {
			await locks.save([{ ...lock('locked', 'November done'), month: '2026-11' }], undefined, context);
			expect((await locks.list(context)).map((row) => row.month)).toEqual(['2026-10', '2026-11']);
			expect(await locks.list()).toHaveLength(2);
			throw new Error('not kept');
		});
		await expect(undone).rejects.toThrow('not kept');
		expect(await locks.list()).toHaveLength(1);
	});

	it('gives a document lock to one person, lets them keep it, and frees it when stale', async () => {
		const locks = new MongoDocumentLockRepository();
		const mine = {
			documentType: 'voucher',
			documentId: 'v1',
			holderId: 'adm_a',
			holderName: 'A',
			since: at,
			lastActiveAt: at,
		};
		expect((await locks.acquire(mine, '2026-11-23T09:00:00.000Z')).holderId).toBe('adm_a');
		const theirs = { ...mine, holderId: 'adm_b', holderName: 'B', lastActiveAt: '2026-11-23T10:00:10.000Z' };
		expect((await locks.acquire(theirs, '2026-11-23T09:59:00.000Z')).holderId).toBe('adm_a');
		expect(await locks.touch('voucher', 'v1', 'adm_b', at)).toBe(false);
		expect((await locks.acquire(theirs, '2026-11-23T10:05:00.000Z')).holderId).toBe('adm_b');
		await locks.release('voucher', 'v1', 'adm_b');
		expect(await locks.get('voucher', 'v1')).toBeNull();
	});

	it('keeps drafts, saves them only over the copy read, and removes them', async () => {
		const draft = {
			id: 'vd_1',
			kind: 'journal' as const,
			date: '2026-11-30',
			narration: 'Electricity accrual',
			lines: [{ ledgerId: 'rent', locationId: '', debitPaise: 840_000, creditPaise: 0, narration: '' }],
			reverseOn: null,
			attachments: [{ assetId: 'ast_1', name: 'cesc-bill-nov.pdf' }],
			createdBy: 'adm_a',
			createdByName: 'A',
			createdAt: at,
			updatedAt: at,
			updatedBy: 'adm_a',
			key: null,
			postedVoucherId: null,
			postedNumber: null,
		};
		await repo.saveDraft(draft, null);
		const later = { ...draft, narration: 'Electricity accrual, November', updatedAt: '2026-11-23T11:00:00.000Z' };
		await repo.saveDraft(later, at);
		await expect(repo.saveDraft({ ...later, narration: 'x' }, at)).rejects.toBeInstanceOf(StaleRevisionError);
		expect((await repo.listDrafts()).map((d) => d.narration)).toEqual(['Electricity accrual, November']);
		expect((await repo.getDraft('vd_1'))?.attachments[0]?.name).toBe('cesc-bill-nov.pdf');
		await repo.deleteDraft('vd_1');
		expect(await repo.getDraft('vd_1')).toBeNull();
	});

	it('makes a keyed draft once, inside the caller’s transaction', async () => {
		await VoucherDraftModel.syncIndexes();
		const draft = (id: string, key: string | null) => ({
			id,
			kind: 'journal' as const,
			date: '2026-11-05',
			narration: 'Shop rent',
			lines: [],
			reverseOn: null,
			attachments: [],
			createdBy: null,
			createdByName: '',
			createdAt: at,
			updatedAt: at,
			updatedBy: null,
			key,
			postedVoucherId: null,
			postedNumber: null,
		});
		await repo.saveDraft(draft('vd_k1', 'recurring:rec_1:2026-11-05'), null);
		const second = repo.saveDraft(draft('vd_k2', 'recurring:rec_1:2026-11-05'), null);
		await expect(second).rejects.toThrow('duplicate_draft_key');
		// Drafts by hand carry no key and never collide.
		await repo.saveDraft(draft('vd_h1', null), null);
		await repo.saveDraft(draft('vd_h2', null), null);
		// A transaction that fails after the draft takes the draft back with it.
		const tx = new MongoTransactionManager();
		await expect(
			tx.withTransaction(async (context) => {
				await repo.saveDraft(draft('vd_k3', 'recurring:rec_1:2026-12-05'), null, context);
				throw new Error('entry_changed');
			}),
		).rejects.toThrow('entry_changed');
		expect(await repo.getDraft('vd_k3')).toBeNull();
		await tx.withTransaction(async (context) => {
			await repo.saveDraft({ ...draft('vd_k1', 'x'), narration: 'Shop rent, Nov' }, at, context);
		});
		expect(await repo.getDraft('vd_k1')).toMatchObject({ narration: 'Shop rent, Nov', key: 'x' });
		// Any other failure passes through as it came.
		const diskFull = new Error('disk_full');
		vi.spyOn(VoucherDraftModel, 'create').mockRejectedValueOnce(diskFull as never);
		await expect(repo.saveDraft(draft('vd_k4', null), null)).rejects.toBe(diskFull);
	});

	it('records a GST return as filed once per GSTIN, return and month', async () => {
		const gst = new MongoGstReturnRepository();
		const filing = {
			gstRegistrationId: 'reg_wb',
			gstin: '19DBYPS6736R1ZZ',
			returnType: 'GSTR-3B' as const,
			month: '2026-10',
			arn: 'AA1911261234567',
			filedOn: '2026-11-20',
			acknowledgement: null,
			by: 'adm_a',
			at,
			months: [],
		};
		await gst.insert(filing);
		await expect(gst.insert(filing)).rejects.toThrow('duplicate_gst_filing');
		expect(await gst.list()).toMatchObject([{ arn: 'AA1911261234567', month: '2026-10' }]);
	});

	it('reads every return when one is kept with an ARN the portal never gives, that one too (SA-28)', async () => {
		const gst = new MongoGstReturnRepository();
		const [good] = await gst.list();
		// Put there by hand, past the form's own check.
		const odd = { ...good!, month: '2026-09', arn: 'seen on paper' };
		await GstReturnModel.create([{ _id: 'reg_wb:GSTR-3B:2026-09', ...odd }]);
		expect((await gst.list()).map(({ month, arn }) => [month, arn])).toEqual([
			['2026-10', 'AA1911261234567'],
			['2026-09', 'seen on paper'],
		]);
		expect(await gst.remove(odd)).toBe(true);
	});

	it('takes back only the filing named, and the second of two presses finds nothing', async () => {
		const gst = new MongoGstReturnRepository();
		const [filing] = await gst.list();
		const key = { gstRegistrationId: 'reg_wb', returnType: 'GSTR-3B' as const, month: '2026-10', at: filing!.at };
		// A filing marked again since it was read is another filing: it stays.
		expect(await gst.remove({ ...key, at: '2026-11-24T10:00:00.000Z' })).toBe(false);
		const presses = await Promise.all([gst.remove(key), gst.remove(key)]);
		expect(presses.filter(Boolean)).toHaveLength(1);
		expect(await gst.list()).toEqual([]);
		await gst.insert(filing!);
		expect(await gst.list()).toMatchObject([{ arn: 'AA1911261234567' }]);
	});

	it('keeps tax invoice numbers unique per GSTIN, one invoice per shipment, and cancels once', async () => {
		const invoices = new MongoTaxInvoiceRepository();
		const party = { name: 'K.R. Marketing', gstin: '19DBYPS6736R1ZZ', address: 'Barasat', stateCode: '19' };
		const invoice = {
			id: 'ti_1',
			number: 'TI/26-27/000001',
			date: '2026-11-23',
			gstRegistrationId: 'reg_wb',
			gstin: '19DBYPS6736R1ZZ',
			locationId: 'loc_bar',
			orderId: 'ord_1',
			orderNumber: 'ST-2611-000001',
			shipmentId: 'shp_1',
			seller: party,
			buyer: { ...party, name: 'Rang Mahal', gstin: null, stateCode: '27' },
			placeOfSupply: '27',
			interState: true,
			lines: [
				{
					lineId: 'a',
					sku: 'S',
					title: 'Saree',
					hsn: '5007',
					quantity: 1,
					unit: 'PCS' as const,
					unitPriceINR: 105,
					ratePercent: 5,
					taxableINR: 100,
					cgstINR: 0,
					sgstINR: 0,
					igstINR: 5,
					totalINR: 105,
				},
			],
			shippingINR: 0,
			extraDeliveryINR: 0,
			taxableINR: 100,
			cgstINR: 0,
			sgstINR: 0,
			igstINR: 5,
			roundOffINR: 0,
			totalINR: 105,
			ratesPendingCa: true,
			billOfSupply: false,
			status: 'issued' as const,
			cancellation: null,
			voucherId: null,
			createdBy: null,
			createdAt: at,
		};
		await invoices.insert(invoice);
		await expect(invoices.insert({ ...invoice, id: 'ti_2', shipmentId: 'shp_2' })).rejects.toThrow(
			'duplicate_tax_invoice',
		);
		await expect(invoices.insert({ ...invoice, id: 'ti_3', number: 'TI/26-27/000002' })).rejects.toThrow(
			'duplicate_tax_invoice',
		);
		// The same number under another GSTIN is a different series.
		await invoices.insert({ ...invoice, id: 'ti_4', gstin: '16ABCDE1234F1Z5', shipmentId: 'shp_4' });
		expect((await invoices.listForOrder('ord_1')).map((i) => i.id)).toEqual(['ti_1', 'ti_4']);
		expect((await invoices.findByShipment('shp_1'))?.number).toBe('TI/26-27/000001');
		await invoices.cancel('ti_1', { at, by: 'adm_a', reason: 'Wrong buyer' });
		await expect(invoices.cancel('ti_1', { at, by: 'adm_a', reason: 'Again' })).rejects.toThrow(
			'invoice_not_cancellable',
		);
		expect(
			(await invoices.list({ from: '2026-11-01', to: '2026-11-30', search: 'rang', page: 1, pageSize: 10 }))
				.total,
		).toBe(2);
		// Issued before dispatch (for its e-way bill), several may wait without a parcel; each is tied to one once.
		await invoices.insert({ ...invoice, id: 'ti_5', number: 'TI/26-27/000005', shipmentId: null });
		await invoices.insert({ ...invoice, id: 'ti_6', number: 'TI/26-27/000006', shipmentId: null });
		await invoices.linkShipment('ti_5', 'shp_5');
		expect((await invoices.findByShipment('shp_5'))?.id).toBe('ti_5');
		await expect(invoices.linkShipment('ti_5', 'shp_6')).rejects.toThrow('invoice_already_linked');
		// Those of several parcels at once, for the rows of a courier's bill; the ones without a parcel are never among them.
		const ofParcels = await invoices.findByShipments(['shp_1', 'shp_5', 'shp_none']);
		expect(ofParcels.map((i) => [i.id, i.shipmentId]).sort()).toEqual([
			['ti_1', 'shp_1'],
			['ti_5', 'shp_5'],
		]);
		expect(await invoices.findByShipments([])).toEqual([]);
	});

	it('adds groups and new ledgers, and says why a write failed', async () => {
		await repo.saveGroup({
			id: 'g_bank',
			systemKey: null,
			roles: ['bank_accounts'],
			name: 'Bank accounts',
			parentId: null,
			nature: 'asset',
			tradingAccount: false,
			order: 1,
			createdAt: at,
			updatedAt: at,
		});
		expect((await repo.chart()).groups.map((g) => g.id)).toContain('g_bank');
		const add = (id: string) => inStep((context) => repo.addLedger(ledger(id, null), context));
		await add('hdfc');
		await expect(add('hdfc')).rejects.toBeInstanceOf(StaleRevisionError);
		await expect(inStep((context) => repo.changeLedger(ledger('ghost', null), at, context))).rejects.toBeInstanceOf(
			StaleRevisionError,
		);
		const boom = new Error('disk_full');
		vi.spyOn(LedgerModel, 'create').mockRejectedValueOnce(boom as never);
		await expect(add('sbi')).rejects.toBe(boom);
		vi.spyOn(JournalVoucherModel, 'create').mockRejectedValueOnce(boom as never);
		await expect(repo.insertVoucher(voucher('v7', 'key-seven-0007', '2026-11-07', 10))).rejects.toBe(boom);
		await AccountGroupModel.deleteMany({});
		vi.spyOn(AccountGroupModel, 'insertMany').mockRejectedValueOnce({ code: 11000 } as never);
		expect(await repo.seedChart({ groups: [], ledgers: [] })).toBe(false);
		vi.spyOn(AccountGroupModel, 'insertMany').mockRejectedValueOnce(boom as never);
		await expect(repo.seedChart({ groups: [], ledgers: [] })).rejects.toBe(boom);
	});

	it('finds vouchers by id and key, lists without filters, and reads lines with missing fields', async () => {
		expect((await repo.getVoucher('v1'))?.number).toBe('JV/26-27/v1');
		expect(await repo.getVoucher('nope')).toBeNull();
		expect(await repo.findVoucherByKey('no-such-key')).toBeNull();
		const all = await repo.listVouchers({
			from: '2026-11-01',
			to: '2026-11-30',
			kinds: [],
			search: ' ',
			page: 1,
			pageSize: 10,
		});
		expect(all.total).toBeGreaterThan(0);
		await JournalLineModel.create([
			{
				_id: 'odd:0',
				ledgerId: 'odd',
				voucherId: 'vo',
				number: 'N1',
				kind: 'journal',
				date: '2026-11-15',
				locationId: 'l',
			},
			{
				_id: 'odd:1',
				ledgerId: 'odd',
				voucherId: 'vo',
				number: 'N2',
				kind: 'journal',
				date: '2026-11-16',
				locationId: 'l',
				voucherNarration: 'From the voucher',
				debitPaise: 5,
			},
		]);
		expect(
			(await repo.statementLines('odd', '2026-11-01', '2026-11-30', EVERY_PLACE)).map((l) => [
				l.narration,
				l.debitPaise,
				l.creditPaise,
			]),
		).toEqual([
			['', 0, 0],
			['From the voucher', 5, 0],
		]);
	});

	it('takes over a lock, records a release asked for, and says when a lock vanished or failed', async () => {
		const locks = new MongoDocumentLockRepository();
		const lock = {
			documentType: 'creditNote',
			documentId: 'cn_1',
			holderId: 'adm_a',
			holderName: 'A',
			since: at,
			lastActiveAt: at,
		};
		expect(await locks.askRelease('creditNote', 'cn_1', 'B', at)).toBe(false);
		await locks.acquire(lock, '2026-11-23T09:00:00.000Z');
		expect(await locks.askRelease('creditNote', 'cn_1', 'B', '2026-11-23T10:00:30.000Z')).toBe(true);
		expect(await locks.get('creditNote', 'cn_1')).toMatchObject({ releaseAskedBy: 'B' });
		expect((await locks.takeOver({ ...lock, holderId: 'adm_b', holderName: 'B' })).holderId).toBe('adm_b');
		expect(await locks.get('creditNote', 'cn_1')).toMatchObject({ holderId: 'adm_b', releaseAskedBy: null });
		vi.spyOn(DocumentLockModel, 'findOneAndUpdate').mockImplementationOnce(() => {
			throw Object.assign(new Error('dup'), { code: 11000 });
		});
		await expect(locks.acquire({ ...lock, documentId: 'cn_gone' }, at)).rejects.toThrow(
			'document_lock_unavailable',
		);
		const boom = new Error('network');
		vi.spyOn(DocumentLockModel, 'findOneAndUpdate').mockImplementationOnce(() => {
			throw boom;
		});
		await expect(locks.acquire(lock, at)).rejects.toBe(boom);
	});

	it('reads invoices by id and parcel, and passes on a failed write', async () => {
		const invoices = new MongoTaxInvoiceRepository();
		expect((await invoices.get('ti_1'))?.number).toBe('TI/26-27/000001');
		expect(await invoices.get('nope')).toBeNull();
		expect(await invoices.findByShipment('shp_none')).toBeNull();
		expect(
			(await invoices.list({ from: '2026-11-01', to: '2026-11-30', search: '', page: 1, pageSize: 10 })).total,
		).toBe(4);
		const boom = new Error('disk_full');
		vi.spyOn(TaxInvoiceModel, 'create').mockRejectedValueOnce(boom as never);
		await expect(invoices.insert({ ...(await invoices.get('ti_1'))!, id: 'ti_9' })).rejects.toBe(boom);
		vi.spyOn(GstReturnModel, 'create').mockRejectedValueOnce(boom as never);
		await expect(
			new MongoGstReturnRepository().insert((await new MongoGstReturnRepository().list())[0]!),
		).rejects.toBe(boom);
	});
});
