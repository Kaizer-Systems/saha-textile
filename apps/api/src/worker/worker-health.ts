import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { type NetworkInterfaceInfo, networkInterfaces } from 'node:os';

/**
 * The worker's health port. Each container has its own addresses, so the port never needs setting, and it is never
 * published: only the container itself and the server's scaler (over the private network) reach it.
 */
export const WORKER_HEALTH_PORT = 4001;

export interface WorkerHealthSource {
	/** True once the worker consumes its queues, false again from the first moment of a stop. Never "busy". */
	isReady(): boolean;
	/** True while taken out of the work: it takes no new job (the running ones finish) until resumed. */
	isHeld(): boolean;
	hold(): void;
	resume(): void;
}

export interface WorkerHealth {
	readonly port: number;
	close(): Promise<void>;
}

/** The container's own addresses on its networks (IPv4, not loopback): where the scaler checks it. */
export const containerAddresses = (): string[] =>
	Object.values(networkInterfaces())
		.filter((entries): entries is NetworkInterfaceInfo[] => Array.isArray(entries))
		.flat()
		.filter((entry) => entry.family === 'IPv4' && !entry.internal)
		.map((entry) => entry.address);

type Send = (status: number, body: Record<string, string | boolean>) => void;

const sender =
	(response: ServerResponse): Send =>
	(status, body) => {
		response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
		response.end(JSON.stringify({ ...body, service: 'saha-textile-worker', timestamp: new Date().toISOString() }));
	};

/** `GET /health/live` and `GET /health/ready`, on every address; nothing to answer otherwise. */
const health = (source: WorkerHealthSource, request: IncomingMessage, send: Send): boolean => {
	if (request.method !== 'GET') return false;
	if (request.url === '/health/live') send(200, { status: 'live', held: source.isHeld() });
	else if (request.url === '/health/ready')
		send(source.isReady() ? 200 : 503, { status: source.isReady() ? 'ready' : 'not_ready', held: source.isHeld() });
	else return false;
	return true;
};

const listen = (server: Server, port: number, host: string): Promise<number> =>
	new Promise((resolve, reject) => {
		server.once('error', reject);
		// Listening on a TCP port, the address is always a host and port (port 0 asks for any free one).
		server.listen(port, host, () => resolve((server.address() as AddressInfo).port));
	});

const closed = (server: Server): Promise<void> => new Promise((done) => server.close(() => done()));

/**
 * The worker's own answers:
 *
 * - `GET /health/live` (200 while the process runs) and `GET /health/ready` (200 while it takes jobs, 503 before it
 *   starts and from the first moment of a stop), on the container's loopback address for its health check and on its
 *   private addresses for the server's scaler (droplet brief R2-A). Both say whether it is held.
 * - `POST /control/hold` and `POST /control/resume`, on the loopback address only: the server's host helper takes a
 *   copy out of the work (`docker exec … wget --post-data= http://127.0.0.1:4001/control/hold`) and puts it back. A
 *   held worker takes no new job and finishes the ones it has; it stays ready, because held is not broken.
 */
export async function startWorkerHealth(
	source: WorkerHealthSource,
	port: number,
	privateAddresses: readonly string[] = containerAddresses(),
): Promise<WorkerHealth> {
	const loopback = createServer((request, response) => {
		const send = sender(response);
		if (health(source, request, send)) return;
		if (request.method === 'POST' && request.url === '/control/hold') {
			source.hold();
			return send(200, { status: 'held', held: true });
		}
		if (request.method === 'POST' && request.url === '/control/resume') {
			source.resume();
			return send(200, { status: 'resumed', held: false });
		}
		return send(404, { status: 'not_found' });
	});
	const bound = await listen(loopback, port, '127.0.0.1');
	const servers = [loopback];
	try {
		for (const address of privateAddresses) {
			const server = createServer((request, response) => {
				const send = sender(response);
				if (!health(source, request, send)) send(404, { status: 'not_found' });
			});
			servers.push(server);
			await listen(server, bound, address);
		}
	} catch (error) {
		await Promise.all(servers.map((server) => (server.listening ? closed(server) : undefined)));
		throw error;
	}
	return { port: bound, close: async () => void (await Promise.all(servers.map(closed))) };
}
