import { indiaDay } from '@saha-textile/release-console-contracts';
import { describe, expect, it, vi } from 'vitest';

import { approvalsScreen, calendarScreen, madeByRestart, rollbackScreen } from './ship.js';

import type { ProductCtx } from './kit.js';

/**
 * Review R1 #10: a restart's job uses the environment for its approval, so GitHub records a deployment of the branch's
 * head. "Since the last release" and the release lists must not take that record for a release.
 */
const NOW = Date.now();
const iso = (ms: number) => new Date(ms).toISOString();
const DAY = indiaDay(NOW);
const LIVE = 'aaa1111111111111111111111111111111111111';
const HEAD = 'bbb2222222222222222222222222222222222222';
const restartRun = {
	id: 91,
	display_title: 'Restart production · worker-1 on app-1 · 0123456789ab · main',
	head_sha: HEAD,
	created_at: iso(NOW - 600_000),
	updated_at: iso(NOW - 300_000),
};
const deployRun = {
	id: 92,
	display_title: 'Deploy production · main',
	head_sha: HEAD,
	status: 'waiting',
	conclusion: null,
	name: 'Deploy',
	head_branch: 'main',
	head_commit: { message: 'feat: sarees' },
	created_at: iso(NOW - 120_000),
	updated_at: iso(NOW - 60_000),
	html_url: 'https://github.example.test/run/92',
};
const DEPLOYMENTS = [
	// The restart's own record: the branch's head, inside the restart run's time.
	{
		id: 501,
		environment: 'production',
		sha: HEAD,
		ref: 'main',
		created_at: iso(NOW - 500_000),
		creator: { login: 'o' },
	},
	// The live release, deployed earlier.
	{
		id: 502,
		environment: 'production',
		sha: LIVE,
		ref: 'main',
		created_at: iso(NOW - 86_400_000),
		creator: { login: 'o' },
	},
];
const WORLD: Array<[RegExp, unknown]> = [
	[/\/actions\/runs\?status=waiting/, { workflow_runs: [deployRun] }],
	[/\/actions\/runs\/92\/pending_deployments/, [{ environment: { id: 41, name: 'production' } }]],
	[/\/actions\/workflows\/deploy\.yml\/runs/, { workflow_runs: [restartRun, deployRun] }],
	[/\/deployments\/\d+\/statuses/, [{ state: 'success' }]],
	[/\/deployments/, DEPLOYMENTS],
	[
		/\/git\/matching-refs\/tags\/production-/,
		[
			{ ref: 'refs/tags/production-20261201-120000-0dd11111', object: { type: 'commit', sha: 'older' } },
			{ ref: 'refs/tags/production-20261206-120000-aaa11111', object: { type: 'commit', sha: LIVE } },
			// An annotated tag points at a tag object, not a commit: never a release.
			{ ref: 'refs/tags/production-20261207-120000-fff11111', object: { type: 'tag', sha: 'x' } },
		],
	],
	[/\/compare\//, { ahead_by: 3, commits: [], files: [{ filename: 'a.ts' }] }],
];
const asked: string[] = [];
let compareFails = false;
vi.stubGlobal(
	'fetch',
	vi.fn(async (url: string) => {
		asked.push(String(url));
		if (compareFails && String(url).includes('/compare/')) return new Response('{}', { status: 500 });
		const hit = WORLD.find(([re]) => re.test(String(url)));
		return new Response(JSON.stringify(hit?.[1] ?? { message: 'Not Found' }), { status: hit ? 200 : 404 });
	}),
);
let n = 0;
const ctx = (): ProductCtx =>
	({
		key: `restart-key-${++n}`,
		id: null,
		range: '24h',
		repository: 'owner/shop',
		repo: {
			id: 'shop',
			environments: [{ name: 'production', label: 'Production', cloudId: 'c1', branch: 'main' }],
		},
		localRequests: () => [],
		recent: () => [],
		recentAll: () => [],
		auditLog: () => [],
		envTags: () => ({}),
		writeKey: async () => 'write-key',
	}) as unknown as ProductCtx;

describe('R1 #10: a restart’s GitHub deployment record is never a release', () => {
	it('compares a waiting release with the last release tag, not with the restart’s record of the same commit', async () => {
		const card = JSON.stringify(await approvalsScreen.tabs['card']?.(ctx()));
		expect(asked.some((u) => u.includes(`/compare/${LIVE.slice(0, 40)}...${HEAD}`))).toBe(true);
		expect(asked.some((u) => u.includes(`/compare/${HEAD}...${HEAD}`))).toBe(false);
		expect(card).toContain('3 commits, 1 files');
		// A compare GitHub refuses leaves the counts at none.
		compareFails = true;
		expect(JSON.stringify(await approvalsScreen.tabs['card']?.(ctx()))).toContain('0 commits, 0 files');
		compareFails = false;
	});

	it('leaves the restart’s record out of the release history, Rollback’s list and the calendar', async () => {
		const history = JSON.stringify(await approvalsScreen.tabs['history']?.(ctx()));
		expect(history).toContain('"502"');
		expect(history).not.toContain('"501"');
		const choose = JSON.stringify(await rollbackScreen.tabs['choose']?.(ctx()));
		expect(choose).not.toContain('"501"');
		const month = JSON.stringify(await calendarScreen.tabs['month']?.(ctx()));
		expect(month).not.toContain(`${Number(DAY.slice(8))} ✓ 1 release`);
	});

	it('matches a record to a restart by its commit, its environment and the restart run’s time', () => {
		const d = DEPLOYMENTS[0] as Record<string, unknown>;
		expect(madeByRestart(d, restartRun)).toBe(true);
		expect(madeByRestart({ ...d, sha: LIVE }, restartRun)).toBe(false);
		expect(madeByRestart({ ...d, environment: 'staging' }, restartRun)).toBe(false);
		expect(madeByRestart({ ...d, created_at: iso(NOW - 900_000) }, restartRun)).toBe(false);
		expect(madeByRestart({ ...d, created_at: iso(NOW - 200_000) }, restartRun)).toBe(false);
		expect(madeByRestart(d, deployRun)).toBe(false);
	});
});
