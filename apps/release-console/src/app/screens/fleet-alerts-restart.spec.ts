import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { BehaviorSubject } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { FleetAlerts } from './fleet-alerts';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { ConsoleState } from '../data/console-state';
import { Viewport } from '../kit/viewport';

import type { Alert } from '@saha-textile/release-console-contracts';

const at = new Date().toISOString();
const alert = (over: Partial<Alert>): Alert => ({
	id: 1,
	rule: 'container-memory',
	subject: 'production/app-1/saha-textile-worker-1',
	level: 'amber',
	title: 'Memory near limit',
	detail: '91% of its limit.',
	firedAt: at,
	resolvedAt: null,
	acknowledgedAt: null,
	snoozedUntil: null,
	...over,
});

/** P8 on production, whose alerts come from its servers' agents. */
function draw(id: string) {
	const api = {
		alerts: vi.fn(async () => ({
			checkedAt: at,
			rules: [],
			firing: [
				alert({ id: 1 }),
				alert({ id: 2, rule: 'server-disk', subject: 'production/app-1', title: 'Disk 90% full' }),
			],
			recent: [],
		})),
	};
	const map = convertToParamMap({ alert: id });
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{
				provide: ConsoleApi,
				useValue: new Proxy(api, { get: (t, k: string) => t[k as 'alerts'] ?? vi.fn(async () => ({})) }),
			},
			{ provide: Router, useValue: { navigate: vi.fn(async () => true) } },
			{
				provide: ActivatedRoute,
				useValue: { queryParamMap: new BehaviorSubject(map), snapshot: { queryParamMap: map } },
			},
			{
				provide: ConsoleContext,
				useValue: {
					environments: () => [{ name: 'production', label: 'Production', cloudId: 'do-1' }],
					projectId: () => 'p1',
					repoId: () => 'r1',
				},
			},
		],
	});
	TestBed.inject(Viewport).phone.set(true);
	TestBed.inject(ConsoleState).setEnvironment('production');
	const f = TestBed.createComponent(FleetAlerts);
	f.detectChanges();
	return f;
}
const buttons = (f: ReturnType<typeof draw>) =>
	[...(f.nativeElement as HTMLElement).querySelectorAll('.xpb .xbtn')].map((b) => b as HTMLElement);

// It draws a whole screen: a busy machine needs more than Vitest's 5 s (as the other flow specs allow).
describe('P8 on a server: Restart the container its alert names (owner, 7 Dec 2026)', { timeout: 20_000 }, () => {
	it('restarts it on its server through the Deploy workflow; an alert of the server itself has none', async () => {
		const f = draw('1');
		await vi.waitFor(() => {
			f.detectChanges();
			expect(buttons(f).map((b) => b.textContent?.trim())).toContain('↻ Restart worker-1 · PIN');
		});
		(buttons(f).find((b) => b.textContent?.includes('Restart')) as HTMLElement).click();
		f.detectChanges();
		const restart = f.debugElement.query(By.css('rc-fleet-restart'));
		expect(restart.componentInstance.host()).toEqual({ environment: 'production', server: 'app-1' });
		expect(restart.componentInstance.server()).toBe('app-1');
		expect(restart.componentInstance.name()).toBe('saha-textile-worker-1');
		const disk = draw('2');
		await vi.waitFor(() => {
			disk.detectChanges();
			expect(buttons(disk).length).toBeGreaterThan(0);
		});
		expect(
			buttons(disk)
				.map((b) => b.textContent?.trim())
				.some((w) => w?.includes('Restart')),
		).toBe(false);
	});
});
