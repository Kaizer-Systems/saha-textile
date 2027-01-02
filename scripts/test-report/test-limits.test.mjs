import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));

/** Every workspace whose tests run in Vitest, with the text of its settings file. */
const workspaces = ['packages', 'apps'].flatMap((group) =>
	readdirSync(join(ROOT, group))
		.map((name) => join(group, name))
		.filter((dir) => existsSync(join(ROOT, dir, 'package.json')))
		.filter((dir) =>
			JSON.parse(readFileSync(join(ROOT, dir, 'package.json'), 'utf8')).scripts?.test?.includes('vitest'),
		)
		.map((dir) => {
			const file = readdirSync(join(ROOT, dir)).find((name) => /^vite(st)?\.config\.m?ts$/.test(name));
			return { dir, settings: file ? readFileSync(join(ROOT, dir, file), 'utf8') : '' };
		}),
);

test('every workspace says how long one of its tests may take', () => {
	// Vitest's own five seconds stopped three sound tests on GitHub's slower machine in one evening, one job after another.
	assert.ok(workspaces.length > 20);
	assert.deepEqual(
		workspaces.filter(({ settings }) => !/testTimeout: \d/.test(settings)).map(({ dir }) => dir),
		[],
	);
});
