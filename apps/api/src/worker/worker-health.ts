import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { z } from 'zod';

/** The worker's health port inside its container (`WORKER_HEALTH_PORT`); nothing outside the container reaches it. */
export const WORKER_HEALTH_PORT = 4001;

const HealthPort = z.coerce.number().int().min(1).max(65_535).default(WORKER_HEALTH_PORT);

/** The health port from the environment, checked (an unusable value stops the worker at start, with the reason). */
export const workerHealthPort = (env: { readonly WORKER_HEALTH_PORT?: string } = process.env): number =>
	HealthPort.parse(env.WORKER_HEALTH_PORT || undefined);

export interface WorkerHealthSource {
	/** True once the worker consumes its queues, false again from the first moment of a stop. */
	isReady(): boolean;
}

export interface WorkerHealth {
	readonly port: number;
	close(): Promise<void>;
}

/**
 * The worker's own health answers, for its container's health check and the deploy's swap (start the new worker,
 * wait until it is ready, then stop the old one with its grace): `GET /health/live` is 200 while the process runs;
 * `GET /health/ready` is 200 while it takes jobs and 503 before it starts and from the first moment of a stop. Bound to
 * the container's own loopback address only.
 */
export function startWorkerHealth(source: WorkerHealthSource, port: number): Promise<WorkerHealth> {
	const server: Server = createServer((request, response) => {
		const send = (status: number, body: Record<string, string>) => {
			response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
			response.end(
				JSON.stringify({ ...body, service: 'saha-textile-worker', timestamp: new Date().toISOString() }),
			);
		};
		if (request.method !== 'GET') return send(405, { status: 'method_not_allowed' });
		if (request.url === '/health/live') return send(200, { status: 'live' });
		if (request.url === '/health/ready')
			return source.isReady() ? send(200, { status: 'ready' }) : send(503, { status: 'not_ready' });
		return send(404, { status: 'not_found' });
	});
	return new Promise((resolve, reject) => {
		server.once('error', reject);
		server.listen(port, '127.0.0.1', () => {
			resolve({
				// Listening on a TCP port, the address is always a host and port (port 0 asks for any free one).
				port: (server.address() as AddressInfo).port,
				close: () => new Promise<void>((done) => server.close(() => done())),
			});
		});
	});
}
