import net from 'node:net';

/**
 * The front of `pnpm e2e:stack -- --two-copies` (NCOPY-DESIGN §3.4): hands each new connection to the next copy in turn,
 * as the edge spreads requests over a part's copies. It passes bytes through untouched, so the API's own HTTPS and the
 * storefront's plain HTTP both work. Test support only: nothing shipped imports it.
 *
 *   node e2e/stack/copies-proxy.mjs <listen port> <copy port> <copy port> …
 */
export function copiesProxy(listenPort, copyPorts, host = '127.0.0.1') {
	let next = 0;
	const server = net.createServer((client) => {
		client.pause();
		client.on('error', () => client.destroy());
		// A copy that refuses the connection (down, or restarting) is skipped, as the edge retries a refused connection
		// on another copy; once connected, an error ends this connection only.
		const connect = (tries) => {
			const port = copyPorts[next % copyPorts.length];
			next += 1;
			const copy = net.connect({ host, port });
			let connected = false;
			copy.once('connect', () => {
				connected = true;
				client.pipe(copy).pipe(client);
				client.resume();
				copy.on('error', () => client.destroy());
				client.on('close', () => copy.destroy());
			});
			copy.once('error', () => {
				if (!connected && tries > 1) connect(tries - 1);
				else client.destroy();
			});
		};
		connect(copyPorts.length);
	});
	return new Promise((resolve) => server.listen(Number(listenPort), host, () => resolve(server)));
}

const [listenPort, ...copyPorts] = process.argv.slice(2);
if (listenPort && copyPorts.length) await copiesProxy(listenPort, copyPorts.map(Number));
