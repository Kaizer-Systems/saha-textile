import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { LayoutFile } from './layout.js';
import {
	SCALE_ENVIRONMENTS,
	SCALE_JOB,
	SCALE_WORKFLOW,
	SCALING_ACTIVITY_DAYS,
	SCALING_DEFAULTS,
	type ResolvedScaling,
	resolveScaling,
	reviewScaleSchema,
	roomFor,
	scaleQuerySchema,
	scaleRunTitle,
	scalingActivityViewSchema,
	scalingBlockOf,
	scalingViewSchema,
	standingOf,
	startScaleSchema,
} from './scaling.js';

/** The deploy's own reading of the scaling block (scripts/deploy/layout/scaling.mjs): the two must agree. */
const SCRIPTS = join(process.cwd(), '../../scripts/deploy/layout');
const deploy = (await import(join(SCRIPTS, 'scaling.mjs'))) as {
	SCALING_DEFAULTS: unknown;
	readScaling: (
		given: unknown,
		context: { environment: string; copies: Record<string, number> },
		problems: string[],
	) => unknown;
	orderScaling: (raw: Record<string, unknown>) => Record<string, unknown>;
};

const layout = (over: Partial<LayoutFile> = {}): LayoutFile => ({
	version: 1,
	environment: 'production',
	servers: { 'saha-textile-production': { region: 'blr1', size: 's-4vcpu-8gb', parts: ['shop', 'api'] } },
	...over,
});

describe('scaling in the console', () => {
	it('keeps the deploy’s defaults word for word', () => {
		expect(SCALING_DEFAULTS).toEqual(deploy.SCALING_DEFAULTS);
	});

	it('fills in the defaults as the deploy does, for every environment and any settings written', () => {
		const cases: LayoutFile[] = [
			layout(),
			layout({ environment: 'staging' }),
			layout({
				environment: 'tools',
				servers: { tools: { region: 'blr1', size: 's-1vcpu-1gb', parts: ['console'] } },
			}),
			layout({ copies: { shop: 3, admin: 2 } }),
			layout({
				copies: { api: 1 },
				scaling: {
					every: 15,
					parts: {
						shop: { mode: 'watch', max: 4, up: { p95Ms: 900 } },
						worker: { mode: 'on', max: 2, down: { forMin: 30 } },
					},
					guards: { spareMb: 400 },
					timing: { afterUpMin: 7 },
					quiet: { from: '00:30', zone: 'Asia/Kolkata' },
					noChange: { until: '04:00' },
					sale: { shopMin: 4 },
					alerts: { atMaxForMin: 20 },
				},
			}),
		];
		for (const c of cases) {
			const problems: string[] = [];
			const theirs = deploy.readScaling(
				c.scaling,
				{ environment: c.environment, copies: c.copies ?? {} },
				problems,
			);
			expect(problems).toEqual([]);
			expect(resolveScaling(c)).toEqual(theirs);
		}
	});

	it('writes only what differs, in the deploy’s own order, and reads back as it was', () => {
		const base = layout({ copies: { shop: 2 } });
		const wanted: ResolvedScaling = structuredClone(resolveScaling(base));
		expect(scalingBlockOf(wanted, base)).toBeUndefined();
		wanted.every = 20;
		wanted.parts.shop.mode = 'watch';
		wanted.parts.shop.max = 4;
		wanted.parts.shop.up.p95Ms = 1200;
		wanted.parts.api.down.copyCpuPct = 25;
		wanted.guards.spareMb = 350;
		wanted.timing.afterDownMin = 20;
		wanted.sale.beforeMin = 45;
		wanted.alerts.atMaxForMin = 12;
		wanted.quiet.upOverP95Ms = 2500;
		wanted.noChange.from = '02:30';
		const block = scalingBlockOf(wanted, base);
		expect(block).toEqual({
			every: 20,
			parts: { shop: { mode: 'watch', max: 4, up: { p95Ms: 1200 } }, api: { down: { copyCpuPct: 25 } } },
			guards: { spareMb: 350 },
			timing: { afterDownMin: 20 },
			sale: { beforeMin: 45 },
			alerts: { atMaxForMin: 12 },
			quiet: { upOverP95Ms: 2500 },
			noChange: { from: '02:30' },
		});
		expect(Object.keys(block as object)).toEqual(
			Object.keys(deploy.orderScaling(block as Record<string, unknown>)),
		);
		expect(resolveScaling({ ...base, scaling: block })).toEqual(wanted);
	});

	it('counts a part’s standing copies from the layout, else the defaults', () => {
		expect(standingOf(undefined, 'shop')).toBe(2);
		expect(standingOf({ shop: 3 }, 'shop')).toBe(3);
		expect(standingOf({}, 'worker')).toBe(1);
		expect(standingOf({}, 'edge')).toBe(1);
	});

	it('dims a number the server has no room for, with the figures', () => {
		const guards = { spareMb: 300, idleCores: 1 };
		const room = { freeMb: 3277, idleCores: 1.9 };
		expect(roomFor(2, 2, 768, room, guards)).toBeNull();
		expect(roomFor(1, 2, 768, room, guards)).toBeNull();
		expect(roomFor(3, 2, 768, room, guards)).toBeNull();
		expect(roomFor(4, 2, 768, room, guards)).toBe('Not enough room: 2 more copies need 2 idle cores');
		expect(roomFor(2, 1, 1536, { freeMb: 3277, idleCores: 4 }, guards)).toBeNull();
		expect(roomFor(4, 1, 1536, { freeMb: 3277, idleCores: 4 }, guards)).toBe(
			'Not enough room: 3 more copies need 5.4 GB free',
		);
		expect(roomFor(2, 1, 4096, { freeMb: 3277, idleCores: 4 }, guards)).toBe(
			'Not enough room: one more copy needs 4.3 GB free',
		);
		expect(roomFor(2, 1, 768, { freeMb: 3277, idleCores: 0.4 }, guards)).toBe(
			'Not enough room: one more copy needs 1 idle core',
		);
		// Nothing measured: nothing refused.
		expect(roomFor(4, 1, null, { freeMb: null, idleCores: null }, guards)).toBeNull();
	});

	it('names the Scale workflow and its runs, and reads the requests', () => {
		expect([SCALE_WORKFLOW, SCALE_JOB, SCALING_ACTIVITY_DAYS]).toEqual(['scale.yml', 'Scale on', 90]);
		expect(SCALE_ENVIRONMENTS).toEqual(['production', 'staging', 'development']);
		expect(scaleRunTitle('production', 'shop', 3, 'abcdef012345')).toBe(
			'Scale production · shop → 3 · request abcdef012345 · ',
		);
		const start = {
			pin: '135790',
			server: 'saha-textile-production',
			part: 'shop',
			copies: 3,
			why: ' Sale evening ',
		};
		expect(startScaleSchema.parse(start).why).toBe('Sale evening');
		expect(startScaleSchema.safeParse({ ...start, why: 'no\nnewlines' }).success).toBe(false);
		expect(startScaleSchema.safeParse({ ...start, part: 'mongo' }).success).toBe(false);
		expect(startScaleSchema.safeParse({ ...start, copies: 5 }).success).toBe(false);
		expect(
			scaleQuerySchema.parse({ server: 'app-1', part: 'api', copies: '2', request: 'abcdef012345' }).copies,
		).toBe(2);
		expect(reviewScaleSchema.parse({ ...start, runId: 7, approve: true, request: 'abcdef012345' }).runId).toBe(7);
	});

	it('reads the Settings view and the Activity rows', () => {
		const view = scalingViewSchema.parse({
			environment: 'production',
			source: 'default',
			branch: 'main',
			file: 'docker/production/layouts/production.yaml',
			layout: layout(),
			problems: [],
		});
		expect(view.layout?.environment).toBe('production');
		const row = {
			at: '2026-12-16T14:38:00.000Z',
			kind: 'watch',
			part: 'shop',
			change: 'would 2 → 3',
			why: 'p95 1,240 ms for 2 min',
			by: 'scaler',
			result: { text: 'watch only', tone: 'c' },
			url: null,
		};
		expect(scalingActivityViewSchema.parse({ rows: [row] }).rows[0]?.change).toBe('would 2 → 3');
		expect(scalingActivityViewSchema.safeParse({ rows: [{ ...row, kind: 'other' }] }).success).toBe(false);
	});
});
