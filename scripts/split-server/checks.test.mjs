import assert from 'node:assert/strict';
import test from 'node:test';

import {
	DOOR_IMAGE,
	DOOR_NAME,
	PRIVATE_NETWORK,
	doorArgs,
	doorConf,
	doorConfArgs,
	doorUri,
	takesOutOnly,
	verdictFits,
	verdictOn,
	watcherSays,
} from './checks.mjs';
import { standIns } from './stand-in.mjs';

const [server] = standIns(['split-b']);

test("the door forwards one port to this server's member, by its Compose name", () => {
	const conf = doorConf(27018);
	assert.match(conf, /listen 37017;/);
	assert.match(conf, /set \$member mongo:27018;/);
	assert.match(conf, /resolver 127\.0\.0\.11/);
	assert.throws(() => doorConf(0), /1 to 65535/);
	assert.throws(() => doorConf(1.5), /1 to 65535/);
});

test('the door runs inside the server on its private network, with its settings from a file written first', () => {
	const args = doorArgs(server);
	assert.deepEqual(args.slice(0, 3), ['exec', 'saha-textile-split-b', 'docker']);
	assert.ok(args.includes(DOOR_NAME));
	assert.ok(args.includes(PRIVATE_NETWORK));
	assert.equal(args.at(-1), DOOR_IMAGE);
	assert.deepEqual(doorConfArgs(server), [
		'exec',
		'--interactive',
		'saha-textile-split-b',
		'sh',
		'-c',
		'cat > /opt/saha-textile/door.conf',
	]);
});

test("the door's address logs in as the app, directly, with the password encoded", () => {
	const uri = doorUri({ hostPort: 27112, password: 'a/b@c', dbName: 'saha_textile_split_e2e' });
	assert.match(uri, /^mongodb:\/\/saha_textile_app:a%2Fb%40c@127\.0\.0\.1:27112\//);
	assert.match(uri, /directConnection=true/);
	assert.match(uri, /authSource=saha_textile_split_e2e/);
});

test("the watchers' verdict counts the other watchers' views of a server, never its own", () => {
	const rows = [
		{ kind: 'report', watcher: 'split-a', views: [{ server: 'split-c', ok: false }] },
		{ kind: 'report', watcher: 'split-b', views: [{ server: 'split-c', ok: false }] },
		{ kind: 'report', watcher: 'split-c', views: [{ server: 'split-c', ok: true }] },
		{ kind: 'report', watcher: 'split-d', views: [{ server: 'split-a', ok: true }] },
		{ kind: 'report', watcher: 'split-e' },
		{ kind: 'report', watcher: 'split-f', views: [{ server: 'split-c', ok: true }] },
		{ kind: 'rotation', server: 'split-c' },
	];
	assert.deepEqual(verdictOn(rows, 'split-c'), { well: 1, unwell: 2, blind: 2 });
});

test('a server away needs two unwell votes; a server back needs none and one well', () => {
	assert.equal(verdictFits({ well: 0, unwell: 2 }, 'away'), true);
	assert.equal(verdictFits({ well: 1, unwell: 1 }, 'away'), false);
	assert.equal(verdictFits({ well: 2, unwell: 0 }, 'back'), true);
	assert.equal(verdictFits({ well: 1, unwell: 1 }, 'back'), false);
	assert.equal(verdictFits({ well: 0, unwell: 0 }, 'back'), false);
});

test('a watcher takes out the server that is away and no other, and never keeps it in', () => {
	const matrix = (/** @type {Record<string, string>} */ verdicts) => ({
		servers: Object.entries(verdicts).map(([server, verdict]) => ({ server, verdict })),
	});
	assert.equal(
		takesOutOnly(matrix({ 'split-a': 'well', 'split-b': 'unwell', 'split-c': 'unknown' }), 'split-b'),
		true,
	);
	// The servers that still work look unwell too, so the frozen one is kept in.
	assert.equal(takesOutOnly(matrix({ 'split-a': 'kept', 'split-b': 'kept', 'split-c': 'kept' }), 'split-b'), false);
	assert.equal(takesOutOnly(matrix({ 'split-a': 'well', 'split-b': 'kept' }), 'split-b'), false);
	assert.equal(takesOutOnly(matrix({ 'split-a': 'unwell', 'split-b': 'well' }), 'split-b'), false);
	assert.equal(takesOutOnly(matrix({ 'split-a': 'well' }), 'split-b'), false);
	assert.equal(takesOutOnly(null, 'split-b'), false);
});

test('a failed check names the part that is unwell, as the watchers heard it', () => {
	const heard = (/** @type {string} */ detail, ok = false) => ({ ok, detail });
	const matrix = {
		servers: [
			{
				server: 'split-a',
				verdict: 'unwell',
				views: { 'split-a': heard('api answered 503'), 'split-c': heard('api answered 503') },
			},
			{
				server: 'split-b',
				verdict: 'kept',
				views: { 'split-a': heard('shop did not answer'), 'split-c': heard('admin answered 502') },
			},
			// One watcher alone doesn't make a server unwell, so what it heard isn't said.
			{
				server: 'split-c',
				verdict: 'well',
				views: { 'split-a': heard('ready', true), 'split-c': heard('shop did not answer') },
			},
			{ server: 'split-d', verdict: 'unknown' },
		],
	};
	assert.equal(
		watcherSays('split-a', matrix),
		'split-a says split-a unwell (api answered 503), split-b kept (shop did not answer, admin answered 502), split-c well, split-d unknown',
	);
	assert.equal(watcherSays('split-c', null), 'split-c says nothing');
});
