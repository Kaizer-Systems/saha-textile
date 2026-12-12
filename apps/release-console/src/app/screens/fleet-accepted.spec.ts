import { TestBed } from '@angular/core/testing';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { describe, expect, it, vi } from 'vitest';

import { acceptedEvent, acceptedHover, injectAccepted } from './fleet-accepted';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';

import type { AcceptedWarning } from './layout-model';

const ONE_COPY = 'One copy of the API instead of two.';
/** A layout whose one-copy warning, naming no server, is drawn on both servers that run the API. */
const view = {
	plan: {
		layout: { servers: { 'app-1': { parts: ['api', 'worker'] }, 'app-2': { parts: ['api'] } } },
		plan: {
			findings: [
				{
					check: 'copies-one',
					level: 'warn',
					wording: ONE_COPY,
					why: '',
					accepted: {
						check: 'copies-one',
						by: 'owner',
						date: '2026-12-07',
						reason: 'Small shop.',
						warning: ONE_COPY,
					},
				},
			],
		},
	},
};

describe('a layout’s accepted warnings in Fleet (round-7 brief part B)', () => {
	it('reads them once per server, and lists each warning once whatever servers carry it', async () => {
		const api = { layout: vi.fn(async () => ({ state: 'ok', readAt: 'x', data: view })) };
		TestBed.configureTestingModule({
			providers: [
				provideTanStackQuery(new QueryClient()),
				{ provide: ConsoleApi, useValue: api },
				{ provide: ConsoleContext, useValue: { projectId: () => 'p1', repoId: () => 'r1' } },
			],
		});
		const accepted = TestBed.runInInjectionContext(() => injectAccepted(() => 'production'));
		await vi.waitFor(() => {
			TestBed.tick();
			expect([...accepted.byServer().keys()]).toEqual(['app-1', 'app-2']);
		});
		expect(accepted.of('app-2').map((a) => a.check)).toEqual(['copies-one']);
		expect(accepted.of('db-1')).toEqual([]);
		expect(accepted.all()).toHaveLength(1);
		expect(acceptedHover(accepted.of('app-1'))).toBe('one copy of the API instead of two · accepted 7 Dec');
		expect(acceptedEvent(accepted.all()[0] as AcceptedWarning)).toEqual({
			at: '2026-12-07T00:00:00.000Z',
			tone: 'a',
			text: 'accepted in writing: one copy of the API instead of two',
			day: '7 Dec',
		});
	});
});
