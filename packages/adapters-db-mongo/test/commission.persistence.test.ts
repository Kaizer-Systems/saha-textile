import type {
	CommissionEntry,
	CommissionException,
	CommissionRuleSet,
	CommissionRuleSetBody,
	CommissionSettings,
} from '@saha-textile/contracts';
import {
	PREMADE_COMMISSION_RULE_SETS,
	premadeCommissionRuleSetId,
	type TransactionContext,
} from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { seedPremadeCommissionRuleSets } from '../src/migrations/commission-premade';
import { addSalesmanToStarterTaxInvoices } from '../src/migrations/tax-invoice-salesman-line';
import {
	CommissionEntryModel,
	CommissionExceptionModel,
	CommissionRuleSetModel,
	CommissionRuleSetVersionModel,
	CommissionSettingsModel,
	CreditNoteModel,
	DocumentFormatModel,
	OrderModel,
	TaxInvoiceModel,
} from '../src/models/index';
import { MongoCommissionRepository } from '../src/repositories/commission.repository';
import { MongoTransactionManager, sessionFrom } from '../src/transaction-manager';
import { hasMongoEnv, runPrefix } from './mongo-test-env';

/**
 * Salesman and commission against the replica set: rule sets refuse a stale save, activation writes the version and
 * the set together, pre-made sets are written once, the settings document, exceptions, and entries with their
 * once-per key, versions and the salesman's sales tally.
 */
describe.runIf(hasMongoEnv())('commission persistence (rs0)', () => {
	const repository = new MongoCommissionRepository();
	const P = runPrefix('commission');
	const at = '2026-12-23T10:00:00.000Z';
	const body: CommissionRuleSetBody = {
		steps: [{ id: 'each', scope: 'eachLine', node: { kind: 'result', id: 'r', result: { kind: 'nothing' } } }],
		combine: 'sum',
		adjust: [],
		leavesOut: { saleEventPieces: false, discountAbovePercent: null },
		inForce: { from: null, to: null },
	};
	const ruleSet = (id: string, over: Partial<CommissionRuleSet> = {}): CommissionRuleSet => ({
		id: `${P}${id}`,
		name: `Set ${id}`,
		description: '',
		use: 'counter',
		kind: 'own',
		premadeKey: null,
		copiedFromId: null,
		activeVersion: null,
		draft: body,
		hasDraftChanges: true,
		testSales: [],
		revision: 0,
		createdAt: at,
		updatedAt: at,
		updatedBy: null,
		...over,
	});
	const entry = (id: string, over: Partial<CommissionEntry> = {}): CommissionEntry => ({
		id: `${P}${id}`,
		kind: 'earned',
		key: `${P}earn:sale:${id}`,
		employeeId: `${P}emp`,
		employeeName: 'Sohini Pal',
		employeeCode: 'E015',
		locationId: 'loc_mad',
		orderId: `${P}ord`,
		orderNumber: 'ST-1',
		invoiceId: null,
		invoiceNumber: null,
		lineId: id,
		stepId: 'each',
		itemTitle: 'Saree',
		saleDate: '2026-12-02',
		taxableINR: 1000,
		amountINR: 10,
		earnedINR: 10,
		ruleSetId: null,
		ruleSetName: '',
		ruleSetVersion: null,
		trace: null,
		saleFacts: null,
		payDate: '2026-12-09',
		paidMonth: null,
		paidRunId: null,
		cuts: [],
		takesBack: null,
		recovered: [],
		status: 'open',
		writtenOffBy: null,
		createdAt: at,
		createdBy: null,
		version: 0,
		...over,
	});

	beforeAll(async () => {
		await connectMongo();
	});

	afterAll(async () => {
		const mine = { _id: new RegExp(`^${P}`) };
		await CommissionRuleSetModel.deleteMany(mine).exec();
		await CommissionRuleSetVersionModel.deleteMany(mine).exec();
		await CommissionExceptionModel.deleteMany(mine).exec();
		await CommissionEntryModel.deleteMany(mine).exec();
		await CreditNoteModel.deleteMany(mine).exec();
		await OrderModel.deleteMany(mine).exec();
		await TaxInvoiceModel.deleteMany(mine).exec();
		await DocumentFormatModel.deleteMany(mine).exec();
		await disconnectMongo();
	});

	it('creates once, saves and deletes against the revision, and activates set and version together', async () => {
		expect(await repository.createRuleSet(ruleSet('a'))).toBe(true);
		expect(await repository.createRuleSet(ruleSet('a', { name: 'Again' }))).toBe(false);
		expect((await repository.findRuleSet(`${P}a`))?.name).toBe('Set a');
		expect(await repository.findRuleSet(`${P}none`)).toBeNull();
		expect(await repository.saveRuleSet(ruleSet('a', { name: 'Renamed', revision: 1 }), 0)).toBe(true);
		expect(await repository.saveRuleSet(ruleSet('a', { name: 'Stale', revision: 1 }), 0)).toBe(false);
		const version = {
			ruleSetId: `${P}a`,
			version: 1,
			body,
			activatedAt: at,
			activatedBy: null,
			acceptedChanges: [],
		};
		expect(await repository.activate(ruleSet('a', { activeVersion: 1, revision: 2 }), version, 0)).toBe(false);
		expect(await repository.activate(ruleSet('a', { activeVersion: 1, revision: 2 }), version, 1)).toBe(true);
		expect((await repository.listVersions(`${P}a`)).map((v) => v.version)).toEqual([1]);
		expect(await repository.versionsOf([])).toEqual([]);
		expect((await repository.versionsOf([`${P}a`])).map((v) => v.ruleSetId)).toEqual([`${P}a`]);
		expect((await repository.listRuleSets()).some((s) => s.id === `${P}a`)).toBe(true);
		// Held only while it is active, and nothing of it changes by that.
		await repository.createRuleSet(ruleSet('unused'));
		const before = await repository.findRuleSet(`${P}a`);
		expect(await repository.holdRuleSet(`${P}a`)).toBe(true);
		expect(await repository.findRuleSet(`${P}a`)).toEqual(before);
		expect(await repository.holdRuleSet(`${P}unused`)).toBe(false);
		expect(await repository.holdRuleSet(`${P}none`)).toBe(false);
		expect(await repository.deleteRuleSet(`${P}a`, 0)).toBe(false);
		expect(await repository.deleteRuleSet(`${P}a`, 2)).toBe(true);
	});

	it('writes the pre-made sets once', async () => {
		await seedPremadeCommissionRuleSets(new Date(at));
		expect(await seedPremadeCommissionRuleSets(new Date(at))).toBe('wrote 0 pre-made commission rule sets');
		// A set that went missing is written again on its own.
		const gone = premadeCommissionRuleSetId(PREMADE_COMMISSION_RULE_SETS[0]?.key as string);
		await CommissionRuleSetModel.deleteOne({ _id: gone }).exec();
		expect(await seedPremadeCommissionRuleSets(new Date(at))).toBe('wrote 1 pre-made commission rule set');
		for (const premade of PREMADE_COMMISSION_RULE_SETS) {
			const id = premadeCommissionRuleSetId(premade.key);
			expect((await repository.findRuleSet(id))?.kind).toBe('premade');
			expect((await repository.listVersions(id))[0]?.version).toBe(1);
		}
	});

	it('keeps one settings document against its revision, and exceptions', async () => {
		const settings: CommissionSettings = {
			enabled: true,
			switchedAt: at,
			switchedBy: 'adm_owner',
			shops: [{ locationId: 'loc_mad', enabled: true, ruleSetId: 'crs_x', since: at, updatedBy: null }],
			revision: 1,
			updatedAt: at,
			updatedBy: null,
		};
		await CommissionSettingsModel.deleteOne({ _id: 'settings' }).exec();
		expect(await repository.getSettings()).toBeNull();
		expect(await repository.saveSettings(settings, 0)).toBe(true);
		expect(await repository.saveSettings(settings, 0)).toBe(false);
		expect(await repository.saveSettings({ ...settings, enabled: false, revision: 2 }, 1)).toBe(true);
		expect(await repository.saveSettings({ ...settings, revision: 3 }, 1)).toBe(false);
		expect((await repository.getSettings())?.enabled).toBe(false);
		await CommissionSettingsModel.deleteOne({ _id: 'settings' }).exec();
		const exception: CommissionException = {
			id: `${P}exc`,
			target: { kind: 'designation', designation: 'Store manager' },
			locationId: null,
			choice: { kind: 'none' },
			note: '',
			since: at,
			updatedAt: at,
			updatedBy: null,
		};
		await repository.saveException(exception);
		await repository.saveException({ ...exception, note: 'kept' });
		expect((await repository.listExceptions()).find((e) => e.id === exception.id)?.note).toBe('kept');
		expect(await repository.deleteException(exception.id)).toBe(true);
		expect(await repository.deleteException(exception.id)).toBe(false);
	});

	it('writes entries once per key, in the caller’s transaction, and saves them against their version', async () => {
		const tx = new MongoTransactionManager();
		await repository.insertEntries([]);
		await tx.withTransaction(async (context) => {
			await repository.insertEntries(
				[entry('l1'), entry('l2', { stepId: 'two', amountINR: 0, earnedINR: 0 })],
				context,
			);
			expect((await repository.entriesForOrder(`${P}ord`, context)).length).toBe(2);
		});
		await expect(repository.insertEntries([entry('l1', { id: `${P}other` })])).rejects.toThrow(
			'commission_entry_exists',
		);
		// Anything but the once-per key's refusal is passed on as it is (a key left empty fails the schema).
		await expect(repository.insertEntries([{ ...entry('bad'), key: '' }])).rejects.toThrow(/key/);
		expect((await repository.entriesForOrder(`${P}ord`)).map((e) => e.lineId)).toEqual(['l1', 'l2']);
		const [first] = await repository.entriesFor([`${P}emp`]);
		expect(await repository.saveEntry({ ...(first as CommissionEntry), paidMonth: '2026-12' }, 0)).toBe(true);
		expect(await repository.saveEntry({ ...(first as CommissionEntry), paidMonth: '2027-01' }, 0)).toBe(false);
		expect((await repository.entriesFor(null)).some((e) => e.id === `${P}l1` && e.version === 1)).toBe(true);
		// A second step of the same line counts its taxable value once; a line that earns nothing any more is still sold.
		await repository.insertEntries([
			entry('l1-b', { lineId: 'l1', key: `${P}earn:sale:l1:b`, stepId: 'b' }),
			entry('cut', { status: 'cancelled', taxableINR: 999 }),
		]);
		expect(await repository.salesBetween(`${P}emp`, '2026-12-01', '2026-12-31')).toBe(2999);
		expect(await repository.salesBetween(`${P}nobody`, '2026-12-01', '2026-12-31')).toBe(0);
	});

	it('adds up a salesman’s month without the pieces that came back and the bills given to somebody else', async () => {
		const seller = `${P}seller`;
		const bill = (id: string, over: Partial<CommissionEntry> = {}) =>
			entry(id, {
				employeeId: seller,
				orderId: `${P}ord_${id}`,
				invoiceId: `${P}ti_${id}`,
				lineId: 'silk',
				...over,
			});
		await repository.insertEntries([
			bill('kept'),
			bill('back', { taxableINR: 3000 }),
			bill('given'),
			bill('other', { saleDate: '2026-11-30' }),
			bill('minus', { kind: 'takeBack', taxableINR: -1000 }),
		]);
		const plain = { lineId: 'silk', quantity: 3 };
		await TaxInvoiceModel.collection.insertOne({ _id: `${P}ti_back`, lines: [plain] } as never);
		await CreditNoteModel.collection.insertOne({
			_id: `${P}cn`,
			invoiceId: `${P}ti_back`,
			status: 'issued',
			kind: 'sales_return',
			lines: [{ ...plain, quantity: 1 }],
		} as never);
		await OrderModel.collection.insertOne({
			_id: `${P}ord_given`,
			orderNumber: `${P}given`,
			salesman: { employeeId: `${P}another` },
			history: [{ kind: 'salesman', at }],
		} as never);
		// Its salesman was never changed, so it isn't read: what it says of them plays no part.
		await OrderModel.collection.insertOne({
			_id: `${P}ord_kept`,
			orderNumber: `${P}kept`,
			salesman: null,
			history: [{ kind: 'placed', at }],
		} as never);
		const month = (context?: TransactionContext) =>
			repository.salesBetween(seller, '2026-12-01', '2026-12-31', context);
		// The one kept, and two of the three pieces.
		expect(await month()).toBe(3000);
		// A credit note of the same step is counted too.
		await new MongoTransactionManager().withTransaction(async (context) => {
			await CreditNoteModel.updateOne(
				{ _id: `${P}cn` },
				{ $set: { status: 'cancelled' } },
				{ session: sessionFrom(context) },
			).exec();
			expect(await month(context)).toBe(4000);
		});
	});

	it('ticks the Salesman line on our tax invoice formats after Order date, once', async () => {
		const blocks = (facts: string[]) => [
			{ id: 'facts', type: 'facts', fields: facts },
			{ id: 'footer', type: 'footer', fields: ['pageNumber'] },
		];
		const make = (key: string, facts: string[]) =>
			DocumentFormatModel.create({ _id: `${P}${key}`, doc: 'taxInvoice', name: key, blocks: blocks(facts) });
		await make('standard', ['invoiceNo', 'orderDate', 'placeOfSupply']);
		await make('counter', ['invoiceNo', 'placeOfSupply']);
		await make('done', ['invoiceNo', 'orderDate', 'salesman']);
		await make('nofacts', []);
		await DocumentFormatModel.updateOne({ _id: `${P}nofacts` }, { $set: { blocks: [] } }).exec();
		const ids = ['standard', 'counter', 'done', 'nofacts'].map((k) => `${P}${k}`);
		expect(await addSalesmanToStarterTaxInvoices(ids)).toBe('added the Salesman line to 2 tax invoice formats');
		expect(await addSalesmanToStarterTaxInvoices(ids.slice(0, 1))).toBe(
			'added the Salesman line to 0 tax invoice formats',
		);
		const fields = async (key: string) =>
			((await DocumentFormatModel.findById(`${P}${key}`).lean().exec())?.blocks as { fields: string[] }[])[0]
				?.fields;
		expect(await fields('standard')).toEqual(['invoiceNo', 'orderDate', 'salesman', 'placeOfSupply']);
		expect(await fields('counter')).toEqual(['invoiceNo', 'placeOfSupply', 'salesman']);
		await DocumentFormatModel.create({
			_id: `${P}one`,
			doc: 'taxInvoice',
			name: 'one',
			blocks: blocks(['invoiceNo']),
		});
		expect(await addSalesmanToStarterTaxInvoices([`${P}one`])).toBe(
			'added the Salesman line to 1 tax invoice format',
		);
	});
});
