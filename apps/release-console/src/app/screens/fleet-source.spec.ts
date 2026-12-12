import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { describe, expect, it, vi } from 'vitest';

import {
	MAC_ONLY,
	WITH_AGENT,
	agentCard,
	alertsHere,
	dockerOfAgent,
	dockerOfServer,
	dockersOf,
	injectServerSource,
	serverCard,
} from './fleet-source';
import { AgentStream } from '../data/agent-stream';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { ConsoleState } from '../data/console-state';

import type { AgentFrame, Alert, AlertsView, ServerState } from '@saha-textile/release-console-contracts';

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
		expect(serverCard(state)).toEqual({
			ram: 87,
			disk: 45,
			cpu: 31,
			sub: 'RAM 87% · disk 45% · CPU 31%',
			trouble: null,
		});
		// No server yet, or not read: it says why instead of zeros that look healthy.
		const none = { ...state, machine: { ...state.machine, state: 'none', message: 'No server named x yet.' } };
		expect(serverCard(none as ServerState)).toMatchObject({
			sub: 'No server named x yet.',
			trouble: 'No server named x yet.',
		});
		const silent = { ...state, machine: { ...state.machine, state: 'error', message: '' } };
		expect(serverCard(silent as ServerState).trouble).toBe('Its figures could not be read.');
		expect(serverCard(undefined).sub).toBe('RAM 0% · disk 0% · CPU 0%');
		expect(WITH_AGENT).toBe('comes with the server agent');
	});
});

const GIB = 1024 ** 3;
const frame = {
	v: 1,
	server: 'app-1',
	environment: 'staging',
	at: '2026-12-05T10:00:00.000Z',
	seq: 4,
	host: {
		cores: [10, 30],
		cpu: 20.4,
		memTotal: 4 * GIB,
		memUsed: 3 * GIB,
		diskTotal: 100 * GIB,
		diskUsed: 40 * GIB,
		netRx: 1,
		netTx: 2,
		load1: 0.4,
		uptimeS: 9,
	},
	containers: [
		{
			name: 'saha-textile-api-1',
			service: 'api',
			image: 'ghcr.io/x/api:1',
			digest: 'sha256:abc',
			state: 'running',
			health: 'healthy',
			restarts: 1,
			startedAt: '2026-12-05T09:00:00Z',
			oomKilled: false,
			cpu: 5,
			mem: 100,
			memLimit: 200,
			netRx: 1,
			netTx: 2,
			blkRead: 3,
			blkWrite: 4,
		},
		{
			name: 'saha-textile-edge-1',
			service: 'edge',
			image: 'nginx',
			digest: '',
			state: 'running',
			health: 'none',
			restarts: 0,
			startedAt: null,
			oomKilled: true,
			cpu: null,
			mem: null,
			memLimit: null,
			netRx: null,
			netTx: null,
			blkRead: null,
			blkWrite: null,
		},
	],
	links: [],
} as AgentFrame;

describe('Fleet on a server, from its agent', () => {
	it('reads the agent’s frame as this Mac’s Docker reading, and draws its card', () => {
		const d = dockerOfAgent(frame);
		expect([d.cpus, d.memoryTotal, d.reachable, d.at]).toEqual([2, 4 * GIB, true, frame.at]);
		expect(d.containers.map((c) => [c.status, c.health, c.restarts, c.oomKilled])).toEqual([
			['running (healthy)', 'healthy', 1, false],
			['running', 'none', 0, true],
		]);
		expect(d.stats[0]).toMatchObject({
			cpuPercent: 5,
			memoryBytes: 100,
			memoryLimitBytes: 200,
			blockWriteBytes: 4,
		});
		expect(dockerOfAgent({ ...frame, host: { ...frame.host, cores: [] } }).cpus).toBeNull();
		expect(agentCard(frame)).toEqual({
			ram: 75,
			disk: 40,
			cpu: 20,
			sub: 'RAM 75% · disk 40% · CPU 20% · up 0 min',
			trouble: null,
		});
		// B-D2, Q11-A1: how long it has been up, when its agent knows.
		const blank = { ...frame.host, cpu: null, memUsed: null, diskTotal: null, uptimeS: null };
		expect(agentCard({ ...frame, host: blank }).sub).toBe('RAM 0% · disk 0% · CPU 0%');
		expect(MAC_ONLY).toBe('read on this Mac only');
	});

	it('keeps this computer’s alerts here and a server’s alerts on its environment, named by the container', () => {
		const a = (id: number, rule: string, subject: string) => ({ id, rule, subject }) as unknown as Alert;
		const view = {
			firing: [a(1, 'disk', 'start-up disk'), a(2, 'container-memory', 'staging/app-1/saha-textile-api-1')],
			recent: [a(3, 'server-disk', 'staging/app-1'), a(4, 'agent-silent', 'production/db-1')],
		} as unknown as AlertsView;
		expect(alertsHere(view, null).map((x) => x.id)).toEqual([1]);
		expect(alertsHere(view, 'staging').map((x) => [x.id, x.subject])).toEqual([
			[2, 'saha-textile-api-1'],
			[3, 'app-1'],
		]);
		expect(alertsHere(undefined, 'staging')).toEqual([]);
		// One server's alerts only: its own, and its containers', never a server whose name starts the same.
		const more = { ...view, recent: [...view.recent, a(5, 'server-disk', 'staging/app-10')] } as AlertsView;
		expect(alertsHere(more, 'staging', 'app-1').map((x) => x.id)).toEqual([2, 3]);
	});

	it('counts every server’s containers together', () => {
		const two = dockersOf([
			{ name: 'app-1', frame, silent: false },
			{ name: 'web-1', frame: { ...frame, server: 'web-1', at: '2026-12-05T10:00:05.000Z' }, silent: false },
		]);
		expect([two?.containers.length, two?.stats.length, two?.at, two?.reachable]).toEqual([
			4,
			4,
			'2026-12-05T10:00:05.000Z',
			true,
		]);
		expect(dockersOf([])).toBeNull();
	});
});

describe('the server source of the Fleet pages', () => {
	it('names the environment’s server, reads it and its logs, and leaves this Mac’s alone', async () => {
		const api = {
			serverState: vi.fn(async () => state),
			serverLogs: vi.fn(async () => ({ lines: [] })),
			agents: vi.fn(async () => ({ agents: [], everyMs: 30_000 })),
			agentHistory: vi.fn(async () => []),
			agentContainersHistory: vi.fn(async () => []),
		};
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			providers: [
				provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
				{ provide: ConsoleApi, useValue: api },
				{ provide: AgentStream, useValue: { open: () => () => undefined, connected: () => false } },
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
		const named = signal<string | null>(null);
		const source = TestBed.runInInjectionContext(() => injectServerSource(named));
		expect([source.server(), source.machine(), source.known(), source.everyMs()]).toEqual([
			'staging',
			'Staging server',
			false,
			null,
		]);
		await vi.waitFor(() => expect(source.read.data()).toBe(state));
		expect(api.serverState).toHaveBeenCalledWith('', '', 'staging');
		await source.logs('api');
		expect(api.serverLogs).toHaveBeenCalledWith('', '', 'staging', 'api');
		// No agent yet: the observer's containers and DigitalOcean's card.
		await vi.waitFor(() => expect(api.agents).toHaveBeenCalledWith('staging'));
		expect(source.agent()).toBeNull();
		expect(source.docker()?.containers[0]?.name).toBe('saha-textile-worker-1');
		expect(source.card().ram).toBe(87);
		// Once its agent sends, the agent's frame, card, server name and history.
		api.agents.mockResolvedValue({
			agents: [
				{ environment: 'staging', server: 'web-1', enrolledAt: 'x', lastAt: null, silent: false, frame: null },
				{ environment: 'staging', server: 'app-1', enrolledAt: 'x', lastAt: 'y', silent: false, frame },
			],
			everyMs: 2000,
		} as never);
		await vi.waitFor(() => expect(source.agent()?.server).toBe('app-1'), { timeout: 5000 });
		expect([source.machine(), source.card().ram, source.docker()?.cpus]).toEqual(['app-1', 75, 2]);
		expect([source.known(), source.everyMs(), source.seen().map((a) => a.server)]).toEqual([
			true,
			2000,
			['app-1', 'web-1'],
		]);
		await source.history(['cpu'], 60);
		await source.history(['mem'], 60, 'saha-textile-api-1');
		await source.containersHistory(['cpu'], 60, 60);
		expect(api.agentHistory.mock.calls).toEqual([
			['staging', 'app-1', null, ['cpu'], 60],
			['staging', 'app-1', 'saha-textile-api-1', ['mem'], 60],
		]);
		expect(api.agentContainersHistory).toHaveBeenCalledWith('staging', 'app-1', ['cpu'], 60, 60);
		await source.history(['cpu'], 60, null, 'web-1');
		expect(api.agentHistory).toHaveBeenLastCalledWith('staging', 'web-1', null, ['cpu'], 60);
		// Several servers: the address names one; a name not sending (or `mac`) means the first, by name.
		api.agents.mockResolvedValue({
			agents: [
				{
					environment: 'staging',
					server: 'web-1',
					enrolledAt: 'x',
					lastAt: 'y',
					silent: true,
					frame: { ...frame, server: 'web-1' },
				},
				{ environment: 'staging', server: 'app-1', enrolledAt: 'x', lastAt: 'y', silent: false, frame },
				{ environment: 'production', server: 'db-1', enrolledAt: 'x', lastAt: 'y', silent: false, frame },
			],
			everyMs: 2000,
		} as never);
		await vi.waitFor(() => expect(source.servers().map((s) => s.name)).toEqual(['app-1', 'web-1']), {
			timeout: 5000,
		});
		expect(source.servers()[1]?.silent).toBe(true);
		named.set('web-1');
		expect([source.agent()?.server, source.lookup('web-1')?.name, source.lookup('db-1')]).toEqual([
			'web-1',
			'web-1',
			null,
		]);
		named.set('mac');
		expect(source.agent()?.server).toBe('app-1');
		env.setEnvironment('local');
		expect([source.server(), source.machine(), source.seen(), source.known()]).toEqual([
			null,
			'this Mac',
			[],
			false,
		]);
	});
});
