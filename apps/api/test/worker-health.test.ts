import { afterEach, describe, expect, it } from 'vitest';

import {
	WORKER_HEALTH_PORT,
	startWorkerHealth,
	workerHealthPort,
	type WorkerHealth,
} from '../src/worker/worker-health';

const open: WorkerHealth[] = [];
afterEach(async () => {
	await Promise.all(open.splice(0).map((health) => health.close()));
});

const serve = async (ready: () => boolean) => {
	const health = await startWorkerHealth({ isReady: ready }, 0);
	open.push(health);
	return (path: string, method = 'GET') => fetch(`http://127.0.0.1:${health.port}${path}`, { method });
};

describe('worker health answers', () => {
	it('is live while the process runs, and ready only while it takes jobs', async () => {
		let ready = false;
		const ask = await serve(() => ready);
		const live = await ask('/health/live');
		expect(live.status).toBe(200);
		expect(live.headers.get('cache-control')).toBe('no-store');
		expect(await live.json()).toMatchObject({ status: 'live', service: 'saha-textile-worker' });
		expect((await ask('/health/ready')).status).toBe(503);
		ready = true;
		const answer = await ask('/health/ready');
		expect(answer.status).toBe(200);
		expect(await answer.json()).toMatchObject({ status: 'ready', timestamp: expect.any(String) });
		ready = false;
		expect(await (await ask('/health/ready')).json()).toMatchObject({ status: 'not_ready' });
	});

	it('answers nothing else', async () => {
		const ask = await serve(() => true);
		expect((await ask('/metrics')).status).toBe(404);
		expect((await ask('/health/ready', 'POST')).status).toBe(405);
	});

	it('refuses to start on a port already taken', async () => {
		const first = await startWorkerHealth({ isReady: () => true }, 0);
		open.push(first);
		await expect(startWorkerHealth({ isReady: () => true }, first.port)).rejects.toThrow(/EADDRINUSE/);
	});

	it('reads its port from the environment, 4001 when unset, and refuses one it cannot use', () => {
		expect(workerHealthPort({})).toBe(WORKER_HEALTH_PORT);
		expect(workerHealthPort({ WORKER_HEALTH_PORT: '' })).toBe(4001);
		expect(workerHealthPort({ WORKER_HEALTH_PORT: '4101' })).toBe(4101);
		expect(() => workerHealthPort({ WORKER_HEALTH_PORT: '70000' })).toThrow();
		expect(() => workerHealthPort({ WORKER_HEALTH_PORT: 'four' })).toThrow();
		expect(typeof workerHealthPort()).toBe('number');
	});
});
