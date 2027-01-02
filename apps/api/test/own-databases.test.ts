import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * The API's test files run side by side, and CI gives them all one MONGODB_DB_NAME. A file that worked in that database
 * would share it with its neighbours, and the first one to empty it would take the others' rows away. So every file that
 * opens a database names one of its own, whatever the variable says, and no two files name the same.
 */
describe('the databases of the API’s tests', () => {
	const opening = readdirSync(__dirname, { recursive: true, encoding: 'utf8' })
		.filter((file) => file.endsWith('.test.ts') && !file.endsWith('own-databases.test.ts'))
		.map((file) => ({
			file,
			code: readFileSync(join(__dirname, file), 'utf8').replace(/^\s*(?:\/\*|\*|\/\/).*$/gm, ''),
		}))
		.filter(({ code }) => /\b(?:connectMongo|bootOn|copiesOn)\(/.test(code))
		.map(({ file, code }) => ({
			file,
			code,
			// `saha_textile_…_test`, `saha_textile_it_…`, or a part of its own after the name it was given.
			names: [
				...new Set(code.match(/saha_textile_(?:it_[a-z0-9_]+|[a-z0-9_]+_test)\b|\$\{base\}_[a-z0-9_]+/g) ?? []),
			],
		}));

	it('are each file’s own, never the one the run names', () => {
		expect(opening.length).toBeGreaterThan(100);
		expect(opening.filter(({ names }) => !names.length).map(({ file }) => file)).toEqual([]);
		expect(
			opening.filter(({ code }) => /MONGODB_DB_NAME\s*\?\?=?\s*'saha/.test(code)).map(({ file }) => file),
		).toEqual([]);
	});

	it('are never two files’', () => {
		const taken = new Map<string, string[]>();
		for (const { file, names } of opening)
			for (const name of names) taken.set(name, [...(taken.get(name) ?? []), file]);
		expect([...taken].filter(([, files]) => files.length > 1)).toEqual([]);
	});
});
