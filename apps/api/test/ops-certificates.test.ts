import { randomBytes } from 'node:crypto';

import { NotFoundException } from '@nestjs/common';
import { MongoOpsCertificateStore } from '@saha-textile/adapters-db-mongo';
import type { AuditLog } from '@saha-textile/contracts';
import type { OpsCertificatePair, OpsCertificateStore, StoredOpsCertificate } from '@saha-textile/core-domain';
import { describe, expect, it } from 'vitest';

import { loadConfig } from '../src/config/app-config';
import { OpsCertificatesController, opsCertificateStoreFor } from '../src/ops/ops-certificates.controller';
import { OpsLocksService } from '../src/ops/ops-locks.service';
import { MemoryLeases } from './cluster-memory-ports';

const b64 = (text: string) => Buffer.from(text, 'utf8').toString('base64');
const PAIR = {
	pem: b64('-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n'),
	key: b64('-----BEGIN EC PRIVATE KEY-----\nMHcC\n-----END EC PRIVATE KEY-----\n'),
};

/** One certificate kept in memory, as the sealed Mongo store keeps it. */
function memoryStore(): OpsCertificateStore {
	const rows = new Map<string, StoredOpsCertificate>();
	return {
		get: async (name) => rows.get(name) ?? null,
		put: async (name, pair: OpsCertificatePair) => {
			const stored = { ...pair, storedAt: '2026-12-19T05:00:00.000Z' };
			rows.set(name, stored);
			return stored;
		},
	};
}

describe("the environment's public certificate (F-CERT-ONCE)", () => {
	it('answers 404 until an edge hands one over, then gives every edge that copy; the audit row names it without its key', async () => {
		const audit: AuditLog[] = [];
		const controller = new OpsCertificatesController(
			{ append: async (row: AuditLog) => (audit.push(row), row) },
			memoryStore(),
		);
		await expect(controller.read()).rejects.toThrow(NotFoundException);
		await expect(controller.hand(PAIR)).resolves.toBeUndefined();
		await expect(controller.read()).resolves.toEqual({ ...PAIR, storedAt: '2026-12-19T05:00:00.000Z' });
		expect(audit).toHaveLength(1);
		expect(audit[0]).toMatchObject({ action: 'ops.certificate.store', audience: 'system', entityId: 'public' });
		expect(audit[0]?.metadata['sha256']).toMatch(/^[0-9a-f]{64}$/);
		expect(JSON.stringify(audit)).not.toContain(PAIR.key);
	});

	it('answers 404 to both on a server without OPS_SEAL_KEY, where each edge renews its own', async () => {
		const controller = new OpsCertificatesController({ append: async (row: AuditLog) => row });
		await expect(controller.read()).rejects.toThrow(NotFoundException);
		await expect(controller.hand(PAIR)).rejects.toThrow(NotFoundException);
	});

	it('seals with OPS_SEAL_KEY, and its previous key during a planned change; none without the key', () => {
		const key = randomBytes(32).toString('base64');
		expect(opsCertificateStoreFor({ ops: {} })).toBeNull();
		expect(opsCertificateStoreFor({ ops: { sealKey: key } })).toBeInstanceOf(MongoOpsCertificateStore);
		expect(opsCertificateStoreFor({ ops: { sealKey: key, sealKeyPrevious: key } })).toBeInstanceOf(
			MongoOpsCertificateStore,
		);
	});

	it('reads OPS_SEAL_KEY as 32 bytes of base64, and its previous key only beside it', () => {
		const base = { JWT_ACCESS_SECRET: 'a'.repeat(32), JWT_REFRESH_SECRET: 'b'.repeat(32) };
		const key = randomBytes(32).toString('base64');
		expect(loadConfig({ ...base, OPS_SEAL_KEY: key, OPS_SEAL_KEY_PREVIOUS: key } as never).ops).toMatchObject({
			sealKey: key,
			sealKeyPrevious: key,
		});
		expect(() => loadConfig({ ...base, OPS_SEAL_KEY: 'short' } as never)).toThrow('OPS_SEAL_KEY must be 32 bytes');
		expect(() => loadConfig({ ...base, OPS_SEAL_KEY: key, OPS_SEAL_KEY_PREVIOUS: 'short' } as never)).toThrow(
			'OPS_SEAL_KEY_PREVIOUS must be 32 bytes',
		);
		expect(() => loadConfig({ ...base, OPS_SEAL_KEY_PREVIOUS: key } as never)).toThrow(
			'goes only with OPS_SEAL_KEY',
		);
	});

	it('locks the renewal itself: one edge renews under the certificate lock', async () => {
		const locks = new OpsLocksService(new MemoryLeases(), { append: async (row: AuditLog) => row });
		await expect(locks.take('certificate', 'edge-a:certificate:1', 'certificate', 600)).resolves.toMatchObject({
			ok: true,
		});
		await expect(locks.take('certificate', 'edge-b:certificate:2', 'certificate', 600)).resolves.toMatchObject({
			ok: false,
			conflict: { holder: 'edge-a:certificate:1', kind: 'certificate' },
		});
	});
});
