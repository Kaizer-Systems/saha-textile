import { connect } from 'node:net';

/**
 * Whether something on this computer answers on a port, asked on both of localhost's addresses: a server on
 * `127.0.0.1` and another on `[::]` can hold the same port at once, and starting the second gives no error. A browser
 * test run beside another one would then read the other run's pages.
 */
const HOSTS = ['127.0.0.1', '::1'];

/** @param {string} host @param {number} port @param {number} withinMs */
const answers = (host, port, withinMs) =>
	new Promise((done) => {
		const socket = connect({ host, port });
		const end = (/** @type {boolean} */ taken) => {
			socket.destroy();
			done(taken);
		};
		socket.setTimeout(withinMs, () => end(false));
		socket.once('connect', () => end(true));
		socket.once('error', () => end(false));
	});

/**
 * The ports of `ports` that something already answers on, in their order.
 * @param {ReadonlyArray<string | number>} ports
 * @param {number} withinMs  how long a silent address is waited for
 * @returns {Promise<string[]>}
 */
export async function takenPorts(ports, withinMs = 1_000) {
	const taken = await Promise.all(
		ports.map(async (port) =>
			(await Promise.all(HOSTS.map((host) => answers(host, Number(port), withinMs)))).includes(true),
		),
	);
	return ports.map(String).filter((_, index) => taken[index]);
}
