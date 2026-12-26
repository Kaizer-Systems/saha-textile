import { CompanyProfile } from '@saha-textile/contracts';
import type { OpeningStockRecord, TransactionContext } from '@saha-textile/core-domain';
import mongoose from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { TEST_DATABASE_NAME } from '../src/config';
import { connectMongo, disconnectMongo } from '../src/connection';
import {
	AuditLogModel,
	CompanyProfileModel,
	InventoryCostLayerModel,
	InventoryLedgerModel,
	OpeningStockModel,
	YearCloseModel,
} from '../src/models/index';
import { openingStockDayStep } from '../src/release/opening-stock-day';
import { MongoCompanyRepository } from '../src/repositories/company.repository';
import { MongoOpeningStockRepository } from '../src/repositories/purchasing.repository';
import { MongoTransactionManager } from '../src/transaction-manager';
import { hasMongoEnv, insertRaw } from './mongo-test-env';

/**
 * The day opening stock stands on, kept with the books' start (owner, 26 Dec 2026): a load, its stock movements and its
 * cost layers move together; and the release step that gives loads keyed before they had a day of their own theirs. A
 * database of its own, dropped at the end (the step reads every load and the company's one profile).
 *
 *   bash .claude/audit-verdict-23dec/dbtest.sh saha_textile_test pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/opening-stock-day.persistence.test.ts
 */
const base = process.env.MONGODB_DB_NAME ?? '';
const ownDatabase = TEST_DATABASE_NAME.test(base);
if (ownDatabase) process.env.MONGODB_DB_NAME = `${base}_opening_day`;

/** 14 March, India: the day the older loads were keyed. */
const KEYED_AT = '2026-03-14T07:30:00.000Z';
const NOW = new Date('2026-12-26T06:30:00.000Z');
const noonOf = (day: string) => new Date(`${day}T12:00:00+05:30`);

describe.skipIf(!hasMongoEnv() || !ownDatabase)('opening stock’s day (integration, rs0)', () => {
	const loads = new MongoOpeningStockRepository();
	const company = new MongoCompanyRepository();
	const transaction = <T>(work: (context: TransactionContext) => Promise<T>) =>
		new MongoTransactionManager().withTransaction(work);

	/** A posted load with its movements and layers; `on` null for one keyed before loads had a day of their own. */
	const addLoad = async (id: string, on: string | null, received: readonly (string | null)[]) => {
		const rows = received.map((receivedOn, index) => ({
			variantId: `var_${id}_${index}`,
			productId: 'prod_1',
			sku: `SKU-${id}-${index}`,
			quantity: 5,
			unitCostINR: 100,
			receivedOn,
			layerId: `lay_${id}_${index}`,
			note: '',
		}));
		await loads.save({
			id,
			number: `OS/${id}`,
			requestKey: `key_${id}`,
			postedAt: KEYED_AT,
			postedBy: 'adm_1',
			on,
			rows,
			totalUnits: rows.length * 5,
			totalValueINR: rows.length * 500,
		});
		for (const row of rows) {
			await insertRaw(InventoryLedgerModel, {
				_id: `mov_${row.layerId}`,
				variantId: row.variantId,
				referenceType: 'opening_stock',
				referenceId: id,
				quantityDelta: 5,
				docDate: on,
				createdAt: new Date(KEYED_AT),
			});
			await insertRaw(InventoryCostLayerModel, {
				_id: row.layerId,
				variantId: row.variantId,
				sourceType: 'opening_stock',
				sourceLineId: id,
				unitCostINR: 100,
				quantityReceived: 5,
				quantityRemaining: 3,
				receivedAt: row.receivedOn ? noonOf(row.receivedOn) : noonOf(on ?? '2026-03-14'),
				docDate: on,
				draws: [{ quantity: 2, at: new Date('2026-04-20T06:30:00.000Z'), on: '2026-04-20' }],
			});
		}
	};
	/** Goods from elsewhere, which no load's day touches. */
	const addBought = async () => {
		await insertRaw(InventoryLedgerModel, {
			_id: 'mov_bought',
			variantId: 'var_bought',
			referenceType: 'purchase_entry',
			referenceId: 'a',
			docDate: '2026-05-02',
		});
		await insertRaw(InventoryCostLayerModel, {
			_id: 'lay_bought',
			variantId: 'var_bought',
			sourceType: 'purchase_invoice',
			sourceLineId: 'a',
			receivedAt: noonOf('2026-05-02'),
			docDate: '2026-05-02',
		});
	};
	const standsOn = async (id: string) => {
		const load = await OpeningStockModel.findById(id).lean<{ on: string } & Pick<OpeningStockRecord, 'rows'>>();
		const ids = (load?.rows ?? []).map((row) => row.layerId);
		const layers = await InventoryCostLayerModel.find({ _id: { $in: ids } })
			.sort({ _id: 1 })
			.lean();
		const moves = await InventoryLedgerModel.find({ referenceType: 'opening_stock', referenceId: id })
			.sort({ _id: 1 })
			.lean();
		return {
			on: load?.on ?? null,
			typed: load?.rows.map((row) => row.receivedOn),
			moves: moves.map((row) => row.docDate),
			layers: layers.map((row) => row.docDate),
			came: layers.map((row) => row.receivedAt),
		};
	};
	const setCompany = (over: Partial<CompanyProfile>) =>
		company.saveProfile(
			CompanyProfile.parse({
				legalName: 'Test Textiles',
				booksStartOn: '2026-04-01',
				booksStartConfirmedAt: KEYED_AT,
				updatedAt: KEYED_AT,
				...over,
			}),
			null,
		);

	beforeAll(async () => {
		await connectMongo();
		await mongoose.connection.db?.dropDatabase();
		await OpeningStockModel.syncIndexes();
	});
	beforeEach(async () => {
		for (const model of [OpeningStockModel, InventoryLedgerModel, InventoryCostLayerModel, AuditLogModel])
			await model.collection.deleteMany({});
		await CompanyProfileModel.collection.deleteMany({});
		await YearCloseModel.collection.deleteMany({});
	});
	afterAll(async () => {
		await mongoose.connection.db?.dropDatabase();
		await disconnectMongo();
	});

	it('moves a load with its movements, its layers and its blank rows, and nothing else', async () => {
		await addLoad('a', '2026-03-31', ['2026-02-10', null]);
		await addLoad('b', '2026-03-31', [null]);
		await addLoad('old', null, ['2026-03-14']);
		await addBought();

		expect(await transaction((context) => loads.moveTo('2026-06-30', context))).toBe(2);
		expect(await standsOn('a')).toEqual({
			on: '2026-06-30',
			typed: ['2026-02-10', null],
			moves: ['2026-06-30', '2026-06-30'],
			layers: ['2026-06-30', '2026-06-30'],
			came: [noonOf('2026-02-10'), noonOf('2026-06-30')],
		});
		expect(await standsOn('b')).toMatchObject({ on: '2026-06-30', came: [noonOf('2026-06-30')] });
		// What was drawn already stays drawn.
		expect(await InventoryCostLayerModel.findById('lay_a_1').lean()).toMatchObject({
			quantityRemaining: 3,
			draws: [{ quantity: 2, on: '2026-04-20' }],
		});
		// Keyed before loads had a day of their own: the release step's.
		expect(await standsOn('old')).toMatchObject({ on: null, moves: [null], layers: [null] });
		expect(await InventoryLedgerModel.findById('mov_bought').lean()).toMatchObject({ docDate: '2026-05-02' });
		expect(await InventoryCostLayerModel.findById('lay_bought').lean()).toMatchObject({
			docDate: '2026-05-02',
			receivedAt: noonOf('2026-05-02'),
		});
		// The same day again moves nothing.
		expect(await transaction((context) => loads.moveTo('2026-06-30', context))).toBe(0);
	});

	it('counts the rows a start on an earlier day would put inside the books', async () => {
		await addLoad('a', '2026-03-31', ['2026-02-10', '2026-02-20', '2026-03-31', null]);
		await addLoad('old', null, ['2026-02-15']);
		expect(await loads.receivedBetween('2026-02-10', '2026-04-01')).toBe(3);
		expect(await loads.receivedBetween('2026-02-11', '2026-03-31')).toBe(1);
		expect(await loads.receivedBetween('2026-04-01', '2026-05-01')).toBe(0);
		expect(await transaction((context) => loads.receivedBetween('2026-02-10', '2026-04-01', context))).toBe(3);
	});

	it('saves the company with the loads or not at all', async () => {
		await setCompany({});
		await addLoad('a', '2026-03-31', [null]);
		const next = CompanyProfile.parse({ legalName: 'Test Textiles', booksStartOn: '2026-07-01' });
		await expect(
			transaction(async (context) => {
				await company.saveProfile(next, KEYED_AT, context);
				await loads.moveTo('2026-06-30', context);
				throw new Error('something failed later');
			}),
		).rejects.toThrow('something failed later');
		expect((await company.getProfile())?.booksStartOn).toBe('2026-04-01');
		expect(await standsOn('a')).toMatchObject({ on: '2026-03-31', moves: ['2026-03-31'], layers: ['2026-03-31'] });
	});

	describe('the release step', () => {
		const step = (move: boolean) => openingStockDayStep({ move, clock: () => NOW });
		const waiting = '1 opening-stock load still on the day of keying, waiting for a person';

		it('has nothing to do without older loads', async () => {
			await addLoad('a', '2026-03-31', [null]);
			expect(step(false)).toMatchObject({ key: 'opening-stock-day', cadence: 'once' });
			await expect(step(false).needed()).resolves.toEqual({ needed: false, reason: 'no load to move' });
			await expect(step(false).check()).resolves.toEqual({
				ok: true,
				detail: 'every load has a day of its own',
			});
		});

		it('waits for a start that is set and confirmed, and for a first year still open', async () => {
			await addLoad('old', null, ['2026-03-14']);
			await expect(step(true).needed()).resolves.toEqual({
				needed: true,
				reason: '1 opening-stock load on the day of keying',
			});
			await expect(step(true).run()).resolves.toBe(
				'nothing changed: Settings › Company has no day the books start',
			);
			await setCompany({ booksStartConfirmedAt: null });
			await expect(step(true).run()).resolves.toBe(
				'nothing changed: the day the books start (2026-04-01) is not confirmed in Settings › Company',
			);
			await CompanyProfileModel.collection.deleteMany({});
			await setCompany({});
			await insertRaw(YearCloseModel, { _id: '2026-27', closedAt: '2027-05-01T06:30:00.000Z' });
			await expect(step(true).run()).resolves.toBe(
				'nothing changed: the first year of the books (2026-27) is closed',
			);
			expect(await standsOn('old')).toMatchObject({ on: null, typed: ['2026-03-14'] });
			await expect(step(true).check()).resolves.toEqual({ ok: true, detail: waiting });
		});

		it('says first what it would do, then moves each load once, asked for by a person', async () => {
			// The start lies before the keying day, so one typed day lies inside the books.
			await setCompany({ booksStartOn: '2026-03-01' });
			await addLoad('old', null, ['2026-03-14', '2026-02-10', '2026-03-05']);
			await addLoad('two', null, ['2026-01-20']);
			await addLoad('new', '2026-02-28', [null]);
			const plan =
				'2 opening-stock loads (4 items) to 2026-02-28, the day before the books start. ' +
				'Without a received day of their own, and taking that day: 1 item. Their opening pieces become the oldest ' +
				'of the item. What was sold from them stays as it is; only later sales see the new order. ' +
				'With a received day after it, which stays as typed, though goods that came later belong on a purchase ' +
				'entry: 1 item: SKU-old-2 (OS/old, 2026-03-05).';
			await expect(step(false).run()).resolves.toBe(
				`nothing changed yet. ${plan} Take a backup, then run the release steps once with --opening-stock-day.`,
			);
			expect(await standsOn('old')).toMatchObject({ on: null, moves: [null, null, null] });

			await expect(step(true).run()).resolves.toBe(`moved. ${plan}`);
			const eve = '2026-02-28';
			expect(await standsOn('old')).toEqual({
				on: eve,
				typed: [null, '2026-02-10', '2026-03-05'],
				moves: [eve, eve, eve],
				layers: [eve, eve, eve],
				came: [noonOf(eve), noonOf('2026-02-10'), noonOf('2026-03-05')],
			});
			expect(await standsOn('two')).toMatchObject({ on: eve, typed: ['2026-01-20'] });
			const logged = await AuditLogModel.find({ action: 'openingStock.dated' }).sort({ entityId: 1 }).lean();
			expect(logged.map((row) => row.metadata)).toEqual([
				{ number: 'OS/old', keyedOn: '2026-03-14', on: eve, items: 3, blankItems: 1, laterItems: 1 },
				{ number: 'OS/two', keyedOn: '2026-03-14', on: eve, items: 1, blankItems: 0, laterItems: 0 },
			]);

			// A second run finds nothing.
			await expect(step(true).needed()).resolves.toMatchObject({ needed: false });
			await expect(step(true).check()).resolves.toMatchObject({ detail: 'every load has a day of its own' });
		});

		it('names at most twenty later items and counts the rest', async () => {
			await setCompany({ booksStartOn: '2026-03-01' });
			await addLoad(
				'old',
				null,
				Array.from({ length: 22 }, () => '2026-03-05'),
			);
			const said = await openingStockDayStep({ move: false }).run();
			expect(said).toContain('1 opening-stock load (22 items) to 2026-02-28');
			expect(said).toContain('SKU-old-19 (OS/old, 2026-03-05) and 2 more.');
			expect(said).not.toContain('SKU-old-20');
			expect(said).not.toContain('Without a received day');
		});

		it('stops when the start is moved while it works; run again, it takes the day in force', async () => {
			await setCompany({});
			await addLoad('one', null, ['2026-02-10']);
			await addLoad('two', null, ['2026-02-10']);
			// Another person confirms another start once the first load has its day: the step reads the start at its own
			// beginning, then once in each load's turn.
			const read = MongoCompanyRepository.prototype.getProfile;
			let reads = 0;
			const profile = vi.spyOn(MongoCompanyRepository.prototype, 'getProfile').mockImplementation(async function (
				this: MongoCompanyRepository,
			) {
				reads += 1;
				if (reads === 3)
					await CompanyProfileModel.updateOne({}, { $set: { booksStartOn: '2026-07-01' } }).exec();
				return read.call(this);
			});
			try {
				await expect(step(true).run()).rejects.toThrow(
					'the day the books start changed meanwhile: run the release steps again',
				);
			} finally {
				profile.mockRestore();
			}
			expect(await OpeningStockModel.countDocuments({ on: '2026-03-31' })).toBe(1);
			expect(await OpeningStockModel.countDocuments({ on: null })).toBe(1);
			// The real clock, as the release runs it.
			await expect(openingStockDayStep({ move: true }).run()).resolves.toMatch(/^moved\. 1 opening-stock load /);
			expect(await OpeningStockModel.countDocuments({ on: '2026-06-30' })).toBe(1);
		});
	});
});
