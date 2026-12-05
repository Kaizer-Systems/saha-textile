import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CONSOLE_API, ConsoleApi } from './console-api';

describe('the console API’s server agent calls (brief D1)', () => {
	afterEach(() => vi.unstubAllGlobals());

	it('asks for an environment’s agents and a server’s or a container’s lines, and checks each answer', async () => {
		const fetch = vi.fn(async (url: string) =>
			url.includes('/api/agents?')
				? new Response(JSON.stringify({ agents: [], everyMs: 2000 }), { status: 200 })
				: new Response(JSON.stringify([{ source: 'server', name: 'cpu', points: [[1, 2]] }]), { status: 200 }),
		);
		vi.stubGlobal('fetch', fetch);
		TestBed.configureTestingModule({ providers: [provideRouter([]), provideTanStackQuery(new QueryClient())] });
		const api = TestBed.inject(ConsoleApi);
		expect(await api.agents('staging')).toEqual({ agents: [], everyMs: 2000 });
		expect((await api.agentHistory('staging', 'app-1', null, ['cpu', 'mem_used'], 60))[0]?.name).toBe('cpu');
		await api.agentHistory('staging', 'app-1', 'saha-textile-api-1', ['cpu'], 5);
		await api.agentContainersHistory('staging', 'app-1', ['cpu', 'mem'], 60, 60);
		expect(fetch.mock.calls.map(([url]) => String(url).replace(CONSOLE_API, ''))).toEqual([
			'/api/agents?environment=staging',
			'/api/agents/history?environment=staging&server=app-1&names=cpu%2Cmem_used&minutes=60',
			'/api/agents/history?environment=staging&server=app-1&names=cpu&minutes=5&container=saha-textile-api-1',
			'/api/agents/history/containers?environment=staging&server=app-1&names=cpu%2Cmem&minutes=60&points=60',
		]);
	});
});
