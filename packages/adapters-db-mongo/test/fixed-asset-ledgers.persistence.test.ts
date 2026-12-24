import { AccountGroup, FixedAsset, Ledger } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo, getMongoose } from '../src/connection';
import { giveFixedAssetLedgersTheirRoles } from '../src/migrations/fixed-asset-ledgers';
import { AccountGroupModel, FixedAssetModel, LedgerModel } from '../src/models/index';

import { hasMongoEnv } from './mongo-test-env';

/**
 * Release step 0088 on a real database: each fixed asset ledger found by its name gains its role once, two of one name
 * are named and left alone, and what a person has to answer is listed. Run twice, the second run changes nothing. It
 * reads every ledger and asset, so it empties its own test database first:
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_s26_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/fixed-asset-ledgers.persistence.test.ts
 */
const at = '2026-12-24T06:00:00.000Z';
const ledger = (id: string, name: string, over: Record<string, unknown> = {}) => {
	const { id: _id, ...rest } = Ledger.parse({
		id,
		name,
		groupId: 'grp_fixed_assets',
		nature: 'asset',
		roles: [],
		createdAt: at,
		updatedAt: at,
		...over,
	});
	return { _id, ...rest };
};
const asset = (tag: string, over: Record<string, unknown>) => {
	const { id: _id, ...rest } = FixedAsset.parse({
		id: `fa_${tag}`,
		tag,
		name: `Asset ${tag}`,
		categoryKey: 'computers',
		locationId: 'loc_1',
		costINR: 10_000,
		putToUseOn: '2026-04-01',
		lifeMonths: 36,
		residualINR: 500,
		taxRatePct: 40,
		status: 'active',
		assetLedgerId: 'led_a',
		createdBy: null,
		createdAt: at,
		updatedAt: at,
		version: 0,
		...over,
	});
	return { _id, ...rest };
};

describe.skipIf(!hasMongoEnv())('0088: fixed asset ledgers by role', () => {
	beforeAll(async () => {
		await connectMongo();
		const { connection } = getMongoose();
		if (connection.name !== 'saha_textile_s26_test')
			throw new Error(`not this test's database: ${connection.name}`);
		await connection.dropDatabase();
	}, 60_000);
	afterAll(() => disconnectMongo());

	it('gives each its role once, and lists what a person answers', async () => {
		expect(await giveFixedAssetLedgersTheirRoles()).toBe(
			'no chart yet, so no fixed asset ledgers to give roles to',
		);
		const { id: _id, ...group } = AccountGroup.parse({
			id: 'grp_fixed_assets',
			systemKey: 'fixed_assets',
			name: 'Fixed assets',
			parentId: null,
			nature: 'asset',
			tradingAccount: false,
			order: 1,
			createdAt: at,
			updatedAt: at,
		});
		await AccountGroupModel.create({ _id, ...group });
		await LedgerModel.create([
			ledger('led_acc', 'Accumulated depreciation'),
			ledger('led_comp', 'Computers', { roles: ['old_role'] }),
			ledger('led_v1', 'Vehicles'),
			ledger('led_v2', 'Vehicles'),
			ledger('led_furn_off', 'Furniture and fittings', { active: false }),
			ledger('led_other', 'Buildings', { groupId: 'grp_elsewhere' }),
		]);
		const entry = {
			voucherId: 'jv_1',
			bookedOn: '2026-11-01',
			before: { accumulatedPaise: 0, depreciatedThrough: null, charges: [] },
			by: null,
			at,
		};
		await FixedAssetModel.create([
			asset('FA-0001', { status: 'disposed', disposedOn: '2026-11-01', disposalINR: 0 }),
			asset('FA-0002', { status: 'disposed', disposedOn: '2026-11-01', disposalINR: 0, disposal: entry }),
			asset('FA-0003', { method: 'wdv', residualINR: 0 }),
			asset('FA-0004', { method: 'wdv' }),
		]);
		const first = await giveFixedAssetLedgersTheirRoles();
		expect(first).toContain('gave 2 fixed asset ledgers a role');
		expect(first).toContain('same name, to be merged by a journal: Vehicles');
		expect(first).toContain('1 disposed asset has no entry in the books');
		expect(first).toContain('FA-0001 Asset FA-0001');
		expect(first).not.toContain('FA-0002');
		expect(first).toContain('no residual value, to be given one or moved to straight line: FA-0003');
		const roles = async () =>
			Object.fromEntries(
				(await LedgerModel.find({}).sort({ _id: 1 }).lean<{ _id: string; roles: string[] }[]>().exec()).map(
					(row) => [row._id, row.roles],
				),
			);
		const after = await roles();
		expect(after).toEqual({
			led_acc: ['accumulated_depreciation'],
			led_comp: ['old_role', 'fixed_asset_computers'],
			led_furn_off: [],
			led_other: [],
			led_v1: [],
			led_v2: [],
		});
		expect(await giveFixedAssetLedgersTheirRoles()).toContain('gave 0 fixed asset ledgers a role');
		expect(await roles()).toEqual(after);
	});
});
