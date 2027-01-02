/**
 * What a deploy takes as ready (bin/lib.sh, READY_ENOUGH): the API says itself which parts it needs, so a part that
 * reads "degraded" (search, or PayPal after a refused sign-in) never stops a release, and a needed one that is down does.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { ROOT } from './plan-layout.mjs';

const BIN = join(ROOT, 'docker/production/bin');
const all = { mongo: 'up', redis: 'up', search: 'up', paypal: 'up' };
/** Whether a release goes on when the API answers with these parts, asked the way the scripts ask. */
const goesOn = (parts) => {
	const dependencies = Object.entries(parts).map(([name, status]) => ({ name, status }));
	const run = spawnSync('bash', ['-c', `source "${join(BIN, 'lib.sh')}"\njq -e "$READY_ENOUGH" >/dev/null`], {
		encoding: 'utf8',
		input: JSON.stringify({ dependencies }),
	});
	assert.equal(run.stderr, '');
	return run.status === 0;
};

test('a release goes on when everything is up, or a part the API works without is not', () => {
	assert.equal(goesOn(all), true);
	assert.equal(goesOn({ ...all, search: 'degraded' }), true);
	assert.equal(goesOn({ ...all, paypal: 'degraded' }), true);
	assert.equal(goesOn({ ...all, search: 'degraded', paypal: 'degraded' }), true);
});

test('a release stops when a needed part is down, and when the answer names none', () => {
	assert.equal(goesOn({ ...all, mongo: 'down' }), false);
	assert.equal(goesOn({ ...all, redis: 'down', search: 'degraded' }), false);
	assert.equal(goesOn({}), false);
});

test('every script that asks uses that one test', () => {
	for (const name of ['deploy.sh', 'deploy-wave.sh', 'move-step.sh']) {
		const text = readFileSync(join(BIN, name), 'utf8');
		assert.match(text, /READY_ENOUGH/, name);
		assert.doesNotMatch(text, /select\(\.name [!=]= \\?"search/, name);
	}
});
