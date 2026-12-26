import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, test } from 'node:test';

import { LIST, PAGE, main, problemsOf, stepsIn } from './check-release-steps.mjs';

const listOf = (...ids) =>
	[
		"import { one } from '../migrations/one';",
		"const OTHER = [{ id: '9999-not-a-step' }];",
		'export const DATA_MIGRATIONS: readonly DataMigration[] = [',
		...ids.map((id) => `\t{ id: '${id}', description: 'like 0777-this', half: 'expand', up: () => one() },`),
		'];',
	].join('\n');
const pageOf = (...ids) => ['# Release steps', ...ids.map((id) => `| \`${id}\` | What it does |`)].join('\n');

describe('the data migrations’ list', () => {
	test('reads the steps in the order listed, and nothing beside the list', () => {
		assert.deepEqual(stepsIn(listOf('0001-one', '0002-two')), [
			{ id: '0001-one', line: 4 },
			{ id: '0002-two', line: 5 },
		]);
		assert.equal(stepsIn('export const OTHER = [];'), null);
		assert.equal(stepsIn('export const DATA_MIGRATIONS = load();'), null);
	});

	test('passes a list in id order, gaps allowed, with every step on the page', () => {
		assert.deepEqual(
			problemsOf(listOf('0001-one', '0002-two', '0005-five'), pageOf('0005-five', '0001-one', '0002-two')),
			[],
		);
	});

	test('names a step out of order by the higher one before it, once', () => {
		const ids = ['0001-one', '0004-four', '0002-two', '0003-three', '0005-five'];
		assert.deepEqual(problemsOf(listOf(...ids), pageOf(...ids)), [
			`${LIST}:6: 0002-two is listed after 0004-four; the list goes in id order`,
			`${LIST}:7: 0003-three is listed after 0004-four; the list goes in id order`,
		]);
	});

	test('refuses an id listed twice and a number given to two steps', () => {
		assert.deepEqual(problemsOf(listOf('0001-one', '0001-one'), pageOf('0001-one')), [
			`${LIST}:5: 0001-one is listed twice`,
		]);
		assert.deepEqual(problemsOf(listOf('0001-one', '0001-uno'), pageOf('0001-one', '0001-uno')), [
			`${LIST}:5: 0001-uno has the number of 0001-one; give it a free one`,
		]);
	});

	test('refuses an id of another form, one not written out, and a list it cannot find', () => {
		assert.match(problemsOf(listOf('0001-One'), '')[0], /must look like 0001-short-name/);
		const spread = "export const DATA_MIGRATIONS = [...more, { id: NAME }, { id: '0001-one' }];";
		assert.deepEqual(problemsOf(spread, pageOf('0001-one')), [
			`${LIST}:1: a step without its id written out as text`,
			`${LIST}:1: a step without its id written out as text`,
		]);
		assert.deepEqual(problemsOf('export const DATA_MIGRATIONS = [];', ''), [
			`${LIST}: no DATA_MIGRATIONS list with steps in it was found`,
		]);
	});

	test('names a step the page leaves out, and a step only the page knows', () => {
		assert.deepEqual(problemsOf(listOf('0001-one', '0002-two'), pageOf('0001-one', '0003-gone')), [
			`${PAGE}: does not name 0002-two; add its row, in id order, with what the step does`,
			`${PAGE}: names 0003-gone, which the list does not hold`,
		]);
	});

	test('reads both files from the repository and answers for the command line', () => {
		const root = mkdtempSync(join(tmpdir(), 'release-steps-'));
		const write = (path, text) => {
			mkdirSync(dirname(join(root, path)), { recursive: true });
			writeFileSync(join(root, path), text);
		};
		const said = [];
		const out = { log: (line) => said.push(line), error: (line) => said.push(line) };
		try {
			write(LIST, listOf('0001-one'));
			write(PAGE, pageOf('0001-one'));
			assert.equal(main(root, out), 0);
			write(PAGE, pageOf());
			assert.equal(main(root, out), 1);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
		assert.match(said[0], /OK \(1 data migrations in id order/);
		assert.match(said.at(-1), /1 problem\(s\)/);
	});
});
