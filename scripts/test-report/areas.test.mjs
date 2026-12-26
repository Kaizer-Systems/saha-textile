import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, normalize } from 'node:path';
import { after, describe, it } from 'node:test';

import { areaCode, AREAS, changedAreas, covers, ROOT, SETUP, workspacePackages, WORKSPACES } from './areas.mjs';
import { changedFiles, summary } from './changed-areas.mjs';
import { belowFloor } from './floor.mjs';
import { joinedMeta, joinReports, verdict } from './join-areas.mjs';

const packages = workspacePackages();
const tracked = spawnSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1024 * 1024 * 64 })
	.stdout.split('\n')
	.filter(Boolean);

/** Every committed file, and every folder (ending in `/`) that holds one. */
const known = new Set(tracked);
for (const file of tracked)
	for (let folder = dirname(file); folder !== '.'; folder = dirname(folder)) known.add(`${folder}/`);

describe('the test areas', () => {
	it('measure every workspace once', () => {
		const measured = Object.values(AREAS).flatMap(({ workspaces }) => workspaces);
		assert.deepEqual([...measured].sort(), Object.keys(WORKSPACES).sort());
	});

	it('name only files and folders that exist', () => {
		for (const path of [...SETUP, ...Object.values(AREAS).flatMap(({ reads }) => reads)])
			assert.ok(existsSync(join(ROOT, path)), `${path} does not exist`);
	});

	it('have a job each in ci.yml, which the last job waits for', () => {
		const ci = readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8');
		for (const [area, { job }] of Object.entries(AREAS)) {
			const own = ci.split(`\n  ${job}:\n`)[1]?.split(/\n {2}[a-z][\w-]*:\n/)[0] ?? '';
			assert.ok(
				own.includes(`contains(fromJSON(needs.changed.outputs.areas), '${area}')`),
				`${job} asks for ${area}`,
			);
			assert.ok(own.includes(`\n          area: ${area}\n`), `${job} runs ${area}`);
		}
		const needs = /name: Tests at 100% coverage\n\s+needs: \[(.*)\]/.exec(ci)?.[1].split(', ');
		assert.deepEqual(needs, ['changed', ...Object.values(AREAS).map(({ job }) => job)]);
	});

	// A path written from the file itself (`../../…`), or joined to the repository's root.
	const NAMED = [/['"`]((?:\.\.\/)+[\w./@-]*)['"`]/g, /\b(?:ROOT|root|repositoryRoot)\s*,\s*['"`]([\w./@-]+)['"`]/g];
	it('list every file elsewhere that their code or tests read', () => {
		const missing = [];
		for (const area of Object.keys(AREAS)) {
			const own = AREAS[area].workspaces.map((name) => `${WORKSPACES[name].dir}/`);
			const code = [...areaCode(area, packages), ...SETUP];
			for (const file of tracked) {
				if (!covers(own, file) || !/\.(ts|mts|mjs|js)$/.test(file) || file.includes('/public/')) continue;
				if (!existsSync(join(ROOT, file))) continue;
				const text = readFileSync(join(ROOT, file), 'utf8');
				for (const [index, pattern] of NAMED.entries()) {
					for (const [, path] of text.matchAll(pattern)) {
						const named = normalize(index ? path : join(dirname(file), path)).replace(/\/$/, '');
						const at = [named, `${named}.ts`, `${named}.mjs`, `${named}.js`, `${named}/`].find((one) =>
							known.has(one),
						);
						// `apps` or `packages` alone is a folder a test walks through, never a file it reads.
						if (!at || !named.includes('/')) continue;
						if (!covers(code, at)) missing.push(`${area}: ${file} reads ${at}`);
					}
				}
			}
		}
		assert.deepEqual(missing, []);
	});
});

describe('the areas a change touches', () => {
	const touched = (...files) => changedAreas(files, packages);

	it('are the ones whose own code changed', () => {
		assert.deepEqual(touched('apps/storefront/src/app/pages/index.page.ts'), ['shop']);
		assert.deepEqual(touched('apps/admin/src/app/app.ts', 'apps/release-console/src/main.ts'), [
			'admin',
			'console',
		]);
		assert.deepEqual(touched('apps/portal-service/src/server.ts'), ['shared']);
	});

	it('are also those built from a shared package that changed', () => {
		assert.deepEqual(touched('packages/adapters-db-mongo/src/index.ts'), ['api', 'database']);
		assert.deepEqual(touched('packages/core-domain/src/index.ts'), ['shop', 'admin', 'api', 'database', 'shared']);
		assert.deepEqual(touched('packages/release-console-contracts/src/index.ts'), ['console', 'shared']);
	});

	it('are also those whose tests read a changed file elsewhere', () => {
		assert.deepEqual(touched('scripts/test-support/race.mjs'), ['api', 'database']);
		assert.deepEqual(touched('packages/core-domain/src/days/days.ts'), Object.keys(AREAS));
	});

	it('are all of them for the shared set-up, and none for pages, browser tests or a folder of a like name', () => {
		for (const file of ['pnpm-lock.yaml', '.github/workflows/ci.yml', 'scripts/test-report/areas.mjs'])
			assert.deepEqual(touched(file), Object.keys(AREAS), file);
		assert.deepEqual(touched('docs/backend/overview.mdx', 'e2e/cart.spec.ts', 'apps/admin-old/readme.md'), []);
	});

	it('follow what a package asks for, however far', () => {
		const made = new Map([
			['a', { dir: 'apps/storefront', uses: ['b'] }],
			['b', { dir: 'packages/b', uses: ['c', 'a', 'gone'] }],
			['c', { dir: 'packages/c', uses: [] }],
		]);
		assert.deepEqual(areaCode('shop', made), [
			'apps/storefront/',
			'packages/b/',
			'packages/c/',
			...AREAS.shop.reads,
		]);
		assert.deepEqual(areaCode('admin', made), ['apps/admin/']);
	});
});

describe('what changed', () => {
	const base = 'a'.repeat(40);

	it('is asked of git from the base, a renamed file at both its places', () => {
		const asked = [];
		const run = (...call) => (asked.push(call), { status: 0, stdout: 'a.ts\0dir/b c.ts\0' });
		assert.deepEqual(changedFiles(base, { root: '/repo', run }), ['a.ts', 'dir/b c.ts']);
		assert.deepEqual(asked[0].slice(0, 2), ['git', ['diff', '--name-only', '--no-renames', '-z', base, 'HEAD']]);
		assert.equal(asked[0][2].cwd, '/repo');
	});

	it('is unknown without a base git can read', () => {
		const never = () => assert.fail('git was asked');
		for (const none of [undefined, '', '0'.repeat(40), 'main; rm'])
			assert.equal(changedFiles(none, { run: never }), null);
		assert.equal(changedFiles(base, { run: () => ({ status: 128, stdout: '' }) }), null);
	});

	it('is told area by area', () => {
		const said = summary(['a.ts'], ['shop']);
		assert.match(said, /1 changed file\(s\)/);
		assert.match(said, /\| Shop \| Runs \|/);
		assert.match(said, /\| Admin \| Skipped: its code did not change \|/);
		assert.match(summary(null, Object.keys(AREAS)), /could not be told, so every area runs/);
	});

	it('runs every area when the base is unknown', () => {
		const out = spawnSync(process.execPath, [join(ROOT, 'scripts/test-report/changed-areas.mjs')], {
			encoding: 'utf8',
			env: { PATH: process.env.PATH },
		});
		assert.equal(out.stdout, `areas=${JSON.stringify(Object.keys(AREAS))}\n`);
	});
});

describe('the floor', () => {
	it('names the short workspaces, and apart from them those whose tests failed', () => {
		const workspaces = {
			full: { passed: true, ok: true },
			short: { passed: true, ok: false },
			red: { passed: false, ok: false },
		};
		assert.deepEqual(belowFloor({ workspaces }), { short: ['short'], failed: ['red'] });
	});
});

describe('the areas put together', () => {
	const folder = mkdtempSync(join(tmpdir(), 'coverage-areas-'));
	after(() => rmSync(folder, { recursive: true, force: true }));
	const meta = (finishedAt, workspaces) => ({ sha: 'abc', runId: '9', floor: 100, finishedAt, workspaces });

	it('are one folder with one description, named by the last area to end', () => {
		const from = join(folder, 'areas');
		const put = (area, said, workspace) => {
			mkdirSync(join(from, area, workspace), { recursive: true });
			writeFileSync(join(from, area, 'meta.json'), JSON.stringify(said));
			writeFileSync(join(from, area, workspace, 'tests.json'), `"${workspace}"`);
		};
		put('coverage-shop', meta('2026-12-26T05:20:00.000Z', { storefront: { ok: true } }), 'storefront');
		put('coverage-admin', meta('2026-12-26T05:30:00.000Z', { admin: { ok: false } }), 'admin');
		mkdirSync(join(from, 'coverage-empty'));
		const to = join(folder, 'coverage');
		assert.deepEqual(joinReports(from, to), ['coverage-admin', 'coverage-empty', 'coverage-shop']);
		assert.deepEqual(
			JSON.parse(readFileSync(join(to, 'meta.json'), 'utf8')),
			meta('2026-12-26T05:30:00.000Z', { admin: { ok: false }, storefront: { ok: true } }),
		);
		for (const workspace of ['admin', 'storefront'])
			assert.equal(readFileSync(join(to, workspace, 'tests.json'), 'utf8'), `"${workspace}"`);
	});

	it('are nothing when every area was skipped', () => {
		assert.deepEqual(joinReports(join(folder, 'none'), join(folder, 'nothing')), []);
		assert.equal(existsSync(join(folder, 'nothing')), false);
		assert.equal(joinedMeta([]), null);
	});

	const needs = (results) => ({
		changed: { result: 'success' },
		...Object.fromEntries(Object.values(AREAS).map(({ job }) => [job, { result: results[job] ?? 'success' }])),
	});

	it('pass when each passed or did not change, and fail with any that did not end well', () => {
		assert.equal(verdict(needs({})).ok, true);
		const skipped = verdict(needs({ 'test-shop': 'skipped' }));
		assert.equal(skipped.ok, true);
		assert.match(skipped.text, /\| Shop \| Skipped: its code did not change \|/);
		for (const result of ['failure', 'cancelled']) assert.equal(verdict(needs({ 'test-api': result })).ok, false);
		const { 'test-admin': _gone, ...without } = needs({});
		assert.equal(verdict(without).ok, false);
	});

	it('never pass when the first job could not say what changed', () => {
		const all = Object.fromEntries(Object.values(AREAS).map(({ job }) => [job, 'skipped']));
		const said = verdict({ ...needs(all), changed: { result: 'failure' } });
		assert.equal(said.ok, false);
		assert.match(said.text, /What changed could not be told/);
	});
});
