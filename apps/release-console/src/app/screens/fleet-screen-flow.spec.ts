import { TestBed } from '@angular/core/testing';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { FleetScreen } from './fleet-screen';
import { ConsoleApi } from '../data/console-api';
import { PageAction } from '../kit/page-action';

const now = Date.parse('2026-12-05T11:00:00.000Z');
const api = {
	requests: vi.fn(async () => ({
		series: [
			[0, 200, 0, 600],
			[1, 210, 0, 720],
		],
	})),
	docker: vi.fn(async () => ({
		cpus: 4,
		containers: [
			{ name: 'saha-textile-api', state: 'running', status: 'Up (healthy)' },
			{ name: 'saha-textile-mongo', state: 'running', status: 'Up' },
		],
		stats: [
			{ name: 'saha-textile-api', cpuPercent: 80, memoryBytes: 100, memoryLimitBytes: 400 },
			{ name: 'saha-textile-mongo', cpuPercent: 20, memoryBytes: 300, memoryLimitBytes: 400 },
		],
	})),
	mac: vi.fn(async () => ({ cpu: { used: 30 }, memory: { used: 9, total: 10 }, disk: { used: 1, total: 2 } })),
	alerts: vi.fn(async () => ({
		firing: [],
		recent: [
			{
				id: 1,
				rule: 'container-down',
				level: 'amber',
				title: 'api stopped',
				firedAt: new Date(now - 600_000).toISOString(),
				resolvedAt: new Date(now - 300_000).toISOString(),
			},
		],
	})),
	jobs: vi.fn(async () => [
		{ label: 'Deploy', status: 'passed', startedAt: new Date(now - 900_000).toISOString(), finishedAt: null },
	]),
	history: vi.fn(async () => [
		{
			points: [
				[now - 60_000, 20],
				[now, 30],
			],
		},
	]),
};

/** Makes the next Viewport phone-sized (or not). */
function draw(phone: boolean) {
	vi.stubGlobal(
		'matchMedia',
		vi.fn(() => ({ matches: phone, addEventListener: () => undefined })),
	);
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			PageAction,
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: ConsoleApi, useValue: api },
		],
	});
	const fixture = TestBed.createComponent(FleetScreen);
	fixture.detectChanges();
	return fixture;
}
afterEach(() => vi.unstubAllGlobals());

describe('Fleet Command on this computer', () => {
	it('draws the five figures, the honeycomb with its switch, this Mac’s card, CPU and the events (D2.1)', async () => {
		const fixture = draw(false);
		const el = fixture.nativeElement as HTMLElement;
		await vi.waitFor(() => {
			fixture.detectChanges();
			expect(el.querySelectorAll('.xev').length).toBe(3);
		});
		expect([...el.querySelectorAll('.xrow.c5 .xk .l')].map((l) => l.textContent?.trim())).toEqual([
			'Requests / s',
			'p95 response',
			'Errors',
			'Containers',
			'Open alerts',
		]);
		expect(el.querySelectorAll('.xrow.c5 rc-k-beats').length).toBe(2);
		expect(el.querySelector('.xcard.hot .sub.ta')?.textContent).toContain('RAM 90%');
		expect([...el.querySelectorAll('.xhex text')].map((t) => t.textContent?.trim())).toEqual(['api', 'mongo']);
		const memory = el.querySelectorAll('.xseg span')[1] as HTMLElement;
		memory.click();
		fixture.detectChanges();
		expect(memory.classList).toContain('on');
		(el.querySelectorAll('.xseg span')[0] as HTMLElement).dispatchEvent(
			new KeyboardEvent('keydown', { key: 'Enter' }),
		);
		fixture.detectChanges();
		expect(el.querySelectorAll('.xseg span')[0]?.classList).toContain('on');
		expect(el.querySelector('.xev .xdot[style]')?.getAttribute('style')).toContain('var(--v)');
		expect(TestBed.inject(PageAction).note()).toBe('LIVE · every 5 s');
	});

	it('says when nothing has happened, and draws the orb, three figures and the card on the phone (P1)', async () => {
		api.alerts.mockResolvedValueOnce({ firing: [], recent: [] });
		api.jobs.mockResolvedValueOnce([]);
		api.mac.mockResolvedValueOnce({ cpu: { used: 5 }, memory: { used: 1, total: 10 }, disk: null });
		const desk = draw(false);
		await vi.waitFor(() => {
			desk.detectChanges();
			expect((desk.nativeElement as HTMLElement).textContent).toContain('Nothing has happened yet.');
		});
		expect((desk.nativeElement as HTMLElement).querySelector('.xcard.hot')).toBeNull();
		const phone = draw(true);
		const el = phone.nativeElement as HTMLElement;
		await vi.waitFor(() => {
			phone.detectChanges();
			expect(el.querySelector('svg text')?.textContent).toBe('2/2');
		});
		expect([...el.querySelectorAll('.xk .l')].map((l) => l.textContent?.trim())).toEqual([
			'req/s',
			'p95 ms',
			'errors',
		]);
		expect([...el.querySelectorAll('.xk .n')].map((n) => n.textContent?.trim())).toEqual(['12.0', '210', '0.00%']);
		expect(el.querySelector('.xcard .nm')?.textContent).toContain('this Mac');
	});
});
