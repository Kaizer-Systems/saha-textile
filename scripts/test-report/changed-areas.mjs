#!/usr/bin/env node
/**
 * Which test areas (areas.mjs) a change touches: CI's first job asks, and the other areas' jobs are skipped.
 *
 *   BASE=<commit the change starts from> node scripts/test-report/changed-areas.mjs
 *
 * Prints `areas=["shop",…]` for GITHUB_OUTPUT. Without a base it can read (a run started by hand, a new branch, a
 * base that was force-pushed away) every area runs: a test is skipped only when it is known to be untouched.
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { AREAS, changedAreas, ROOT } from './areas.mjs';

/** The files changed since `base`, or null when that can't be told. A renamed file counts at both its places. */
export function changedFiles(base, { root = ROOT, run = spawnSync } = {}) {
	if (!/^[0-9a-f]{40}$/.test(base ?? '') || /^0+$/.test(base)) return null;
	const out = run('git', ['diff', '--name-only', '--no-renames', '-z', base, 'HEAD'], {
		cwd: root,
		encoding: 'utf8',
		maxBuffer: 1024 * 1024 * 64,
	});
	return out.status === 0 ? out.stdout.split('\0').filter(Boolean) : null;
}

/** What the job's page says: each area, and whether its tests run. */
export function summary(files, areas) {
	const why = files ? `${files.length} changed file(s).` : 'What changed could not be told, so every area runs.';
	const rows = Object.entries(AREAS).map(
		([area, { title }]) => `| ${title} | ${areas.includes(area) ? 'Runs' : 'Skipped: its code did not change'} |`,
	);
	return ['### Test areas', '', why, '', '| Area | Tests |', '| --- | --- |', ...rows, ''].join('\n');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const files = changedFiles(process.env.BASE);
	const areas = files ? changedAreas(files) : Object.keys(AREAS);
	const said = summary(files, areas);
	console.error(said);
	if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${said}\n`);
	console.log(`areas=${JSON.stringify(areas)}`);
}
