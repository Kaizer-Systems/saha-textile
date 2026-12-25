import { createServer, type Server, type Socket } from 'node:net';

import { afterEach, expect, it, vi } from 'vitest';

import { BullMqQueueStats } from '../src/bullmq-queue-stats.js';

/** The words of each command (RESP) in what a client sent. */
const commandsIn = (sent: string): string[][] =>
	sent
		.split(/(?=\*\d+\r\n)/)
		.map((command) => command.split('\r\n').filter((_, at) => at > 0 && at % 2 === 0))
		.filter((words) => words.length > 0);

const bulk = (text: string) => `$${text.length}\r\n${text}\r\n`;

interface RedisAndSentinel {
	server: Server;
	port: number;
	/** The connections clients hold open now. */
	open: () => number;
	/** Every connection there has been. */
	opened: () => number;
	stop: () => void;
}

/** A Redis and the Sentinel that names it, in one: enough of both for BullMQ to read a queue's counts. */
function redisAndSentinel(): Promise<RedisAndSentinel> {
	const sockets: Socket[] = [];
	let port = 0;
	const answer = ([name = '', sub = '']: string[]): string => {
		const asked = `${name} ${sub}`.toLowerCase();
		if (asked === 'sentinel get-master-addr-by-name') return `*2\r\n${bulk('127.0.0.1')}${bulk(String(port))}`;
		if (asked === 'sentinel sentinels') return '*0\r\n';
		if (asked.startsWith('hello')) return `%1\r\n${bulk('server')}${bulk('redis')}`;
		if (asked.startsWith('info')) return bulk('redis_version:8.0.0\r\nrole:master\r\nloading:0\r\n');
		if (asked.startsWith('subscribe')) return `>3\r\n${bulk('subscribe')}${bulk(sub)}:1\r\n`;
		if (asked.startsWith('eval')) return '*5\r\n:2\r\n:1\r\n:0\r\n:3\r\n:40\r\n';
		return '+OK\r\n';
	};
	const server = createServer((socket) => {
		sockets.push(socket);
		socket.on('error', () => undefined);
		socket.on('data', (data) => {
			for (const words of commandsIn(data.toString())) {
				socket.write(answer(words));
				if (words[0]?.toLowerCase() === 'quit') socket.end();
			}
		});
	});
	return new Promise((ready) => {
		server.listen(0, '127.0.0.1', () => {
			const address = server.address();
			port = typeof address === 'object' && address ? address.port : 0;
			ready({
				server,
				port,
				open: () => sockets.filter((socket) => !socket.destroyed).length,
				opened: () => sockets.length,
				stop: () => {
					for (const socket of sockets) socket.destroy();
					server.close();
				},
			});
		});
	});
}

let redis: RedisAndSentinel | null = null;
afterEach(() => redis?.stop());

/**
 * The operations address reads the counts every 30 seconds. A client told to quit leaves its listeners on the
 * Sentinels open, so each read left connections behind until the links between the servers were full.
 */
it('leaves no connection open after reading the counts through the Sentinels', async () => {
	redis = await redisAndSentinel();
	const { open, opened, port } = redis;
	const stats = new BullMqQueueStats({
		host: 'unused',
		port: 6379,
		db: 0,
		sentinels: [{ host: '127.0.0.1', port }],
		masterName: 'saha-textile-redis',
	});
	for (let read = 0; read < 3; read += 1) {
		expect(await stats.counts()).toMatchObject([
			{ queue: 'saha-textile-media', waiting: 2, completed: 40 },
			{ queue: 'saha-textile-documents', waiting: 2, completed: 40 },
		]);
	}
	expect(opened()).toBeGreaterThanOrEqual(6);
	await vi.waitFor(() => expect(open()).toBe(0), { timeout: 2_000 });
});
