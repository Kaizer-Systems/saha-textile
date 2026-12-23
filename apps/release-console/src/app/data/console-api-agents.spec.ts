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

	it('asks for an environment’s or one server’s requests read from the edge by its agents (msg 53, decision 7)', async () => {
		const view = {
			source: 'edge',
			note: null,
			minutes: 15,
			readAt: null,
			services: [],
			routes: [],
			series: [[1, 200, 0, 60]],
		};
		const fetch = vi.fn(async () => new Response(JSON.stringify(view), { status: 200 }));
		vi.stubGlobal('fetch', fetch);
		TestBed.configureTestingModule({ providers: [provideRouter([]), provideTanStackQuery(new QueryClient())] });
		const api = TestBed.inject(ConsoleApi);
		expect(await api.agentRequests('production', 15)).toEqual(view);
		await api.agentRequests('production', 5, 'web-1');
		expect(
			fetch.mock.calls.map((call) => String((call as unknown as [string])[0]).replace(CONSOLE_API, '')),
		).toEqual([
			'/api/agents/requests?environment=production&minutes=15',
			'/api/agents/requests?environment=production&minutes=5&server=web-1',
		]);
	});

	it('lists every environment’s agents, links and revokes one with the PIN, and reads where the console runs', async () => {
		const answers: Record<string, unknown> = {
			'GET /api/agents': { agents: [], everyMs: 30_000 },
			'POST /api/agents': {
				environment: 'production',
				server: 'saha-textile-production',
				publicKey: 'pk',
				privateKey: null,
				savedIn: '/servers/saha-textile-production/AGENT_KEY',
			},
			'POST /api/agents/revoke': { revoked: true },
			'GET /api/console/mode': {
				mode: 'mac',
				helper: true,
				infisical: false,
				access: false,
				fleetFromServer: false,
			},
		};
		const fetch = vi.fn(async (url: string, init: RequestInit) => {
			const key = `${init.method} ${String(url).replace(CONSOLE_API, '')}`;
			return new Response(JSON.stringify(answers[key]), { status: 200 });
		});
		vi.stubGlobal('fetch', fetch);
		TestBed.configureTestingModule({ providers: [provideRouter([]), provideTanStackQuery(new QueryClient())] });
		const api = TestBed.inject(ConsoleApi);
		expect(await api.agents()).toEqual({ agents: [], everyMs: 30_000 });
		const link = { environment: 'production', server: 'saha-textile-production', pin: '135790' };
		expect((await api.linkAgent({ ...link, keyTo: 'infisical', projectId: 'p', repositoryId: 'r' })).savedIn).toBe(
			'/servers/saha-textile-production/AGENT_KEY',
		);
		expect(await api.revokeAgent('production', 'saha-textile-production', '135790')).toEqual({ revoked: true });
		expect((await api.consoleMode()).helper).toBe(true);
		expect(JSON.parse(String(fetch.mock.calls[1]?.[1].body))).toEqual({
			...link,
			keyTo: 'infisical',
			projectId: 'p',
			repositoryId: 'r',
		});
		expect(JSON.parse(String(fetch.mock.calls[2]?.[1].body))).toEqual(link);
	});
});
