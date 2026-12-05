import { TestBed } from '@angular/core/testing';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { describe, expect, it, vi } from 'vitest';

import { WITH_AGENT, dockerOfServer, injectServerSource, serverCard } from './fleet-source';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { ConsoleState } from '../data/console-state';

import type { ServerState } from '@saha-textile/release-console-contracts';

const state = {
	environment: 'staging',
	machine: { state: 'ok', message: '', cpuPercent: 31.4, memoryPercent: 87.2, diskPercent: 45 },
	shop: { state: 'ok', message: '', queues: [] },
	containers: {
		state: 'ok',
		message: '',
		items: [
			{
				service: 'worker',
				name: 'saha-textile-worker-1',
				state: 'running',
				health: 'unhealthy',
				restarts: 1,
				cpuPercent: 64,
				memBytes: 1400,
				memLimitBytes: 1536,
			},
			{
				service: 'edge',
				name: 'saha-textile-edge-1',
				state: 'running',
				health: null,
				restarts: 0,
				cpuPercent: null,
				memBytes: null,
				memLimitBytes: null,
			},
		],
	},
	readAt: '2026-12-05T10:00:00.000Z',
} as unknown as ServerState;

describe('Fleet on a server, through its observer', () => {
	it('reads the server’s containers as this Mac’s Docker reading', () => {
		const d = dockerOfServer(state);
		expect(d?.containers.map((c) => [c.name, c.status, c.health, c.restarts])).toEqual([
			['saha-textile-worker-1', 'running (unhealthy)', 'unhealthy', 1],
			['saha-textile-edge-1', 'running', 'none', 0],
		]);
		expect(d?.stats[0]).toMatchObject({
			cpuPercent: 64,
			memoryBytes: 1400,
			memoryLimitBytes: 1536,
			netRxBytes: null,
		});
		expect([d?.reachable, d?.at]).toEqual([true, '2026-12-05T10:00:00.000Z']);
		expect(dockerOfServer({ ...state, containers: { ...state.containers, state: 'error' } })?.reachable).toBe(
			false,
		);
		expect(dockerOfServer(null)).toBeNull();
	});

	it('draws the server’s card from DigitalOcean’s monitoring', () => {
		expect(serverCard(state)).toEqual({ ram: 87, disk: 45, cpu: 31, sub: 'RAM 87% · disk 45% · CPU 31%' });
		expect(serverCard(undefined).sub).toBe('RAM 0% · disk 0% · CPU 0%');
		expect(WITH_AGENT).toBe('comes with the server agent');
	});
});

describe('the server source of the Fleet pages', () => {
	it('names the environment’s server, reads it and its logs, and leaves this Mac’s alone', async () => {
		const api = { serverState: vi.fn(async () => state), serverLogs: vi.fn(async () => ({ lines: [] })) };
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			providers: [
				provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
				{ provide: ConsoleApi, useValue: api },
				{
					provide: ConsoleContext,
					useValue: {
						projectId: () => null,
						repoId: () => null,
						environments: () => [
							{ name: 'local', label: 'Local', cloudId: null },
							{ name: 'staging', label: 'Staging', cloudId: 'do-1' },
						],
					},
				},
			],
		});
		const env = TestBed.inject(ConsoleState);
		env.setEnvironment('staging');
		const source = TestBed.runInInjectionContext(() => injectServerSource());
		expect([source.server(), source.machine()]).toEqual(['staging', 'Staging server']);
		await vi.waitFor(() => expect(source.read.data()).toBe(state));
		expect(api.serverState).toHaveBeenCalledWith('', '', 'staging');
		await source.logs('api');
		expect(api.serverLogs).toHaveBeenCalledWith('', '', 'staging', 'api');
		env.setEnvironment('local');
		expect([source.server(), source.machine()]).toEqual([null, 'this Mac']);
	});
});
