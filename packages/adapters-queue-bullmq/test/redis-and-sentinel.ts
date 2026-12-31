import { createServer, type Socket } from 'node:net';

import type { RedisConnectionConfig } from '../src/redis-connection.js';

/** The words of each command (RESP) in what a client sent. */
const commandsIn = (sent: string): string[][] =>
	sent
		.split(/(?=\*\d+\r\n)/)
		.map((command) => command.split('\r\n').filter((_, at) => at > 0 && at % 2 === 0))
		.filter((words) => words.length > 0);

const bulk = (text: string) => `$${text.length}\r\n${text}\r\n`;

export interface RedisAndSentinel {
	port: number;
	/** What a client is told to connect with: this Sentinel, or the ones given. */
	config: (sentinelPorts?: number[]) => RedisConnectionConfig;
	/** The connections clients hold open now. */
	open: () => number;
	/** Every connection there has been. */
	opened: () => number;
	/** The connections open now stay open and get no answer from here on; a new one is answered. */
	fallSilent: () => void;
	/** From here on this Sentinel names the Redis at that port as the main one. */
	name: (mainPort: number) => void;
	/** This Sentinel's next word on which Redis is the main one waits until the function it answers is called. */
	hold: () => () => void;
	/** How many clients wait for that word. */
	held: () => number;
	/** Tells every client that listens for it that another Redis is the main one now. */
	announce: () => void;
	stop: () => void;
}

/** A Redis and the Sentinel that names it, in one: enough of both for BullMQ to read a queue's counts. */
export function redisAndSentinel(): Promise<RedisAndSentinel> {
	const sockets: Socket[] = [];
	const silent = new WeakSet<Socket>();
	const listening = new Set<Socket>();
	let port = 0;
	let main = 0;
	let waiting: Array<() => void> | null = null;
	const answer = ([name = '', sub = '']: string[]): string => {
		const asked = `${name} ${sub}`.toLowerCase();
		if (asked === 'sentinel get-master-addr-by-name') return `*2\r\n${bulk('127.0.0.1')}${bulk(String(main))}`;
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
			if (silent.has(socket)) return;
			for (const words of commandsIn(data.toString())) {
				if (words[1]?.toLowerCase() === 'get-master-addr-by-name' && waiting) {
					waiting.push(() => socket.write(answer(words)));
					continue;
				}
				if (words[0]?.toLowerCase() === 'subscribe') listening.add(socket);
				socket.write(answer(words));
				if (words[0]?.toLowerCase() === 'quit') socket.end();
			}
		});
	});
	return new Promise((ready) => {
		server.listen(0, '127.0.0.1', () => {
			const address = server.address();
			port = typeof address === 'object' && address ? address.port : 0;
			main = port;
			ready({
				port,
				config: (sentinelPorts = [port]) => ({
					host: 'unused',
					port: 6379,
					db: 0,
					sentinels: sentinelPorts.map((at) => ({ host: '127.0.0.1', port: at })),
					masterName: 'saha-textile-redis',
				}),
				open: () => sockets.filter((socket) => !socket.destroyed).length,
				opened: () => sockets.length,
				fallSilent: () => sockets.forEach((socket) => silent.add(socket)),
				name: (mainPort) => (main = mainPort),
				hold: () => {
					waiting = [];
					return () => {
						const held = waiting ?? [];
						waiting = null;
						for (const say of held) say();
					};
				},
				held: () => waiting?.length ?? 0,
				announce: () => {
					const told = `>3\r\n${bulk('message')}${bulk('+switch-master')}${bulk('moved')}`;
					for (const socket of listening) if (!socket.destroyed) socket.write(told);
				},
				stop: () => {
					for (const socket of sockets) socket.destroy();
					server.close();
				},
			});
		});
	});
}
