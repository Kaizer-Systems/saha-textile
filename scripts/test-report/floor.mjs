#!/usr/bin/env node
/**
 * The second half of a test area's job in CI: is every line tested? `pnpm coverage -- --area=<area> --tests` before it
 * fails only when a test fails, so a red job says at once which of the two it is. Reads coverage/meta.json.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ROOT } from './areas.mjs';

/** The workspaces below the floor. One whose tests failed is named apart: its share says nothing yet. */
export function belowFloor({ workspaces }) {
	const names = Object.keys(workspaces);
	return {
		short: names.filter((name) => workspaces[name].passed && !workspaces[name].ok),
		failed: names.filter((name) => !workspaces[name].passed),
	};
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const file = join(ROOT, 'coverage/meta.json');
	if (!existsSync(file)) {
		console.error('No coverage/meta.json: the tests did not run to their end, so nothing was measured.');
		process.exit(1);
	}
	const meta = JSON.parse(readFileSync(file, 'utf8'));
	const { short, failed } = belowFloor(meta);
	if (failed.length) console.log(`Not judged, because tests failed: ${failed.join(', ')}.`);
	if (short.length) {
		console.error(
			`Below ${meta.floor}%: ${short.join(', ')}. The step before this one lists each file and its lines.`,
		);
		process.exit(1);
	}
	console.log(`Every workspace whose tests passed reaches ${meta.floor}%.`);
}
