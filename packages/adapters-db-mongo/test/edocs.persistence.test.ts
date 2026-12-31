import { randomBytes, randomUUID } from 'node:crypto';

import { EDocSettings, EDocument } from '@saha-textile/contracts';
import { StaleVersionError } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { EDocCallModel, EDocKeysModel, EDocSettingsModel, EDocumentModel } from '../src/models/edocs.model';
import { MongoEDocKeyStore, MongoEDocRepository } from '../src/repositories/edocs.repository';

import { hasMongoEnv } from './mongo-test-env';

/**
 * E-invoice / e-way bill persistence (accounts brief addendum 2) against a real replica set:
 *   node scripts/secrets/test-login.mjs run saha_textile_edocs_test -- pnpm --filter @saha-textile/adapters-db-mongo test
 */

describe.skipIf(!hasMongoEnv())('e-document persistence (integration, rs0)', () => {
	const repo = new MongoEDocRepository();
	const GSTIN = '19DBYPS6736R1ZZ';
	const wipe = async () => {
		await Promise.all([
			EDocSettingsModel.deleteMany({}),
			EDocumentModel.deleteMany({}),
			EDocCallModel.deleteMany({}),
			EDocKeysModel.deleteMany({}),
		]);
	};
	beforeAll(async () => {
		await connectMongo();
		await EDocumentModel.syncIndexes();
		await wipe();
	});
	afterAll(async () => {
		await wipe();
		await disconnectMongo();
	});

	it('saves settings once, then only over the copy read', async () => {
		const first = EDocSettings.parse({ gstin: GSTIN, updatedAt: new Date().toISOString() });
		await repo.saveSettings(first, null);
		expect((await repo.getSettings(GSTIN))?.eWayBillPath).toBe('manual');
		await expect(repo.saveSettings({ ...first, eWayBillThresholdINR: 1 }, null)).rejects.toBeInstanceOf(
			StaleVersionError,
		);
		await repo.saveSettings(
			{ ...first, eInvoiceEnabledFrom: '2027-04-01', updatedAt: new Date().toISOString() },
			first.updatedAt,
		);
		expect((await repo.getSettings(GSTIN))?.eInvoiceEnabledFrom).toBe('2027-04-01');
	});

	it('keeps one active record of a kind per document and lists by date', async () => {
		const base = EDocument.parse({
			id: randomUUID(),
			kind: 'eWayBill',
			gstin: GSTIN,
			documentType: 'taxInvoice',
			documentId: 'inv_1',
			documentNumber: 'TI/26-27/000119',
			documentDate: '2026-11-22',
			path: 'manual',
			status: 'active',
			ewbNumber: '34101234551270',
			createdAt: new Date().toISOString(),
			createdBy: 'usr_1',
		});
		await repo.insert(base);
		await expect(repo.insert({ ...base, id: randomUUID() })).rejects.toMatchObject({ code: 11000 });
		expect(await repo.change(base.id, { status: 'cancelled' })).toEqual({ ...base, status: 'cancelled' });
		await repo.insert({ ...base, id: randomUUID(), ewbNumber: '34101234551271' });
		expect((await repo.findActive('eWayBill', 'inv_1'))?.ewbNumber).toBe('34101234551271');
		expect(await repo.findActive('eWayBill', 'inv_none')).toBeNull();
		// From a day onwards, with no end.
		expect(
			(await repo.list({ kind: 'eWayBill', gstin: GSTIN, from: '2026-11-22', page: 1, pageSize: 10 })).total,
		).toBe(2);
		const list = await repo.list({ kind: 'eWayBill', gstin: GSTIN, q: '5512', page: 1, pageSize: 10 });
		expect(list.total).toBe(2);
	});

	it('writes only what an action names on an active record, as it stands then, and never on a cancelled one', async () => {
		const bill = EDocument.parse({
			id: randomUUID(),
			kind: 'eWayBill',
			gstin: GSTIN,
			documentType: 'taxInvoice',
			documentId: 'inv_changed',
			documentNumber: 'TI/26-27/000120',
			documentDate: '2026-11-22',
			path: 'manual',
			status: 'active',
			ewbNumber: '34101234551280',
			validUntil: '2026-11-25T18:29:59.000Z',
			createdAt: '2026-11-22T10:00:00.000Z',
			createdBy: 'usr_1',
		});
		await repo.insert(bill);
		// One with no Part B yet starts one; what isn't named, or is named with nothing, stays.
		const first = await repo.change(bill.id, {
			partB: { mode: 'rail', vehicleNo: null, transportDocNo: '$partB' },
			validUntil: undefined,
		});
		expect(first).toMatchObject({
			validUntil: '2026-11-25T18:29:59.000Z',
			partB: { mode: 'rail', transportDocNo: '$partB', vehicleType: 'regular', distanceKm: 0 },
		});
		await repo.change(bill.id, { partB: { distanceKm: 205 }, validUntil: '2026-11-27T18:29:59.000Z' });
		const both = await repo.change(bill.id, { partB: { mode: 'road', vehicleNo: 'WB02AK4410' } });
		expect(both).toMatchObject({
			validUntil: '2026-11-27T18:29:59.000Z',
			partB: { mode: 'road', vehicleNo: 'WB02AK4410', distanceKm: 205 },
		});
		expect(await repo.findById(bill.id)).toEqual(both);
		const at = '2026-11-23T10:00:00.000Z';
		const cancellation = { reason: 'other', remark: '$typed', at, by: 'usr_1' };
		expect((await repo.change(bill.id, { status: 'cancelled', cancellation }))?.cancellation).toEqual(cancellation);
		expect(await repo.change(bill.id, { partB: { vehicleNo: 'WB11B2222' }, status: 'active' })).toBeNull();
		expect(await repo.findById(bill.id)).toMatchObject({
			status: 'cancelled',
			partB: { vehicleNo: 'WB02AK4410' },
		});
		expect(await repo.change('edoc_none', { status: 'cancelled' })).toBeNull();
	});

	it('seals keys with the server key and reads them back; a wrong key reads as none', async () => {
		const key = randomBytes(32);
		const store = new MongoEDocKeyStore(key);
		await store.put(GSTIN, 'irpDirect', {
			password: 'pw',
			clientId: 'cid',
			clientSecret: 'sec',
			publicKeyPem: null,
		});
		expect(await store.get(GSTIN, 'irpDirect')).toEqual({
			password: 'pw',
			clientId: 'cid',
			clientSecret: 'sec',
			publicKeyPem: null,
		});
		const raw = await EDocKeysModel.findById(`${GSTIN}:irpDirect`).lean().exec();
		expect(JSON.stringify(raw)).not.toContain('sec');
		expect(await new MongoEDocKeyStore(randomBytes(32)).get(GSTIN, 'irpDirect')).toBeNull();
	});

	it('reads keys sealed with the previous key during a planned change, and seals them again under the new one', async () => {
		const oldKey = randomBytes(32);
		const newKey = randomBytes(32);
		await new MongoEDocKeyStore(oldKey).put(GSTIN, 'ewbProvider', {
			password: 'p2',
			clientId: 'c2',
			clientSecret: 's2',
			publicKeyPem: null,
		});
		const rotated = new MongoEDocKeyStore(newKey, oldKey);
		expect(await rotated.get(GSTIN, 'ewbProvider')).toMatchObject({ clientSecret: 's2' });
		expect(await new MongoEDocKeyStore(newKey).get(GSTIN, 'ewbProvider')).toMatchObject({ clientSecret: 's2' });
	});
});
