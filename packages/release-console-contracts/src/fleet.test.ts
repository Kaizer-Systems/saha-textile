import { describe, expect, it } from 'vitest';

import {
	containerLinksSchema,
	containerViewSchema,
	coresSchema,
	dockerDiskSchema,
	dockerSnapshotSchema,
	restartContainerSchema,
} from './index.js';

describe('Fleet’s shapes (Servers Anywhere brief D2.2–D2.4)', () => {
	it('reads a container’s life when the helper sends it, and an older helper without it', () => {
		const base = { at: 'x', reachable: true, version: '29', cpus: 4, memoryTotal: 8, stats: [] };
		const c = { name: 'saha-textile-api', image: 'api', state: 'running', status: 'Up', ports: '' };
		expect(dockerSnapshotSchema.parse({ ...base, containers: [c] }).containers[0]?.restarts).toBeUndefined();
		const life = { restarts: 2, startedAt: null, health: 'healthy', oomKilled: true };
		expect(dockerSnapshotSchema.parse({ ...base, containers: [{ ...c, ...life }] }).containers[0]).toMatchObject(
			life,
		);
	});

	it('fills a container’s newer facts when an older helper leaves them out', () => {
		const facts = {
			name: 'saha-textile-api',
			image: 'api',
			started: null,
			status: 'running',
			restarts: 0,
			oomKilled: false,
			health: 'none',
			ports: [],
			networks: [],
			mounts: [],
			envNames: ['MONGODB_HOST'],
		};
		expect(containerViewSchema.parse({ facts, processes: [] }).facts).toMatchObject({
			imageId: '',
			finished: null,
			memoryLimit: null,
			cpuLimit: null,
		});
	});

	it('reads cores, the disk and who calls whom, and asks a stack container’s name and a PIN to restart', () => {
		expect(coresSchema.parse({ cores: [12, 40] }).cores).toEqual([12, 40]);
		expect(dockerDiskSchema.parse(null)).toBeNull();
		expect(
			containerLinksSchema.parse({ links: [{ from: 'a', to: 'b', port: 27017, connections: 2 }] }).links,
		).toHaveLength(1);
		expect(restartContainerSchema.safeParse({ container: 'saha-textile-api', pin: '135790' }).success).toBe(true);
		expect(restartContainerSchema.safeParse({ container: 'postgres', pin: '135790' }).success).toBe(false);
		expect(restartContainerSchema.safeParse({ container: 'saha-textile-api', pin: '1' }).success).toBe(false);
	});
});
