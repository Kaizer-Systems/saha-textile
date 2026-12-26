import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { test } from 'node:test';

import { takenPorts } from './taken-ports.mjs';

const listen = (host) =>
	new Promise((done, fail) => {
		const server = createServer();
		server.once('error', fail);
		server.listen(0, host, () => done({ server, port: server.address().port }));
	});
const close = (server) => new Promise((done) => server.close(done));

test('a port held on either of localhost’s addresses is taken; a free one is not', async () => {
	const four = await listen('127.0.0.1');
	const six = await listen('::1');
	const free = await listen('127.0.0.1');
	await close(free.server);
	try {
		assert.deepEqual(await takenPorts([four.port, free.port, String(six.port)]), [
			String(four.port),
			String(six.port),
		]);
	} finally {
		await close(four.server);
		await close(six.server);
	}
	assert.deepEqual(await takenPorts([four.port, six.port]), []);
	assert.deepEqual(await takenPorts([]), []);
});
