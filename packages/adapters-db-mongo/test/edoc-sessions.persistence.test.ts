import { randomBytes, randomUUID } from 'node:crypto';

import { LeasedEDocSessions, type EDocSession } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { expectOnce, raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { connectMongo, disconnectMongo } from '../src/connection';
import { JobLeaseModel } from '../src/models/cluster.model';
import { EDocSessionModel } from '../src/models/edocs.model';
import { MongoJobLeaseRepository } from '../src/repositories/cluster.repository';
import { MongoEDocSessionStore } from '../src/repositories/edocs.repository';
import { hasMongoEnv } from './mongo-test-env';

describe('the e-document session store without a database', () => {
	it('needs 32-byte keys', () => {
		expect(() => new MongoEDocSessionStore(randomBytes(16))).toThrow('EDOC_KEYS_KEY must be 32 bytes');
		expect(() => new MongoEDocSessionStore(randomBytes(32), randomBytes(8))).toThrow(
			'EDOC_KEYS_KEY_PREVIOUS must be 32 bytes',
		);
	});
});

/**
 * The GST e-document sign-ins every API copy shares (A-08), sealed with EDOC_KEYS_KEY, on the real replica set:
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/edoc-sessions.persistence.test.ts
 */
describe.skipIf(!hasMongoEnv())('shared e-document sign-ins (integration, rs0)', () => {
	const suffix = randomUUID().slice(0, 8);
	const key = randomBytes(32);
	const store = new MongoEDocSessionStore(key);
	const session = (token: string): EDocSession => ({ token, secret: 'c2Vr', expiresAt: Date.now() + 3_600_000 });

	beforeAll(async () => {
		await connectMongo();
		await EDocSessionModel.createIndexes();
	});

	afterAll(async () => {
		await EDocSessionModel.deleteMany({ _id: { $regex: suffix } });
		await JobLeaseModel.deleteMany({ _id: { $regex: suffix } });
		await disconnectMongo();
	});

	it('keeps a session sealed, reads it back, and reads a row it cannot open as none', async () => {
		const id = `irp:19AAACR5055K1Z5:${suffix}`;
		await expect(store.get(id)).resolves.toBeNull();
		await store.put(id, session('secret-token'));
		await expect(store.get(id)).resolves.toMatchObject({ token: 'secret-token', secret: 'c2Vr' });
		const raw = await EDocSessionModel.findById(id).lean().exec();
		expect(JSON.stringify(raw)).not.toContain('secret-token');
		expect(raw?.expiresAt).toBeInstanceOf(Date);
		await expect(new MongoEDocSessionStore(randomBytes(32)).get(id)).resolves.toBeNull();
		await store.put(id, { token: '', secret: null, expiresAt: Date.now() + 60_000 });
		await expect(store.get(id)).resolves.toBeNull();
	});

	it('opens a session sealed with the previous key during a planned change and seals it again', async () => {
		const id = `ewb:19AAACR5055K1Z5:${suffix}`;
		const oldKey = randomBytes(32);
		await new MongoEDocSessionStore(oldKey).put(id, session('kept'));
		await expect(new MongoEDocSessionStore(key, oldKey).get(id)).resolves.toMatchObject({ token: 'kept' });
		await expect(store.get(id)).resolves.toMatchObject({ token: 'kept' });
		await expect(new MongoEDocSessionStore(randomBytes(32), randomBytes(32)).get(id)).resolves.toBeNull();
	});

	it('signs in once when two API copies ask for the same session at the same moment', async () => {
		const id = `irp:19DBYPS6736R1ZZ:${suffix}`;
		const leases = new MongoJobLeaseRepository();
		const signIn = vi.fn(async () => {
			await new Promise((done) => setTimeout(done, 50));
			return session(`tok-${signIn.mock.calls.length}`);
		});
		const copy = (holder: string) =>
			new LeasedEDocSessions(new MongoEDocSessionStore(key), leases, holder, {
				leaseMs: 60_000,
				waitMs: 20_000,
				pollMs: 50,
				now: Date.now,
				sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
			});
		const results = await raceAtOnce(3, (index) =>
			copy(`copy-${index}`).session(id, signIn, { marginMs: 600_000 }),
		);
		expect(results.every((result) => result.ok)).toBe(true);
		expect(new Set(results.map((result) => (result.ok ? result.value.token : null)))).toEqual(new Set(['tok-1']));
		await expectOnce(async () => signIn.mock.calls.length, 'sign-in for the GSTIN');
	});
});
