import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { failures } from './failures.mjs';

const fail = (at) => ` FAIL  src/one.spec.ts > case ${at}`;

describe('what a failed test run says', () => {
	it('names every failed test, each once and with the first error under it', () => {
		const output = Array.from({ length: 40 }, (_, at) => [fail(at), `AssertionError: ${at}`, ' ❯ src/one.ts:1:1']);
		const said = failures([...output, [fail(0), 'AssertionError: 0']].flat().join('\n')).split('\n');
		assert.equal(said.length, 80);
		assert.deepEqual(said.slice(-2), [fail(39), 'AssertionError: 39']);
	});

	it('leaves out what the app logs, and keeps twelve errors no failed test is named for', () => {
		const loose = Array.from({ length: 20 }, (_, at) => `Error: loose ${at}`);
		const said = failures(['[Nest] 1 ERROR Error: provoked', ...loose, fail(1), 'Error: why'].join('\n'));
		assert.deepEqual(said.split('\n'), [...loose.slice(0, 12), fail(1), 'Error: why']);
		assert.equal(failures('Tests  3 passed'), '');
	});
});
