import { afterEach, describe, expect, it } from 'vitest';

import {
	WORKER_HEALTH_PORT,
	containerAddresses,
	startWorkerHealth,
	type WorkerHealth,
	type WorkerHealthSource,
} from '../src/worker/worker-health';

const open: WorkerHealth[] = [];
afterEach(async () => {
	await Promise.all(open.splice(0).map((health) => health.close()));
});

const source = (ready = () => true) => {
	let held = false;
	const worker: WorkerHealthSource & { calls: string[] } = {
		calls: [],
		isReady: ready,
		isHeld: () => held,
		hold: () => {
			held = true;
			worker.calls.push('hold');
		},
		resume: () => {
			held = false;
			worker.calls.push('resume');
		},
	};
	return worker;
};

const serve = async (worker: WorkerHealthSource, addresses: readonly string[] = []) => {
	const health = await startWorkerHealth(worker, 0, addresses);
	open.push(health);
	return {
		port: health.port,
		ask: (path: string, method = 'GET', host = '127.0.0.1') =>
			fetch(`http://${host}:${health.port}${path}`, { method }),
	};
};

describe('worker health answers', () => {
	it('is live while the process runs, and ready only while it takes jobs, never because it is held', async () => {
		let ready = false;
		const worker = source(() => ready);
		const { ask } = await serve(worker);
		const live = await ask('/health/live');
		expect(live.status).toBe(200);
		expect(live.headers.get('cache-control')).toBe('no-store');
		expect(await live.json()).toMatchObject({ status: 'live', held: false, service: 'saha-textile-worker' });
		expect((await ask('/health/ready')).status).toBe(503);
		ready = true;
		const answer = await ask('/health/ready');
		expect(answer.status).toBe(200);
		expect(await answer.json()).toMatchObject({ status: 'ready', timestamp: expect.any(String) });
		worker.hold();
		expect(await (await ask('/health/ready')).json()).toMatchObject({ status: 'ready', held: true });
		ready = false;
		expect(await (await ask('/health/ready')).json()).toMatchObject({ status: 'not_ready' });
	});

	it('is held and put back by the host helper on the loopback address', async () => {
		const worker = source();
		const { ask } = await serve(worker);
		expect(await (await ask('/control/hold', 'POST')).json()).toMatchObject({ status: 'held', held: true });
		expect(worker.isHeld()).toBe(true);
		expect(await (await ask('/control/resume', 'POST')).json()).toMatchObject({ status: 'resumed', held: false });
		expect(worker.calls).toEqual(['hold', 'resume']);
		expect((await ask('/control/hold')).status).toBe(404);
		expect((await ask('/metrics')).status).toBe(404);
		expect((await ask('/health/ready', 'POST')).status).toBe(404);
	});

	it('answers its health on its other addresses for the scaler, and never the controls there', async () => {
		const worker = source();
		const { ask } = await serve(worker, ['::1']);
		expect((await ask('/health/ready', 'GET', '[::1]')).status).toBe(200);
		expect((await ask('/health/live', 'GET', '[::1]')).status).toBe(200);
		expect((await ask('/control/hold', 'POST', '[::1]')).status).toBe(404);
		expect((await ask('/metrics', 'GET', '[::1]')).status).toBe(404);
		expect(worker.calls).toEqual([]);
	});

	it('refuses to start on a port already taken, or on an address it cannot hold, leaving nothing open', async () => {
		const first = await startWorkerHealth(source(), 0, []);
		open.push(first);
		await expect(startWorkerHealth(source(), first.port, [])).rejects.toThrow(/EADDRINUSE/);
		await expect(startWorkerHealth(source(), 0, ['192.0.2.1'])).rejects.toThrow(/EADDRNOTAVAIL/);
	});

	it('finds the container’s own addresses, and answers on port 4001', () => {
		expect(WORKER_HEALTH_PORT).toBe(4001);
		for (const address of containerAddresses()) expect(address).toMatch(/^\d+\.\d+\.\d+\.\d+$/);
	});
});
