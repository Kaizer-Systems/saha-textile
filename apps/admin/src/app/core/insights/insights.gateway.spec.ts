import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { runtimeConfig } from '@core/config/runtime-config';

import { INSIGHT_KEYS, insightParams, InsightsGateway } from './insights.gateway';

/** Business Insights reads and saves everything under `/admin/insights/`. */

const api = (path: string) => `${runtimeConfig.apiUrl}/admin/insights/${path}`;

describe('insightParams', () => {
	it('leaves out empty values and sends lists comma-separated', () => {
		const params = insightParams({
			preset: 'last_30_days',
			from: null,
			to: undefined,
			season: '',
			top: 10,
			withCompare: true,
			exclude: ['kind:k1', 'state:WB'],
			product: [],
		});
		expect(params.keys()).toEqual(['preset', 'top', 'withCompare', 'exclude']);
		expect(params.toString()).toBe('preset=last_30_days&top=10&withCompare=true&exclude=kind:k1,state:WB');
	});

	it('keeps a zero and a false', () => {
		expect(insightParams({ top: 0, withCompare: false }).toString()).toBe('top=0&withCompare=false');
	});
});

describe('INSIGHT_KEYS', () => {
	it('keys every read by its path and what it asks', () => {
		expect(INSIGHT_KEYS.all).toEqual(['insights']);
		expect(INSIGHT_KEYS.access).toEqual(['insights', 'access']);
		expect(INSIGHT_KEYS.read('overview')).toEqual(['insights', 'read', 'overview', {}]);
		expect(INSIGHT_KEYS.read('breakdown', { dim: 'kind' })).toEqual([
			'insights',
			'read',
			'breakdown',
			{ dim: 'kind' },
		]);
		expect(INSIGHT_KEYS.notes({ preset: 'this_month' })).toEqual(['insights', 'notes', { preset: 'this_month' }]);
		expect(INSIGHT_KEYS.charts).toEqual(['insights', 'charts']);
		expect(INSIGHT_KEYS.boards).toEqual(['insights', 'boards']);
	});
});

describe('InsightsGateway', () => {
	let gateway: InsightsGateway;
	let http: HttpTestingController;

	beforeEach(() => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
		gateway = TestBed.inject(InsightsGateway);
		http = TestBed.inject(HttpTestingController);
	});

	afterEach(() => http.verify());

	const expectCall = (method: string, url: string) =>
		http.expectOne((req) => req.method === method && req.urlWithParams === url);

	it('reads a figure with the filter bar as the query', () => {
		let seen: unknown;
		gateway
			.read('breakdown', { dim: 'kind', top: 12, exclude: ['state:WB'], from: null })
			.subscribe((answer) => (seen = answer));
		expectCall('GET', `${api('breakdown')}?dim=kind&top=12&exclude=state:WB`).flush({ rows: [] });
		expect(seen).toEqual({ rows: [] });
	});

	it('reads a figure with nothing asked', () => {
		gateway.read('stock/restock').subscribe();
		expectCall('GET', api('stock/restock')).flush({ rows: [], refreshedAt: null });
	});

	it('reads what this person may see', () => {
		gateway.access().subscribe();
		expectCall('GET', api('access')).flush({});
	});

	it('saves the settings with a PUT', () => {
		gateway.saveSettings({ revision: 3 } as never).subscribe();
		const req = expectCall('PUT', api('settings'));
		expect(req.request.body).toEqual({ revision: 3 });
		req.flush({});
	});

	it('asks for a rebuild with an empty POST', () => {
		gateway.rebuild().subscribe();
		const req = expectCall('POST', api('rebuild'));
		expect(req.request.body).toEqual({});
		req.flush({ orders: 1, rows: 2, refreshedAt: '2026-11-30T00:00:00.000Z' });
	});

	it('reads, adds and takes off timeline notes', () => {
		gateway.notes({ preset: 'this_month', season: null }).subscribe();
		expectCall('GET', `${api('notes')}?preset=this_month`).flush({ items: [] });

		gateway.addNote({ day: '2026-11-29', text: 'Puja rush' }).subscribe();
		const add = expectCall('POST', api('notes'));
		expect(add.request.body).toEqual({ day: '2026-11-29', text: 'Puja rush' });
		add.flush({});

		gateway.deleteNote('n 1/2').subscribe();
		expectCall('DELETE', api('notes/n%201%2F2')).flush(null);
	});

	it('lists, creates, updates and deletes saved charts', () => {
		gateway.charts().subscribe();
		expectCall('GET', api('charts')).flush({ items: [] });

		gateway.saveChart(null, { name: 'New' } as never).subscribe();
		expectCall('POST', api('charts')).flush({});

		gateway.saveChart('c/1', { name: 'Old' } as never).subscribe();
		const put = expectCall('PUT', api('charts/c%2F1'));
		expect(put.request.body).toEqual({ name: 'Old' });
		put.flush({});

		gateway.deleteChart('c/1').subscribe();
		expectCall('DELETE', api('charts/c%2F1')).flush(null);
	});

	it('lists, creates, updates and deletes boards', () => {
		gateway.boards().subscribe();
		expectCall('GET', api('boards')).flush({ items: [] });

		gateway.saveBoard(null, { name: 'Mine' } as never).subscribe();
		expectCall('POST', api('boards')).flush({});

		gateway.saveBoard('b 1', { name: 'Shared' } as never).subscribe();
		expectCall('PUT', api('boards/b%201')).flush({});

		gateway.deleteBoard('b 1').subscribe();
		expectCall('DELETE', api('boards/b%201')).flush(null);
	});
});
