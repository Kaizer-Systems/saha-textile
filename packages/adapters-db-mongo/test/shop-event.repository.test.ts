import { ShopEvent } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { ShopEventModel } from '../src/models/index';
import { MongoShopEventRepository } from '../src/repositories/index';
import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { hasMongoEnv, insertRaw, runPrefix } from './mongo-test-env';

const P = runPrefix('evt');
const repo = new MongoShopEventRepository();

const event = (id: string, patch: Partial<ShopEvent> = {}): ShopEvent =>
	ShopEvent.parse({
		id: `${P}${id}`,
		type: 'sale',
		name: `${P} ${id}`,
		title: { en: `Sale ${id}` },
		startsAt: '2027-09-20T04:30:00.000Z',
		endsAt: '2027-09-27T18:29:00.000Z',
		...patch,
	});

describe.skipIf(!hasMongoEnv())('shop event repository (integration, rs0)', () => {
	beforeAll(async () => {
		await connectMongo();
		await ShopEventModel.syncIndexes();
	});

	afterAll(async () => {
		await ShopEventModel.deleteMany({ _id: { $regex: `^${P}` } });
		await disconnectMongo();
	});

	it('saves and reads an event with its pictures and side', async () => {
		const saved = await repo.create(
			event('a', {
				popupAssetIds: ['m1', 'm2'],
				imageVersions: { m1: 'phone_banner_4x5.as_is' },
				popupImageSide: 'left',
			}),
		);
		expect(saved).toMatchObject({
			popupAssetIds: ['m1', 'm2'],
			imageVersions: { m1: 'phone_banner_4x5.as_is' },
			popupImageSide: 'left',
			status: 'draft',
		});
		expect(await repo.findById(`${P}a`)).toMatchObject({ name: `${P} a`, startsAt: '2027-09-20T04:30:00.000Z' });
		expect(await repo.findById(`${P}missing`)).toBeNull();
	});

	it('reads the single picture of before 2026-11-10 as the list, and moves it on the next save', async () => {
		await insertRaw(ShopEventModel, {
			_id: `${P}old`,
			type: 'launch',
			name: `${P} old`,
			status: 'draft',
			popupAssetId: 'm_old',
		});
		const old = await repo.findById(`${P}old`);
		expect(old).toMatchObject({ popupAssetIds: ['m_old'], popupImageSide: 'right', title: {}, launch: {} });
		expect(await repo.transition(`${P}old`, 'draft', { popupAssetIds: old?.popupAssetIds }, 0)).toMatchObject({
			revision: 1,
		});
		const raw = await ShopEventModel.findById(`${P}old`).lean().exec();
		expect(raw?.popupAssetIds).toEqual(['m_old']);
		expect(raw && 'popupAssetId' in raw).toBe(false);
		await insertRaw(ShopEventModel, { _id: `${P}bare`, type: 'sale', name: `${P} bare`, status: 'draft' });
		expect((await repo.findById(`${P}bare`))?.popupAssetIds).toEqual([]);
	});

	it('lists by type, state and words, sorted as asked', async () => {
		await repo.create(event('b', { name: `${P} Beta`, startsAt: '2027-10-01T00:00:00.000Z', status: 'scheduled' }));
		await repo.create(event('c', { name: `${P} Gamma`, type: 'launch', endsAt: null, status: 'live' }));
		const mine = { search: P, page: 1, pageSize: 50 };
		expect((await repo.list({ ...mine, type: 'launch' })).items.map((row) => row.id)).toContain(`${P}c`);
		expect((await repo.list({ ...mine, status: 'scheduled' })).items.map((row) => row.id)).toEqual([`${P}b`]);
		expect((await repo.list({ ...mine, search: `${P} Gam` })).total).toBe(1);
		const byName = await repo.list({ ...mine, sort: 'name', direction: 'asc' });
		const names = byName.items.map((row) => row.name);
		expect(names).toEqual([...names].sort());
		const newest = await repo.list({ ...mine });
		expect(newest.items[0]?.id).toBe(`${P}b`);
		expect((await repo.list({ ...mine, sort: 'startsAt', direction: 'desc' })).items[0]?.id).toBe(`${P}b`);
		const published = (await repo.listPublished()).map((row) => row.id);
		expect(published).toEqual(expect.arrayContaining([`${P}b`, `${P}c`]));
		expect(published).not.toContain(`${P}a`);
	});

	it('moves an event on only from the expected state, and deletes', async () => {
		expect(await repo.transition(`${P}a`, 'scheduled', { status: 'live' })).toBeNull();
		const moved = await repo.transition(`${P}a`, 'draft', {
			status: 'scheduled',
			publishedAt: '2027-09-01T00:00:00.000Z',
		});
		expect(moved).toMatchObject({ status: 'scheduled', publishedAt: '2027-09-01T00:00:00.000Z' });
		// Published since the form was opened: no longer a draft to delete.
		expect(await repo.remove(`${P}a`)).toBe(false);
		await repo.transition(`${P}a`, 'scheduled', { status: 'draft' });
		expect(await repo.remove(`${P}a`)).toBe(true);
		expect(await repo.findById(`${P}a`)).toBeNull();
	});

	it('takes one of two changes made from the same copy, and counts every change (R1-09)', async () => {
		await repo.create(event('r'));
		const saves = await raceAtOnce(4, (index) => repo.transition(`${P}r`, 'draft', { name: `${P} ${index}` }, 0));
		expect(saves.filter((one) => one.ok && one.value).length).toBe(1);
		expect((await repo.findById(`${P}r`))?.revision).toBe(1);
		expect(await repo.transition(`${P}r`, ['draft', 'live'], { status: 'live' }, 0)).toBeNull();
		expect(await repo.transition(`${P}r`, ['draft', 'live'], { status: 'live' }, 1)).toMatchObject({ revision: 2 });
	});

	it('notes the message and the launch report alone and once, on an event cancelled meanwhile (R1-09)', async () => {
		await repo.create(event('n', { type: 'launch', endsAt: null, status: 'live' }));
		await repo.transition(`${P}n`, 'live', { status: 'cancelled', cancelledAt: '2027-09-21T00:00:00.000Z' });
		const report = { liveProductIds: ['p1'], liveCategoryIds: [], skippedProductIds: [], failed: [] };
		await repo.markMessageSent(`${P}n`, '2027-09-21T01:00:00.000Z');
		await repo.markMessageSent(`${P}n`, '2027-09-22T01:00:00.000Z');
		expect(await repo.noteLaunch(`${P}n`, report)).toBe(true);
		expect(await repo.noteLaunch(`${P}n`, { ...report, liveProductIds: [] })).toBe(false);
		expect(await repo.findById(`${P}n`)).toMatchObject({
			status: 'cancelled',
			messageSentAt: '2027-09-21T01:00:00.000Z',
			launchReport: { liveProductIds: ['p1'] },
			revision: 1,
		});
	});

	it('keeps the list a launch started with, and none on any other event', async () => {
		const launchList = {
			liveCategoryIds: ['c1'],
			productIds: ['p1', 'p2'],
			liveProductIds: [],
			skippedProductIds: ['p3'],
		};
		await repo.create(event('l', { type: 'launch', endsAt: null, status: 'live' }));
		expect((await repo.findById(`${P}l`))?.launchList).toBeNull();
		await repo.transition(`${P}l`, 'live', { launchList });
		expect((await repo.findById(`${P}l`))?.launchList).toEqual(launchList);
	});

	it('notes a product of a launch as put live once, of its list only, and none once the launch is over', async () => {
		const launchList = {
			liveCategoryIds: [],
			productIds: ['p1', 'p2', 'p3'],
			liveProductIds: [],
			skippedProductIds: [],
		};
		await repo.create(event('o', { type: 'launch', endsAt: null, status: 'live', launchList }));
		const noted = await raceAtOnce(4, () => repo.noteLaunched(`${P}o`, 'p1'));
		expect(noted.filter((one) => one.ok && one.value).length).toBe(1);
		expect(await repo.noteLaunched(`${P}o`, 'other')).toBe(false);
		await repo.transition(`${P}o`, 'live', { status: 'cancelled' });
		expect(await repo.noteLaunched(`${P}o`, 'p2')).toBe(false);
		expect((await repo.findById(`${P}o`))?.launchList?.liveProductIds).toEqual(['p1']);

		await repo.create(event('d', { type: 'launch', endsAt: null, status: 'live', launchList }));
		const report = { liveProductIds: [], liveCategoryIds: [], skippedProductIds: [], failed: [] };
		await repo.noteLaunch(`${P}d`, report);
		expect(await repo.noteLaunched(`${P}d`, 'p3')).toBe(false);
	});

	it('finds an event by its preview link until the link expires', async () => {
		await repo.create(event('p'));
		await repo.setPreview(`${P}p`, `${P}hash`, '2027-01-01T00:30:00.000Z');
		expect((await repo.findByPreview(`${P}hash`, '2027-01-01T00:00:00.000Z'))?.id).toBe(`${P}p`);
		expect(await repo.findByPreview(`${P}hash`, '2027-01-01T01:00:00.000Z')).toBeNull();
		expect(await repo.findByPreview(`${P}other`, '2027-01-01T00:00:00.000Z')).toBeNull();
	});
});
