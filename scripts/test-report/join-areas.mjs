#!/usr/bin/env node
/**
 * CI's last test job, "Tests at 100% coverage": puts the areas' reports together again as one `coverage` folder, which the
 * Release Console's Coverage screen reads for a commit, and answers for all of them.
 *
 *   NEEDS='<the needs context as JSON>' node scripts/test-report/join-areas.mjs <folder of the areas' reports> <coverage>
 *
 * An area that was skipped leaves its workspaces out of the reports; the screen shows their files without figures.
 */
import { appendFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { AREAS } from './areas.mjs';

/** One description of the run from the areas' own: the same commit and run, every workspace, the last one's time. */
export function joinedMeta(metas) {
	const [first] = metas;
	if (!first) return null;
	return {
		...first,
		finishedAt: metas
			.map(({ finishedAt }) => finishedAt)
			.sort()
			.at(-1),
		workspaces: Object.assign({}, ...metas.map(({ workspaces }) => workspaces)),
	};
}

/** Copies each area's reports into `to` and writes the joined description; returns the areas' folders found. */
export function joinReports(from, to) {
	const folders = existsSync(from) ? readdirSync(from).sort() : [];
	const metas = [];
	for (const folder of folders) {
		const meta = join(from, folder, 'meta.json');
		if (!existsSync(meta)) continue;
		metas.push(JSON.parse(readFileSync(meta, 'utf8')));
		cpSync(join(from, folder), to, { recursive: true });
	}
	const meta = joinedMeta(metas);
	if (meta) {
		mkdirSync(to, { recursive: true });
		writeFileSync(join(to, 'meta.json'), JSON.stringify(meta, null, '\t'));
	}
	return folders;
}

const SAID = {
	success: 'Passed',
	skipped: 'Skipped: its code did not change',
	failure: 'Failed',
	cancelled: 'Stopped',
};

/** The table of the areas, and whether every one of them passed or was rightly skipped. */
export function verdict(needs) {
	const { changed } = needs;
	const areas = Object.values(AREAS).map(({ title, job }) => ({ title, result: needs[job]?.result ?? 'missing' }));
	// Without the first job's answer every area is skipped, which proves nothing.
	const ok = changed?.result === 'success' && areas.every(({ result }) => ['success', 'skipped'].includes(result));
	const rows = areas.map(({ title, result }) => `| ${title} | ${SAID[result] ?? result} |`);
	const told = changed?.result === 'success' ? [] : ['What changed could not be told, so no area ran.', ''];
	return {
		ok,
		text: ['### Tests at 100% coverage', '', ...told, '| Area | Result |', '| --- | --- |', ...rows, ''].join('\n'),
	};
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const [from, to] = process.argv.slice(2);
	joinReports(from, to);
	const { ok, text } = verdict(JSON.parse(process.env.NEEDS));
	console.log(text);
	if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
	process.exit(ok ? 0 : 1);
}
