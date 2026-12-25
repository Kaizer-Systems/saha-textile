import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { describe, expect, it, vi } from 'vitest';

import { CONSOLE_PAGES, Shell } from './shell';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';

describe('Devices and alerts in the shell (D2.8)', () => {
	it('is a console page under Settings: listed with the console’s pages, and it lights the rail’s Settings', () => {
		expect(CONSOLE_PAGES.map(([k]) => k)).toEqual([
			'projects',
			'add',
			'attention',
			'audit',
			'devices',
			'settings',
			'profile',
		]);
		const page = signal('devices');
		const ctx = {
			level: signal('console'),
			page,
			tab: signal(null),
			repo: signal(null),
			project: signal(null),
			projectId: signal(null),
			repoId: signal(null),
			environments: signal([]),
			repoMenu: signal(null),
			projects: { data: signal({ projects: [] }) },
		};
		const api = new Proxy({} as Record<string, ReturnType<typeof vi.fn>>, {
			get: (target, key: string) => (target[key] ??= vi.fn(async () => (key === 'attentionCounts' ? [] : {}))),
		});
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			providers: [
				provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
				{ provide: ConsoleApi, useValue: api },
				{ provide: ConsoleContext, useValue: ctx },
				{ provide: Router, useValue: { navigate: vi.fn(async () => true), url: '/' } },
			],
		});
		TestBed.overrideComponent(Shell, { set: { imports: [], template: '', templateUrl: undefined } });
		const fixture = TestBed.createComponent(Shell);
		fixture.detectChanges();
		const c = fixture.componentInstance as unknown as { railOn: () => string };
		expect(c.railOn()).toBe('settings');
		page.set('settings');
		expect(c.railOn()).toBe('');
	});
});
