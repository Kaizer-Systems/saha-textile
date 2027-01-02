import { createServer, connect, type Socket } from 'node:net';
import type { AddressInfo } from 'node:net';

/** The real Redis of the tests (`RUN_REDIS_IT=1`); database 15 is the tests' own. */
export const REDIS = {
	host: process.env.REDIS_HOST || '127.0.0.1',
	port: Number(process.env.REDIS_PORT || 6379),
	db: 15,
	...(process.env.REDIS_PASSWORD ? { password: process.env.REDIS_PASSWORD } : {}),
};

/**
 * A gate in front of the real Redis. Shut, it is a Redis that has stopped: the connections open now end, and a new one
 * is refused. What Redis held it still holds once the gate opens again.
 */
export async function redisGate() {
	const through = new Set<Socket>();
	const gate = createServer((from) => {
		const to = connect(REDIS.port, REDIS.host);
		for (const [one, other] of [
			[from, to],
			[to, from],
		] as const) {
			through.add(one);
			one.on('error', () => undefined).on('close', () => {
				through.delete(one);
				other.destroy();
			});
			one.pipe(other);
		}
	});
	const open = (port: number) => new Promise<void>((opened) => gate.listen(port, '127.0.0.1', opened));
	await open(0);
	const { port } = gate.address() as AddressInfo;
	return {
		/** What a client is told to connect with. */
		config: { ...REDIS, host: '127.0.0.1', port },
		shut: () =>
			new Promise<void>((shut) => {
				gate.close(() => shut());
				for (const one of through) one.destroy();
			}),
		openAgain: () => open(port),
	};
}
