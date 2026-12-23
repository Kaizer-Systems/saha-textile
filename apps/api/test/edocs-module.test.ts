import { MongoEDocKeyStore, UnavailableEDocKeyStore } from '@saha-textile/adapters-db-mongo';
import { describe, expect, it } from 'vitest';

import { LeasedEDocSessions } from '@saha-textile/core-domain';

import { edocKeyStoreFor, edocSessionsFor } from '../src/edocs/edocs.module';
import { MemoryLeases } from './cluster-memory-ports';

describe('where e-document keys are kept (addendum 2, AE6)', () => {
	const key = Buffer.alloc(32, 7).toString('base64');
	it('seals keys under the server key, keeping the previous one while it rotates', () => {
		expect(edocKeyStoreFor({ edocs: { keysKey: key, keysKeyPrevious: null } } as never)).toBeInstanceOf(
			MongoEDocKeyStore,
		);
		expect(edocKeyStoreFor({ edocs: { keysKey: key, keysKeyPrevious: key } } as never)).toBeInstanceOf(
			MongoEDocKeyStore,
		);
	});
	it('offers only the by-hand path without a server key', () => {
		const store = edocKeyStoreFor({ edocs: { keysKey: null, keysKeyPrevious: null } } as never);
		expect(store).toBeInstanceOf(UnavailableEDocKeyStore);
		expect(store.available).toBe(false);
	});
});

describe('the sign-ins every API copy shares (A-08)', () => {
	const key = Buffer.alloc(32, 7).toString('base64');
	it('keeps them sealed under the server key, the previous one too while it rotates', () => {
		const leases = new MemoryLeases();
		expect(
			edocSessionsFor({ edocs: { keysKey: key, keysKeyPrevious: null } } as never, leases, 'copy-a'),
		).toBeInstanceOf(LeasedEDocSessions);
		expect(
			edocSessionsFor({ edocs: { keysKey: key, keysKeyPrevious: key } } as never, leases, 'copy-a'),
		).toBeInstanceOf(LeasedEDocSessions);
	});
	it('shares nothing without a server key, when no automatic path can be set up', () => {
		expect(
			edocSessionsFor({ edocs: { keysKey: null, keysKeyPrevious: null } } as never, new MemoryLeases(), 'x'),
		).toBeNull();
	});
});
