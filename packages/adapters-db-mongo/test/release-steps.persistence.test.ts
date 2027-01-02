import { randomUUID } from 'node:crypto';

import { PERMISSION_CODES } from '@saha-textile/contracts';
import { runReleaseSteps, type DataMigration } from '@saha-textile/core-domain';
import { Schema, model, type Model } from 'mongoose';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { ReleaseMarkerModel, ReleaseMigrationModel, RoleModel } from '../src/models/index';
import { allModels, dataMigrationsStep, databaseIndexesStep, systemRolesStep } from '../src/release/database-steps';
import { DATA_MIGRATIONS } from '../src/release/data-migrations';
import { loadedPostalPlacesVersion, recordPostalPlacesLoaded } from '../src/release/postal-places-marker';
import { lastBuiltSearchVersion, recordSearchVersionBuilt } from '../src/release/search-marker';
import { SYSTEM_ROLE_IDS, ensureSystemRoles } from '../src/seed/system-roles';
import { hasMongoEnv } from './mongo-test-env';

describe('release steps without a database', () => {
	it('lists every exported model and keeps the migration list valid', () => {
		expect(allModels().length).toBeGreaterThan(40);
		expect(allModels().every((entry) => typeof entry.collection.collectionName === 'string')).toBe(true);
		expect(() => dataMigrationsStep(DATA_MIGRATIONS)).not.toThrow();
	});
});

describe.skipIf(!hasMongoEnv())('release steps (integration)', () => {
	const suffix = randomUUID().slice(0, 8);
	const ids = [`0001-test-${suffix}`, `0002-test-${suffix}`];
	const claimIds = [`0003-claim-${suffix}`, `0004-claim-${suffix}`, `0005-claim-${suffix}`];
	// A copy of the Administrator role, so other suites editing the real one never race this one.
	const roleId = `role_release_test_${suffix}`;
	let probe: Model<never>;

	beforeAll(async () => {
		await connectMongo();
		const schema = new Schema({ code: String, status: String }, { collection: `releaseProbe_${suffix}` });
		schema.index({ code: 1 }, { unique: true });
		probe = model(`ReleaseProbe_${suffix}`, schema) as unknown as Model<never>;
		await probe.collection.insertOne({ code: 'a', status: 'x' } as never);
		await probe.collection.createIndex({ status: 1 }, { name: 'left_by_hand' });
	});

	afterAll(async () => {
		await ReleaseMigrationModel.deleteMany({ _id: { $in: [...ids, ...claimIds] } });
		await probe.collection.drop().catch(() => undefined);
		await RoleModel.deleteOne({ _id: roleId });
		await disconnectMongo();
	});

	it('refreshes the roles and proves the Administrator holds every code', async () => {
		await ensureSystemRoles();
		await expect(systemRolesStep().check()).resolves.toEqual({
			ok: true,
			detail: expect.stringMatching(
				new RegExp(
					`^Administrator holds all ${PERMISSION_CODES.length} permissions; \\d+ active Administrators?$`,
				),
			),
		});

		const admin = await RoleModel.findById(SYSTEM_ROLE_IDS.administrator).lean().exec();
		await RoleModel.collection.insertOne({ ...admin, _id: roleId, key: `release_test_${suffix}` } as never);
		const step = systemRolesStep(roleId);
		await expect(step.check()).resolves.toMatchObject({ ok: true });
		const [first, ...rest] = PERMISSION_CODES;
		await RoleModel.updateOne({ _id: roleId }, { $set: { permissions: rest } });
		await expect(step.check()).resolves.toEqual({ ok: false, detail: `the Administrator role lacks ${first}` });
		await RoleModel.collection.updateOne({ _id: roleId } as never, { $unset: { permissions: '' } });
		await expect(step.check()).resolves.toMatchObject({
			ok: false,
			detail: expect.stringContaining(String(PERMISSION_CODES[1])),
		});
		await RoleModel.updateOne({ _id: roleId }, { $set: { permissions: [...PERMISSION_CODES], isSystem: false } });
		await expect(step.check()).resolves.toMatchObject({ ok: false, detail: expect.stringContaining('not marked') });
		await RoleModel.deleteOne({ _id: roleId });
		await expect(step.check()).resolves.toEqual({ ok: false, detail: 'the Administrator role is missing' });
	});

	it('builds the missing index, drops the hand-made one, and then reports nothing to do', async () => {
		const step = databaseIndexesStep(() => [probe]);
		const need = await step.needed();
		expect(need.needed).toBe(true);
		expect(need.reason).toContain(`releaseProbe_${suffix}`);
		await expect(step.check()).resolves.toMatchObject({ ok: false });
		// Mongoose may already have built the declared index when the model was compiled.
		await expect(step.run()).resolves.toMatch(/^rebuilt 1, created [01]$/);
		await expect(step.check()).resolves.toEqual({
			ok: true,
			detail: 'every index matches the models in 1 collection',
		});
		await expect(step.needed()).resolves.toEqual({ needed: false, reason: 'every index matches the models' });
	});

	it('runs each migration once, records it, and skips it next time', async () => {
		let runs = 0;
		const migrations: DataMigration[] = ids.map((id) => ({
			id,
			description: 'test',
			half: 'expand',
			up: async () => {
				runs += 1;
				return 'touched 0 records';
			},
		}));
		const events: string[] = [];
		const first = await runReleaseSteps([dataMigrationsStep(migrations)], (event) =>
			events.push(`${event.phase}:${event.detail}`),
		);
		expect(first.ran).toEqual(['data-migrations']);
		expect(runs).toBe(2);
		expect(events).toContain(`run:2 migrations pending: ${ids.join(', ')}`);
		expect(await ReleaseMigrationModel.countDocuments({ _id: { $in: ids } })).toBe(2);

		const second = await runReleaseSteps([dataMigrationsStep(migrations)], () => undefined);
		expect(second.skipped).toEqual(['data-migrations']);
		expect(runs).toBe(2);

		await ReleaseMigrationModel.deleteOne({ _id: ids[1] });
		await expect(dataMigrationsStep(migrations).check()).resolves.toEqual({
			ok: false,
			detail: `not recorded: ${ids[1]}`,
		});
	});

	it('runs a migration of a lower number that came later, where a higher one has run already', async () => {
		const places = '0158-shop-details-from-their-places';
		const photos = '0159-photos-of-product-drafts';
		const both = DATA_MIGRATIONS.filter(({ id }) => id === places || id === photos);
		const mine = { _id: { $in: [places, photos] } };
		await ReleaseMigrationModel.deleteMany(mine);
		try {
			// The release before this one knew only the photos' step.
			await dataMigrationsStep(both.filter(({ id }) => id === photos)).run();
			const first = await ReleaseMigrationModel.findById(photos).lean().exec();

			const step = dataMigrationsStep(both);
			await expect(step.needed()).resolves.toEqual({
				needed: true,
				reason: `1 migration pending: ${places}`,
			});
			await expect(step.run()).resolves.toMatch(new RegExp(`^${places}: [^;]+`));
			await expect(step.check()).resolves.toEqual({ ok: true, detail: '2 migrations recorded' });
			await expect(step.needed()).resolves.toEqual({ needed: false, reason: 'nothing pending' });
			// The one that had run was left alone.
			expect(await ReleaseMigrationModel.findById(photos).lean().exec()).toEqual(first);
		} finally {
			await ReleaseMigrationModel.deleteMany(mine);
		}
	});

	const migration = (id: string, up: () => Promise<string>): DataMigration => ({
		id,
		description: 'claim test',
		half: 'expand',
		up,
	});

	it('claims each migration before it runs, records who ran it, and old rows without a status count as done (S-07)', async () => {
		const [a] = claimIds as [string];
		await ReleaseMigrationModel.collection.insertOne({
			_id: a,
			description: 'from before the claim',
			half: 'expand',
			result: 'x',
			ranAt: new Date(1),
			ms: 1,
		} as never);
		const step = dataMigrationsStep([migration(a, async () => 'never')], Date.now, () => ({
			holder: 'runner-1',
			token: 'tok-1',
		}));
		await expect(step.needed()).resolves.toEqual({ needed: false, reason: 'nothing pending' });
		await ReleaseMigrationModel.deleteOne({ _id: a });

		await expect(step.run()).resolves.toBe(`${a}: never`);
		const row = await ReleaseMigrationModel.findById(a).lean().exec();
		expect(row).toMatchObject({ status: 'done', holder: 'runner-1', token: 'tok-1', result: 'never' });
		expect(row?.startedAt).toBeInstanceOf(Date);
		await expect(step.check()).resolves.toMatchObject({ ok: true });
	});

	it('lets only one of two runners at once run a migration', async () => {
		const [, b] = claimIds as [string, string];
		let runs = 0;
		const slow = migration(b, async () => {
			runs += 1;
			await new Promise((done) => setTimeout(done, 50));
			return 'touched 1 record';
		});
		const outcomes = await Promise.allSettled([
			dataMigrationsStep([slow], Date.now, () => ({ holder: 'runner-a', token: 'a' })).run(),
			dataMigrationsStep([slow], Date.now, () => ({ holder: 'runner-b', token: 'b' })).run(),
		]);
		expect(runs).toBe(1);
		expect(outcomes.map((outcome) => outcome.status).sort()).toEqual(['fulfilled', 'rejected']);
		const refused = outcomes.find((outcome) => outcome.status === 'rejected') as PromiseRejectedResult;
		expect(String(refused.reason)).toMatch(
			new RegExp(`migration ${b} (was claimed by another runner|was left running by runner-)`),
		);
	});

	it('records a migration that throws as failed, runs it again next release, and stops at one left running', async () => {
		const [, , c] = claimIds as [string, string, string];
		let attempt = 0;
		const flaky = migration(c, async () => {
			attempt += 1;
			if (attempt === 1) throw new Error('the collection was busy');
			if (attempt === 2) throw 'plain text';
			return 'touched 2 records';
		});
		const step = dataMigrationsStep([flaky], Date.now, () => ({ holder: 'runner-1', token: 'tok-1' }));
		await expect(step.run()).rejects.toThrow('the collection was busy');
		await expect(ReleaseMigrationModel.findById(c).lean().exec()).resolves.toMatchObject({
			status: 'failed',
			error: 'the collection was busy',
		});
		await expect(step.needed()).resolves.toMatchObject({ needed: true });
		await expect(step.run()).rejects.toBe('plain text');
		await expect(ReleaseMigrationModel.findById(c).lean().exec()).resolves.toMatchObject({ error: 'plain text' });

		// Another runner re-claimed the failed migration between the read and the claim.
		const claimSpy = vi.spyOn(ReleaseMigrationModel, 'findOneAndUpdate').mockReturnValueOnce({
			lean: () => ({ exec: async () => null }),
		} as never);
		await expect(step.run()).rejects.toThrow(`migration ${c} was claimed by another runner`);
		claimSpy.mockRestore();

		await expect(step.run()).resolves.toBe(`${c}: touched 2 records`);
		const done = await ReleaseMigrationModel.findById(c).lean().exec();
		expect(done).toMatchObject({ status: 'done', result: 'touched 2 records' });
		expect(done?.error).toBeUndefined();

		// A runner that stopped mid-way leaves the row running: the next release stops for a person.
		await ReleaseMigrationModel.updateOne(
			{ _id: c },
			{ $set: { status: 'running', holder: 'runner-9', startedAt: new Date('2026-12-16T01:00:00Z') } },
		);
		await expect(step.run()).rejects.toThrow(
			`migration ${c} was left running by runner-9 since 2026-12-16T01:00:00.000Z: check what it changed`,
		);
		await ReleaseMigrationModel.updateOne({ _id: c }, { $unset: { holder: 1, startedAt: 1 } });
		await expect(step.run()).rejects.toThrow(
			`migration ${c} was left running by an unknown runner since an unknown time`,
		);
		await expect(step.check()).resolves.toEqual({ ok: false, detail: `not recorded: ${c}` });
	});

	it('passes on a refusal that is not a lost claim', async () => {
		const create = vi.spyOn(ReleaseMigrationModel, 'create').mockRejectedValueOnce(new Error('disk full'));
		await expect(dataMigrationsStep([migration(`0009-disk-${suffix}`, async () => 'x')]).run()).rejects.toThrow(
			'disk full',
		);
		create.mockRestore();
	});
});

describe.skipIf(!hasMongoEnv())('search version marker (integration)', () => {
	it('remembers the last search version built', async () => {
		await connectMongo();
		const held = await ReleaseMarkerModel.findById('search-index-version').lean();
		try {
			await ReleaseMarkerModel.deleteOne({ _id: 'search-index-version' });
			await expect(lastBuiltSearchVersion()).resolves.toBeNull();
			await recordSearchVersionBuilt(7, new Date(1));
			await expect(lastBuiltSearchVersion()).resolves.toBe(7);
		} finally {
			await ReleaseMarkerModel.deleteOne({ _id: 'search-index-version' });
			if (held) await ReleaseMarkerModel.create(held);
			await disconnectMongo();
		}
	});
});

describe.skipIf(!hasMongoEnv())('postal places marker (integration)', () => {
	it('remembers the one map version whose postal places are loaded', async () => {
		await connectMongo();
		const mine = { _id: { $regex: /^postal-places:/ } };
		const held = await ReleaseMarkerModel.find(mine).lean();
		try {
			await ReleaseMarkerModel.deleteMany(mine);
			await expect(loadedPostalPlacesVersion()).resolves.toBeNull();
			await recordPostalPlacesLoaded('aaaaaaaaaaaaaaaa', 10, new Date(1));
			await recordPostalPlacesLoaded('4c180b02f67262d4', 12, new Date(2));
			await expect(loadedPostalPlacesVersion()).resolves.toBe('4c180b02f67262d4');
			// Only the latest version's marker stays, with how many places it stored.
			const rows = await ReleaseMarkerModel.find(mine).lean();
			expect(rows.map((row) => [row._id, row.value])).toEqual([['postal-places:4c180b02f67262d4', 12]]);
		} finally {
			await ReleaseMarkerModel.deleteMany(mine);
			if (held.length) await ReleaseMarkerModel.insertMany(held);
			await disconnectMongo();
		}
	});
});
