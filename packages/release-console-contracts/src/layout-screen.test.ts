import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
	layoutServerKeysAnswerSchema,
	layoutServerKeysSchema,
	layoutServerNameSchema,
	layoutSshHostOf,
	LAYOUT_MOVE_ACTIONS,
	LAYOUT_MOVE_STEPS,
	layoutCopySchema,
	layoutDoneSchema,
	layoutDraftSchema,
	layoutMoveSchema,
	layoutPlanAnswerSchema,
	layoutSaveSchema,
	layoutStopSchema,
	layoutViewSchema,
} from './layout-screen.js';

/** The Mac helper's own answer (scripts/release-console/layout-screen.mjs): the console reads it with these schemas. */
const helper = (await import(join(process.cwd(), '../../scripts/release-console/layout-screen.mjs'))) as {
	layoutPlan: (body: unknown) => Promise<unknown>;
};
const GROUPED = readFileSync(join(process.cwd(), '../../docker/production/layouts/examples/grouped.yaml'), 'utf8');

describe('Run › Layout contracts', () => {
	it("read the Mac helper's plans of a file, today's arrangement and a broken file", async () => {
		const file = layoutPlanAnswerSchema.parse(
			await helper.layoutPlan({ environment: 'production', text: GROUPED, previous: { text: null } }),
		);
		expect(file.plan?.servers.map((s) => s.name)).toEqual(['web-1', 'app-1', 'db-1', 'saha-textile-production']);
		expect(file.firewall.find((f) => f.server === 'web-1')?.inbound[0]?.from).toEqual({ cloudflare: true });
		const today = layoutPlanAnswerSchema.parse(await helper.layoutPlan({ environment: 'staging', text: null }));
		expect(today.source).toBe('default');
		const broken = layoutPlanAnswerSchema.parse(
			await helper.layoutPlan({ environment: 'staging', text: 'version: 2\n' }),
		);
		expect(broken.problems).toEqual([
			'version must be 1.',
			'environment must be one of development, staging, production, tools.',
			'servers must name at least one server.',
		]);
	});

	it('take a whole view, and the writes with their device check', async () => {
		const plan = await helper.layoutPlan({ environment: 'production', text: null });
		const view = layoutViewSchema.parse({
			environment: 'production',
			label: 'Production',
			target: 'production',
			branch: 'main',
			live: null,
			plan,
			servers: [
				{
					name: 'saha-textile-production',
					droplet: false,
					privateIp: null,
					cpu: null,
					ram: null,
					diskFreeGb: null,
					running: [],
				},
			],
			dataGb: {},
			versions: { search: 'meilisearch v1.16.0' },
			moves: [
				{
					id: 1,
					url: 'https://github.com/o/r/actions/runs/1',
					action: 'move',
					part: 'redis',
					status: 'in_progress',
					conclusion: null,
					createdAt: '2026-12-07T02:14:00Z',
					waiting: false,
					from: 'db-1',
					to: 'db-2',
					steps: LAYOUT_MOVE_STEPS.map((s, i) => ({
						key: s.key,
						state: i < 2 ? 'done' : i === 2 ? 'now' : 'todo',
						words: '',
						at: null,
					})),
					failure: null,
				},
			],
			kept: [
				{
					part: 'search',
					from: 'db-1',
					to: 'db-2',
					movedAt: '2026-12-02T09:12:00Z',
					removableAt: '2026-12-09T09:12:00Z',
				},
			],
			scheduled: [{ part: 'redis', to: 'db-2', at: '2026-12-08T03:00:00Z' }],
			quiet: { label: 'Tue 03:00', at: '2026-12-08T03:00:00Z' },
		});
		expect(view.moves[0]?.steps).toHaveLength(7);
		// Older answers carry no health and no sizes: none is said.
		expect([view.shop, view.kept[0]?.sizeGb]).toEqual([null, null]);
		const healthy = layoutViewSchema.parse({ ...view, shop: { shop: true, checkout: false } });
		expect(healthy.shop).toEqual({ shop: true, checkout: false });
		expect(LAYOUT_MOVE_ACTIONS).toContain('undo-move');
		const layout = view.plan.layout;
		expect(layoutDraftSchema.parse({ layout }).layout).toEqual(layout);
		expect(layoutSaveSchema.safeParse({ pin: '12345', layout }).success).toBe(false);
		expect(layoutMoveSchema.parse({ pin: '135790', part: 'search', to: 'db-2', when: 'now' }).to).toBe('db-2');
		expect(layoutMoveSchema.safeParse({ pin: '135790', part: 'api', to: 'db-2', when: 'now' }).success).toBe(false);
		expect(layoutCopySchema.parse({ pin: '135790', part: 'mongo' }).part).toBe('mongo');
		expect(layoutStopSchema.safeParse({ pin: '135790', runId: 0 }).success).toBe(false);
		expect(layoutDoneSchema.parse({ message: 'Saved', url: null }).url).toBeNull();
	});

	it('names a layout server’s own SSH host and reads its keys’ answer', () => {
		expect(layoutSshHostOf('production', 'db-3', 'sahatextile.com')).toBe('ssh-production-db-3.sahatextile.com');
		expect(layoutServerNameSchema.safeParse('db-3').success).toBe(true);
		expect(layoutServerNameSchema.safeParse('DB 3').success).toBe(false);
		expect(layoutServerKeysSchema.safeParse({ pin: '135790' }).success).toBe(true);
		expect(
			layoutServerKeysAnswerSchema.parse({
				folder: '/servers/db-3',
				saved: ['SSH_HOST', 'SSH_KNOWN_HOSTS', 'DEPLOY_SSH_KEY'],
				sshHost: 'ssh-production-db-3.sahatextile.com',
				knownHosts: 'ssh-production-db-3.sahatextile.com ssh-ed25519 AAAA',
				deployPublicKey: 'ssh-ed25519 BBBB',
				hostPublicKey: 'ssh-ed25519 AAAA',
			}).saved,
		).toHaveLength(3);
	});
});
