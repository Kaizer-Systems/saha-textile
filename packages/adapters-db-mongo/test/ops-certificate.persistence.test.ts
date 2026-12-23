import { randomBytes, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { SharedCertificateModel } from '../src/models/shared-certificate.model';
import { MongoOpsCertificateStore } from '../src/repositories/ops-certificate.repository';
import { open, seal, sealingKeys } from '../src/sealing';
import { hasMongoEnv } from './mongo-test-env';

describe('sealing at rest (no database)', () => {
	it('opens what it sealed with the same key only, with a fresh IV each time', () => {
		const key = randomBytes(32);
		const one = seal(key, 'private key');
		expect(open(key, one)).toBe('private key');
		expect(seal(key, 'private key').iv).not.toBe(one.iv);
		expect(open(randomBytes(32), one)).toBeNull();
		expect(open(key, { ...one, tag: Buffer.alloc(16).toString('base64') })).toBeNull();
	});

	it('needs 32-byte keys, naming the setting', () => {
		expect(() => sealingKeys('OPS_SEAL_KEY', randomBytes(16))).toThrow('OPS_SEAL_KEY must be 32 bytes');
		expect(() => sealingKeys('OPS_SEAL_KEY', randomBytes(32), randomBytes(8))).toThrow(
			'OPS_SEAL_KEY_PREVIOUS must be 32 bytes',
		);
		expect(sealingKeys('OPS_SEAL_KEY', randomBytes(32)).previous).toBeNull();
	});
});

/**
 * The environment's public certificate (F-CERT-ONCE), its key sealed with OPS_SEAL_KEY, on the real replica set:
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/ops-certificate.persistence.test.ts
 */
describe.skipIf(!hasMongoEnv())('the shared public certificate (integration, rs0)', () => {
	const name = `public-${randomUUID().slice(0, 8)}`;
	const key = randomBytes(32);
	const pair = { pem: Buffer.from('-----BEGIN CERTIFICATE-----\nAAA\n').toString('base64'), key: 'a2V5LXRleHQ=' };

	beforeAll(async () => {
		await connectMongo();
	});

	afterAll(async () => {
		await SharedCertificateModel.deleteMany({ _id: { $regex: name } });
		await disconnectMongo();
	});

	it('keeps the certificate as handed over and its key sealed, and reads both back', async () => {
		const store = new MongoOpsCertificateStore(key);
		await expect(store.get(name)).resolves.toBeNull();
		const stored = await store.put(name, pair);
		expect(stored).toMatchObject(pair);
		await expect(store.get(name)).resolves.toEqual(stored);
		const raw = await SharedCertificateModel.findById(name).lean().exec();
		expect(raw?.pem).toBe(pair.pem);
		expect(JSON.stringify(raw)).not.toContain(pair.key);
		await expect(new MongoOpsCertificateStore(randomBytes(32)).get(name)).resolves.toBeNull();
	});

	it('opens a key sealed with the previous key during a planned change, and seals it again under the new one', async () => {
		const oldKey = randomBytes(32);
		const moved = `${name}-moved`;
		const first = await new MongoOpsCertificateStore(oldKey).put(moved, pair);
		await expect(new MongoOpsCertificateStore(key, oldKey).get(moved)).resolves.toEqual(first);
		await expect(new MongoOpsCertificateStore(key).get(moved)).resolves.toEqual(first);
		await expect(new MongoOpsCertificateStore(randomBytes(32), randomBytes(32)).get(moved)).resolves.toBeNull();
	});
});
