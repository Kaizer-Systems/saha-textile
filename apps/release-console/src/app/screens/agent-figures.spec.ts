import { describe, expect, it } from 'vitest';

import { elapsedOf, processesOfAgent, servedBy } from './agent-figures';

import type { AgentContainer, AgentFrame, RequestsView } from '@saha-textile/release-console-contracts';

const box = (name: string, service: string): AgentContainer => ({
	name,
	service,
	image: '',
	digest: '',
	state: 'running',
	health: 'none',
	restarts: 0,
	startedAt: null,
	release: null,
	oomKilled: false,
	cpu: null,
	mem: null,
	memLimit: null,
	netRx: null,
	netTx: null,
	blkRead: null,
	blkWrite: null,
});
const frame = (containers: AgentContainer[]): AgentFrame => ({
	v: 1,
	server: 'web-1',
	environment: 'production',
	at: '2026-12-07T05:00:00.000Z',
	seq: 1,
	host: {
		cores: [],
		cpu: null,
		memTotal: null,
		memUsed: null,
		diskTotal: null,
		diskUsed: null,
		netRx: null,
		netTx: null,
		load1: null,
		uptimeS: null,
	},
	containers,
	links: [],
});
const timing = { perMinute: 1, p50: 10, p99: 900, clientErrorRate: 0, apdex: 1 };

describe('what a server’s agent sends, in the shapes this Mac’s pages draw (owner msg 53, decision 7)', () => {
	it('writes a process’s age as ps does', () => {
		expect([elapsedOf(null), elapsedOf(5), elapsedOf(3725), elapsedOf(90_061)]).toEqual([
			'—',
			'00:05',
			'01:02:05',
			'1-01:01:01',
		]);
	});

	it('lists a container’s processes as this Mac’s helper does, unknown figures as nothing', () => {
		expect(
			processesOfAgent([
				{ pid: 7, command: 'node', args: 'node dist/main.js', cpu: 3.5, rssKb: 2048, threads: 9, elapsedS: 65 },
				{ pid: 9, command: 'sh', args: '', cpu: null, rssKb: null, threads: null, elapsedS: null },
			]),
		).toEqual([
			{ pid: 7, cpu: 3.5, mem: 0, rssKb: 2048, elapsed: '01:05', command: 'node', args: 'node dist/main.js' },
			// Not read yet (its first frame): unknown, never 0 (review R3 #10).
			{ pid: 9, cpu: null, mem: 0, rssKb: null, elapsed: '—', command: 'sh', args: '' },
		]);
		expect(processesOfAgent(undefined)).toEqual([]);
	});

	it('names the containers behind the edge with their requests’ p95 and server-error share', () => {
		const view: RequestsView = {
			source: 'edge',
			note: null,
			minutes: 5,
			readAt: null,
			routes: [],
			series: [],
			services: [
				{ service: 'api', count: 10, p95: 240, errorRate: 0.1, ...timing },
				{ service: 'storefront', count: 30, p95: 80, errorRate: 0, ...timing },
			],
		};
		const frames = [
			frame([box('saha-textile-edge-1', 'edge'), box('saha-textile-storefront-1', 'storefront')]),
			frame([box('saha-textile-api-1', 'api'), box('saha-textile-admin-1', 'admin')]),
		];
		expect(servedBy(frames, view)).toEqual([
			{ container: 'saha-textile-storefront-1', p95: 80, errors: 0 },
			{ container: 'saha-textile-api-1', p95: 240, errors: 10 },
		]);
		expect(servedBy(frames, undefined)).toEqual([]);
	});
});
