import { AsyncLocalStorage } from 'node:async_hooks';

import { DEFAULT_DOCUMENT_NUMBERING, type FixedAsset, type NumberSeriesKey } from '@saha-textile/contracts';
import { StaleRevisionError, type TransactionContext } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { isDuplicateKeyError, raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { connectMongo, disconnectMongo } from '../src/connection';
import { keepOrderChildNumbersOnce } from '../src/migrations/order-child-number-keys';
import { FixedAssetModel } from '../src/models/bank.model';
import { ORDER_PARCEL_NUMBER_KEY, ORDER_REQUEST_NUMBER_KEY } from '../src/models/guarded-indexes';
import { SiteSettingModel } from '../src/models/index';
import { IssuedNumberModel } from '../src/models/issued-number.model';
import { PaymentRequestModel, ShipmentModel } from '../src/models/orders-build.model';
import { SequenceModel } from '../src/models/purchasing.model';
import { MongoFixedAssetRepository } from '../src/repositories/fixed-asset.repository';
import { MongoDocumentNumberingRepository } from '../src/repositories/orders-build.repository';
import { MongoNumberAllocator, counterId } from '../src/repositories/purchasing.repository';
import { MongoTransactionManager, sessionFrom } from '../src/transaction-manager';

import { hasMongoEnv, insertRaw, runPrefix } from './mongo-test-env';

/**
 * The last numbering chunks (numbering review, 23 Dec 2026, N5 to N8), where two clicks or two copies must end as one:
 *  - the go-live answer on document numbers is saved over the revision read: two answers at once save one, also when
 *    the numbering record does not exist yet;
 *  - release step 0054 builds "one parcel number per order" and "one payment request number per order" only when no
 *    order holds a number twice, twice or by two copies at once, and after it two saves of one number save one;
 *  - two fixed assets saved with one tag save one, so the service can try the next tag;
 *  - a save that found no paper and a paper being issued at that moment meet on the counter, begun or not, so the later of
 *    the two runs again;
 *  - where a series stands (the Document numbering screen) agrees with the count the allocator gives next, and the
 *    register's period read places a line by its own day, or by its moment when it has no day.
 * It works on the shared settings record and builds indexes, so run it on a test database of its own:
 *   node scripts/secrets/test-login.mjs run saha_textile_s3c_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/numbering-screen-and-keys.persistence.test.ts
 */
/** Taken before any step runs: what is done through it never joins the transaction of a step under way. */
const outside = AsyncLocalStorage.snapshot();

describe.skipIf(!hasMongoEnv())('document numbering: the screen and the once-only keys (integration, rs0)', () => {
	const scope = runPrefix('n8');
	const year = String(3000 + Math.floor(Math.random() * 6000));
	const transactions = new MongoTransactionManager();
	const key = (series: NumberSeriesKey['series'], of = `${scope}co`): NumberSeriesKey => ({
		series,
		scope: of,
		year,
	});
	const print = (of: NumberSeriesKey) => (count: number) => `${of.series}/${of.year}/${count}`;
	const issue = (of: NumberSeriesKey, day: string, reportedIn?: string) =>
		transactions.withTransaction((context) =>
			new MongoNumberAllocator().issue(
				of,
				print(of),
				{ day, holder: null, by: 'adm_test', at: `${day}T06:00:00.000Z`, reportedIn },
				context,
			),
		);

	beforeAll(async () => {
		await connectMongo();
		await IssuedNumberModel.syncIndexes();
		await FixedAssetModel.syncIndexes();
	});
	afterAll(async () => {
		await SequenceModel.deleteMany({ _id: { $regex: `(@${scope}|:${year}$)` } });
		await IssuedNumberModel.deleteMany({ $or: [{ scope: { $regex: `^${scope}` } }, { year }] });
		for (const model of [ShipmentModel, PaymentRequestModel, FixedAssetModel])
			await model.deleteMany({ _id: { $regex: `^${scope}` } });
		await disconnectMongo();
	});

	describe('a save that meets a number being issued', () => {
		const allocator = new MongoNumberAllocator();
		const counter = (name: string) => key('taxInvoice', `${scope}${name}`);
		const met = (of: NumberSeriesKey) => transactions.withTransaction((context) => allocator.meet([of], context));
		/** How often a step ran that had read the database before `other` was saved whole. */
		const runs = async (
			other: () => Promise<unknown>,
			write: (context: TransactionContext) => Promise<unknown>,
		) => {
			let ran = 0;
			await transactions.withTransaction(async (context) => {
				ran += 1;
				await SequenceModel.exists({ _id: 'read-first' })
					.session(sessionFrom(context) ?? null)
					.exec();
				if (ran === 1) await outside(other);
				await write(context);
			});
			return ran;
		};
		const taken = (of: NumberSeriesKey) => (context: TransactionContext) =>
			allocator.issue(
				of,
				print(of),
				{ day: '2026-11-20', holder: null, by: null, at: '2026-11-20T06:00:00.000Z' },
				context,
			);

		it('runs again when the number came first, and the number’s step when the save did', async () => {
			for (const begun of [true, false]) {
				const [first, second] = [counter(`first${begun}`), counter(`second${begun}`)];
				if (begun) for (const of of [first, second]) await issue(of, '2026-11-02');
				expect(
					await runs(
						() => issue(first, '2026-11-20'),
						(context) => allocator.meet([first], context),
					),
				).toBe(2);
				expect(await runs(() => met(second), taken(second))).toBe(2);
				// No count was moved or skipped by it.
				const next = begun ? 3 : 2;
				expect([await allocator.peek(first), await allocator.peek(second)]).toEqual([next, next]);
			}
		});

		it('leaves a series that hasn’t begun as it was, so its opening number can still be given', async () => {
			const [fresh, opened] = [counter('fresh'), counter('opened')];
			const opening = {
				...{ ...opened, series: 'taxInvoice' as const, lastNumber: 41 },
				...{ note: 'from the bill book', setBy: null, setAt: '2026-12-23T06:00:00.000Z' },
			};
			expect((await allocator.setOpeningNumber(opening, null)).outcome).toBe('set');
			await transactions.withTransaction((context) => allocator.meet([fresh, opened], context));
			expect(await SequenceModel.exists({ _id: counterId(fresh) })).toBeNull();
			expect((await allocator.stands([opened]))[0]).toMatchObject({
				...{ nextCount: 42, opening: { lastNumber: 41, note: 'from the bill book' } },
			});
			expect(
				(await allocator.setOpeningNumber({ ...opening, ...fresh, lastNumber: 7 } as never, null)).outcome,
			).toBe('set');
			expect(await allocator.peek(fresh)).toBe(8);
			await expect(allocator.meet([fresh], {})).rejects.toThrow('number_outside_transaction');
		});
	});

	it('saves one of two go-live answers given at once, with and without a saved numbering record', async () => {
		const numbering = () => new MongoDocumentNumberingRepository();
		const answer = (by: string, revision: number) =>
			numbering().save(
				{
					...DEFAULT_DOCUMENT_NUMBERING,
					openingConfirmed: { answer: 'starts_at_one', by, at: '2026-12-23T06:00:00.000Z' },
				},
				revision,
			);
		// No record yet: both read the accepted table at revision 0.
		await SiteSettingModel.deleteOne({ _id: 'orders.numbering' });
		const first = await raceAtOnce(2, (index) => answer(`adm_${index}`, 0));
		expect(first.filter((result) => result.ok)).toHaveLength(1);
		expect(first.find((result) => !result.ok)?.error).toBeInstanceOf(StaleRevisionError);
		const saved = await numbering().get();
		expect(saved.revision).toBe(1);
		expect(saved.openingConfirmed?.answer).toBe('starts_at_one');
		// A record exists: both read revision 1.
		const second = await raceAtOnce(2, (index) => answer(`adm_again_${index}`, 1));
		expect(second.filter((result) => result.ok)).toHaveLength(1);
		expect(second.find((result) => !result.ok)?.error).toBeInstanceOf(StaleRevisionError);
		expect((await numbering().get()).revision).toBe(2);
		// A save over a revision already passed never writes.
		await expect(answer('adm_late', 0)).rejects.toBeInstanceOf(StaleRevisionError);
		await SiteSettingModel.deleteOne({ _id: 'orders.numbering' });
	});

	it('builds the parcel and payment request number keys only when no order holds a number twice', async () => {
		const names = async (model: { collection: { indexes(): Promise<Array<{ name?: string }>> } }) =>
			(await model.collection.indexes()).map((index) => index.name);
		for (const model of [ShipmentModel, PaymentRequestModel]) {
			for (const name of [ORDER_PARCEL_NUMBER_KEY.name, ORDER_REQUEST_NUMBER_KEY.name])
				if ((await names(model).catch((): Array<string | undefined> => [])).includes(name))
					await model.collection.dropIndex(name);
		}
		const order = `${scope}ord`;
		const parcel = (id: string, number: string) =>
			insertRaw(ShipmentModel, { _id: `${scope}${id}`, orderId: order, number, createdAt: '2026-12-23' });
		const request = (id: string, number: string) =>
			insertRaw(PaymentRequestModel, {
				_id: `${scope}${id}`,
				orderId: order,
				number,
				tokenHash: `${scope}${id}`,
				createdAt: '2026-12-23',
			});
		await parcel('p1', 'ST-1/P1');
		await parcel('p1b', 'ST-1/P1');
		await request('q1', 'ST-1/Q1');

		// One parcel number is on two parcels: that key waits and names them; the other key is built.
		const waited = await keepOrderChildNumbersOnce();
		expect(waited).toContain('FOR A PERSON: parcel numbers: 1 number is on more than one record');
		expect(waited).toContain(`ST-1/P1: ${scope}p1, ${scope}p1b`);
		expect(waited).toContain('payment request numbers: the key was built');
		expect(await names(ShipmentModel)).not.toContain(ORDER_PARCEL_NUMBER_KEY.name);
		expect(await names(PaymentRequestModel)).toContain(ORDER_REQUEST_NUMBER_KEY.name);

		// Put right by a person, then run again by two copies at once: built once, both answers sound.
		await ShipmentModel.deleteOne({ _id: `${scope}p1b` });
		const twice = await raceAtOnce(2, () => keepOrderChildNumbersOnce());
		expect(twice.every((result) => result.ok)).toBe(true);
		expect(await names(ShipmentModel)).toContain(ORDER_PARCEL_NUMBER_KEY.name);
		expect(await keepOrderChildNumbersOnce()).toBe(
			'parcel numbers: the key is in place; payment request numbers: the key is in place',
		);

		// From now on two saves of one number within an order save one; another order may hold the same number.
		const parcels = await raceAtOnce(2, (index) => parcel(`p2_${index}`, 'ST-1/P2'));
		expect(parcels.filter((result) => result.ok)).toHaveLength(1);
		expect(isDuplicateKeyError(parcels.find((result) => !result.ok)?.error)).toBe(true);
		const requests = await raceAtOnce(2, (index) => request(`q2_${index}`, 'ST-1/Q2'));
		expect(requests.filter((result) => result.ok)).toHaveLength(1);
		expect(isDuplicateKeyError(requests.find((result) => !result.ok)?.error)).toBe(true);
		await insertRaw(ShipmentModel, { _id: `${scope}other`, orderId: `${scope}ord2`, number: 'ST-1/P2' });
		// Counted on the collection itself: the model's query drops a field its schema does not declare.
		expect(
			await ShipmentModel.collection.countDocuments({ _id: { $regex: `^${scope}` } as never, number: 'ST-1/P2' }),
		).toBe(2);
	});

	it('saves one of two fixed assets that take the same tag', async () => {
		const asset = (index: number) =>
			({ id: `${scope}fa_${index}`, tag: `${scope}FA-0001`, name: `Asset ${index}`, version: 0 }) as FixedAsset;
		const two = await raceAtOnce(2, (index) => new MongoFixedAssetRepository().insert(asset(index)));
		expect(two.filter((result) => result.ok)).toHaveLength(1);
		const refused = two.find((result) => !result.ok)?.error as Error;
		expect(refused.message).toBe('fixed_asset_tag_taken');
		expect(await FixedAssetModel.countDocuments({ tag: `${scope}FA-0001` })).toBe(1);
	});

	it('says where a series stands as the allocator would count next, and reads a period by each line’s day', async () => {
		const allocator = new MongoNumberAllocator();
		const used = key('taxInvoice');
		const opened = key('creditNote');
		const unused = key('debitNote');
		await issue(used, '2026-11-20');
		await issue(used, '2026-12-02');
		const opening = {
			...opened,
			series: 'creditNote' as const,
			lastNumber: 40,
			note: 'from the bill book',
			setBy: 'adm_test',
			setAt: '2026-12-23T06:00:00.000Z',
		};
		expect((await allocator.setOpeningNumber(opening, null)).outcome).toBe('set');

		const [a, b, c] = await allocator.stands([used, opened, unused]);
		expect(a?.nextCount).toBe(3);
		expect(a?.last?.number).toBe(`taxInvoice/${year}/2`);
		expect(a?.opening).toBeNull();
		expect(b?.nextCount).toBe(41);
		expect(b?.last).toBeNull();
		expect(b?.opening?.lastNumber).toBe(40);
		expect(c).toMatchObject({ nextCount: 1, last: null, opening: null });
		for (const stand of [a, b, c])
			expect(stand?.nextCount).toBe(await allocator.peek((stand as { key: NumberSeriesKey }).key));
		// A counter ahead of its register (raised by a release step) still answers the counter's next count.
		await SequenceModel.updateOne({ _id: counterId(used) }, { $set: { seq: 9 } });
		expect((await allocator.stands([used]))[0]?.nextCount).toBe(10);

		// A line found by release step 0039 has no day: it is placed by the India day of the moment it keeps.
		const found = {
			...key('taxInvoice'),
			count: 30,
			number: `taxInvoice/${year}/30`,
			day: null,
			holder: null,
			issuedBy: null,
			// 19:00 UTC on 30 November is already 1 December in India.
			issuedAt: '2026-11-30T19:00:00.000Z',
			source: 'found',
		};
		await insertRaw(IssuedNumberModel, { _id: `taxInvoice|${found.scope}|${found.number}`, ...found });
		const read = (from: string, to: string) =>
			allocator
				.issuedBetween({ series: ['taxInvoice', 'creditNote'], scopes: [`${scope}co`], from, to })
				.then((lines) => lines.map((line) => line.count));
		expect(await read('2026-11-01', '2026-11-30')).toEqual([1]);
		expect(await read('2026-12-01', '2026-12-31')).toEqual([2, 30]);
		expect(await read('2027-01-01', '2027-01-31')).toEqual([]);
		// Another scope's lines are not read.
		expect(
			await allocator.issuedBetween({
				series: ['taxInvoice'],
				scopes: [`${scope}elsewhere`],
				from: '2026-01-01',
				to: '2027-12-31',
			}),
		).toEqual([]);
	});

	it('reads a return’s papers by the month a late one carries, and every other one by its day', async () => {
		const allocator = new MongoNumberAllocator();
		const own = key('taxInvoice', `${scope}late`);
		await issue(own, '2026-11-20');
		await issue(own, '2026-11-28', '2026-12');
		await issue(own, '2026-11-29', 'none');
		await issue(own, '2026-12-02');
		const found = { ...own, count: 30, number: `taxInvoice/${year}/30`, holder: null, issuedBy: null };
		await insertRaw(IssuedNumberModel, {
			_id: `taxInvoice|${own.scope}|${found.number}`,
			...found,
			day: null,
			issuedAt: '2026-12-10T06:00:00.000Z',
			source: 'found',
		});
		const read = async (month: string, last: string, months?: string[]) =>
			(
				await allocator.issuedBetween({
					series: ['taxInvoice'],
					scopes: [own.scope],
					from: `${month}-01`,
					to: `${month}-${last}`,
					months,
				})
			).map((line) => [line.count, line.reportedIn]);
		expect(await read('2026-11', '30', ['2026-11'])).toEqual([[1, undefined]]);
		expect(await read('2026-12', '31', ['2026-12'])).toEqual([
			[2, '2026-12'],
			[4, undefined],
			[30, undefined],
		]);
		// By the days alone, each line is on its own.
		expect((await read('2026-11', '30')).map(([count]) => count)).toEqual([1, 2, 3]);
	});
});
