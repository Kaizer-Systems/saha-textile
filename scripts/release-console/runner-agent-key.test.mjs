import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';

import { linkAgent } from './runner.mjs';

/** A stand-in for the agent-key process: what it was sent, and what it prints before closing. */
function child(printed) {
	const proc = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stdin: new PassThrough(), kill() {} });
	let sent = '';
	proc.stdin.on('data', (c) => (sent += c));
	proc.stdin.on('finish', () => {
		proc.stdout.end(printed);
		proc.stdout.on('end', () => proc.emit('close'));
		proc.stdout.resume();
	});
	return { proc, sent: () => sent };
}

test('links an agent through its own process and answers the public half', async () => {
	const ok = child('{"publicKey":"pub","folder":"/servers/web-1"}');
	let data = '';
	ok.proc.stdout.on('data', (c) => (data += c));
	const answer = await linkAgent({ place: { project: 'p', environment: 'e' }, server: 'web-1' }, () => ok.proc);
	assert.deepEqual(answer, { publicKey: 'pub', folder: '/servers/web-1' });
	assert.equal(ok.sent(), '{"place":{"project":"p","environment":"e"},"server":"web-1"}');
	const refused = child('{"error":"Infisical refused."}');
	await assert.rejects(
		linkAgent({}, () => refused.proc),
		(e) => e.status === 422 && e.message === 'Infisical refused.',
	);
	const broken = child('not json');
	await assert.rejects(
		linkAgent({}, () => broken.proc),
		(e) => e.status === 502,
	);
	assert.ok(data.length > 0);
});
