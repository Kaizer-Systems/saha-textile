import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { describe, expect, it } from 'vitest';

import { ONCE_ITEM, QUIET_ERRORS } from '@core/interceptors/request-flags';

import { TransfersGateway } from './transfers.gateway';

import type { TransferRequestWrite } from '@saha-textile/contracts';

/** Pieces asked of several stores at once are one request a store, each a save of its own. */

const asked = (fromLocationId: string) =>
	({ fromLocationId, toLocationId: 'loc_shop', lines: [], note: '' }) as unknown as TransferRequestWrite;

describe('transfer requests sent side by side', () => {
	it('gives each store’s request a name of its own, and says of each how it went', async () => {
		TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
		const http = TestBed.inject(HttpTestingController);
		const answers = TestBed.inject(TransfersGateway).requestEach([asked('loc_barasat'), asked('loc_howrah')]);
		const [barasat, howrah] = http.match((request) => request.url.endsWith('/admin/transfers'));
		expect([barasat, howrah].map((sent) => sent?.request.context.get(ONCE_ITEM))).toEqual([
			'loc_barasat',
			'loc_howrah',
		]);
		expect(barasat?.request.context.get(QUIET_ERRORS)).toBe(true);
		barasat?.flush({ id: 'trf_1' });
		howrah?.flush(
			{ error: { code: 'conflict', message: 'transfer_not_enough_stock' } },
			{ status: 409, statusText: 'Conflict' },
		);
		expect(await answers).toMatchObject([
			{ write: { fromLocationId: 'loc_barasat' }, sent: { id: 'trf_1' }, problem: null, error: null },
			{ write: { fromLocationId: 'loc_howrah' }, sent: null, problem: 'transfer_not_enough_stock' },
		]);
		http.verify();
	});
});
