import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { CONTAINER, resetCommand, resetPin } from './reset-pin.mjs';

test('makes the code in the console’s container, for the only account or the one named', () => {
	const runs = [];
	const run = (...args) => {
		runs.push(args);
		return { status: 0 };
	};
	assert.equal(resetPin([], { run }), 0);
	assert.equal(resetPin(['asha'], { run }), 0);
	assert.deepEqual(runs, [
		['docker', ['exec', CONTAINER, 'node', 'dist/reset-pin.js'], { stdio: 'inherit' }],
		['docker', ['exec', CONTAINER, 'node', 'dist/reset-pin.js', 'asha'], { stdio: 'inherit' }],
	]);
	assert.deepEqual(resetCommand(''), resetCommand(undefined));
});

test('says how to start the console when its container does not answer', () => {
	const lines = [];
	assert.equal(resetPin([], { run: () => ({ status: 1 }), say: (l) => lines.push(l) }), 1);
	assert.match(lines[0], /pnpm console:up/);
});

test('names the container the compose file starts', () => {
	assert.match(
		readFileSync('docker/release-console/compose.yaml', 'utf8'),
		new RegExp(`container_name: ${CONTAINER}\\n`),
	);
});
