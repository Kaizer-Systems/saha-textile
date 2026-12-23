import { describe, expect, it, vi } from 'vitest';

import { approvalsScreen, rollbackScreen } from './ship.js';

import type { ProductCtx } from './kit.js';

/**
 * Each environment's release tags are read on their own (`git/matching-refs/tags/<environment>-`), commit refs only,
 * as Live deploy and Run › Layout read them: a hundred staging tags never hide production's last release from
 * Approvals' "since the last release" or from Rollback's lists.
 */
const PROD = 'cccc333333333333333333333333333333333333';
const HEAD = 'dddd444444444444444444444444444444444444';
const ref = (name: string, sha: string) => ({ ref: `refs/tags/${name}`, object: { type: 'commit', sha } });
const STAGING = Array.from({ length: 100 }, (_, i) =>
	ref(`staging-20261201-${String(100000 + i)}-${'a'.repeat(8)}`, `s${i}`),
);
const asked: string[] = [];
const WORLD: Array<[RegExp, unknown]> = [
	[/\/git\/matching-refs\/tags\/staging-/, STAGING],
	[/\/git\/matching-refs\/tags\/production-/, [ref('production-20261130-120000-cccc3333', PROD)]],
	[/\/git\/matching-refs\/tags\/development-/, []],
	// The read every environment shared before: its first hundred are all staging's.
	[/\/tags\?per_page=100/, STAGING.map((t) => ({ name: t.ref.slice(10), commit: { sha: t.object.sha } }))],
	[
		/\/actions\/runs\?status=waiting/,
		{
			workflow_runs: [
				{
					id: 7,
					run_number: 12,
					name: 'Deploy',
					head_branch: 'main',
					head_sha: HEAD,
					status: 'waiting',
					head_commit: { message: 'feat: sarees' },
				},
			],
		},
	],
	[/\/actions\/runs\/7\/pending_deployments/, [{ environment: { id: 1, name: 'production' } }]],
	[/\/actions\/workflows\/deploy\.yml\/runs/, { workflow_runs: [] }],
	[/\/deployments/, []],
	[/\/compare\//, { ahead_by: 2, commits: [], files: [] }],
];
vi.stubGlobal(
	'fetch',
	vi.fn(async (url: string) => {
		asked.push(String(url));
		const hit = WORLD.find(([re]) => re.test(String(url)));
		return new Response(JSON.stringify(hit?.[1] ?? { message: 'Not Found' }), { status: hit ? 200 : 404 });
	}),
);
let n = 0;
const ctx = (): ProductCtx =>
	({
		key: `tags-key-${++n}`,
		id: null,
		range: '24h',
		repository: 'owner/shop',
		repo: { id: 'shop', environments: [{ name: 'production', label: 'Production', cloudId: 'c1' }] },
		recent: () => [],
		recentAll: () => [],
		envTags: () => ({}),
		writeKey: async () => 'write-key',
	}) as unknown as ProductCtx;

describe('release tags, read for each environment', () => {
	it('keep production’s last release in sight behind a hundred staging tags', async () => {
		await approvalsScreen.tabs['card']?.(ctx());
		expect(asked.some((u) => u.includes(`/compare/${PROD}...${HEAD}`))).toBe(true);
		expect(asked.some((u) => u.includes('/tags?per_page=100'))).toBe(false);
		const choose = JSON.stringify(await rollbackScreen.tabs['choose']?.(ctx()));
		expect(choose).toContain('production-20261130-120000-cccc3333');
		expect(choose).toContain('staging-20261201-100099-aaaaaaaa');
		const form = JSON.stringify(await rollbackScreen.tabs['confirm']?.(ctx()));
		expect(form).toContain('"value":"production-20261130-120000-cccc3333"');
	});
});
