import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
	LAYOUT_CHECKS,
	LAYOUT_COPY_COUNTS,
	LAYOUT_DATA_PARTS,
	LAYOUT_DEFAULT_COPIES,
	LAYOUT_PARTS,
	LAYOUT_PORTS,
	LAYOUT_SCALED_PARTS,
	LAYOUT_SCALING_EVERY_RANGE,
	LAYOUT_SCALING_GROUP_RANGES,
	LAYOUT_SCALING_LINE_RANGES,
	LAYOUT_SCALING_MODES,
	LAYOUT_SCALING_PRESETS,
	LAYOUT_TOOL_PARTS,
	isTimeZone,
	layoutFileSchema,
	layoutPlanSchema,
	layoutLinkPartSchema,
	layoutPartSchema,
} from './layout.js';
import { layoutPlanAnswerSchema } from './layout-screen.js';

/** The deploy's own reader (scripts/deploy/layout/), plain Node with no package: the rules must agree. */
const SCRIPTS = join(process.cwd(), '../../scripts/deploy/layout');
type Validated = { layout: unknown; problems: string[] };
const yaml = (await import(join(SCRIPTS, 'yaml.mjs'))) as { parseYaml: (text: string) => unknown };
const reader = (await import(join(SCRIPTS, 'layout.mjs'))) as {
	validateLayout: (raw: unknown, expect?: { environment?: string }) => Validated;
	defaultLayout: (environment: string) => unknown;
};
const parts = (await import(join(SCRIPTS, 'parts.mjs'))) as {
	PLACEABLE: string[];
	PARTS: Record<string, { port: number | null; copies: { counts: number[]; apart?: string; fixed?: string } }>;
	DATA_PARTS: string[];
	TOOL_PARTS: string[];
	DEFAULT_COPIES: Record<string, number>;
};
const scaling = (await import(join(SCRIPTS, 'scaling.mjs'))) as {
	SCALED_PARTS: string[];
	MODES: string[];
	SCALING_LINE_RANGES: Record<string, number[]>;
	SCALING_GROUP_RANGES: Record<string, Record<string, number[]>>;
	SCALING_EVERY_RANGE: number[];
	SCALING_BY_ENVIRONMENT: Record<string, unknown>;
};
/** The console's own reader of the deploy's layout code (scripts/release-console/layout-screen.mjs). */
const screen = (await import(join(process.cwd(), '../../scripts/release-console/layout-screen.mjs'))) as {
	layoutPlan: (raw: unknown, io?: unknown) => Promise<unknown>;
};
const checks = (await import(join(SCRIPTS, 'checks-list.mjs'))) as { CHECKS: Record<string, { level: string }> };
const plans = (await import(join(SCRIPTS, 'plan.mjs'))) as {
	buildPlan: (layout: unknown, context?: { previous?: unknown }) => unknown;
};

const EXAMPLES = join(process.cwd(), '../../docker/production/layouts/examples');

/** Valid and broken layouts, each judged by both readers. */
const CASES: Record<string, unknown> = {
	grouped: yaml.parseYaml(readFileSync(join(EXAMPLES, 'grouped.yaml'), 'utf8')),
	'no copies or accepted': {
		version: 1,
		environment: 'staging',
		servers: { 'web-1': { region: 'blr1', size: 's-2vcpu-4gb', parts: ['shop'] } },
	},
	'edge listed': {
		version: 1,
		environment: 'staging',
		servers: { 'web-1': { region: 'blr1', size: 's-2vcpu-4gb', parts: ['shop', 'edge'] } },
	},
	'part twice on one server': {
		version: 1,
		environment: 'staging',
		servers: { 'web-1': { region: 'blr1', size: 's-2vcpu-4gb', parts: ['shop', 'shop'] } },
	},
	'unknown key': {
		version: 1,
		environment: 'staging',
		servers: { 'web-1': { region: 'blr1', size: 's-2vcpu-4gb', parts: ['shop'], ip: '10.0.0.1' } },
	},
	'bad server name': {
		version: 1,
		environment: 'staging',
		servers: { Web_1: { region: 'blr1', size: 's-2vcpu-4gb', parts: ['shop'] } },
	},
	'shop part in tools': {
		version: 1,
		environment: 'tools',
		servers: { 'tools-1': { region: 'blr1', size: 's-1vcpu-2gb', parts: ['portal', 'api'] } },
	},
	'three copies': {
		version: 1,
		environment: 'production',
		servers: { 'web-1': { region: 'blr1', size: 's-2vcpu-4gb', parts: ['shop'] } },
		copies: { api: 3 },
	},
	'five copies': {
		version: 1,
		environment: 'production',
		servers: { 'web-1': { region: 'blr1', size: 's-2vcpu-4gb', parts: ['shop'] } },
		copies: { api: 5 },
	},
	'stop accepted': {
		version: 1,
		environment: 'production',
		servers: { 'web-1': { region: 'blr1', size: 's-2vcpu-4gb', parts: ['shop'] } },
		accepted: [{ check: 'part-missing', by: 'owner', date: '2026-12-06', reason: 'testing', warning: 'x' }],
	},
	'accepted twice': {
		version: 1,
		environment: 'production',
		servers: { 'web-1': { region: 'blr1', size: 's-2vcpu-4gb', parts: ['shop'] } },
		accepted: [
			{ check: 'copies-one', by: 'owner', date: '2026-12-06', reason: 'testing', warning: 'x' },
			{ check: 'copies-one', by: 'owner', date: '2026-12-07', reason: 'testing again', warning: 'x' },
		],
	},
	'blank reason': {
		version: 1,
		environment: 'production',
		servers: { 'web-1': { region: 'blr1', size: 's-2vcpu-4gb', parts: ['shop'] } },
		accepted: [{ check: 'copies-one', by: 'owner', date: '2026-12-06', reason: '  ', warning: 'x' }],
	},
	'blank by': {
		version: 1,
		environment: 'production',
		servers: { 'web-1': { region: 'blr1', size: 's-2vcpu-4gb', parts: ['shop'] } },
		accepted: [{ check: 'copies-one', by: ' ', date: '2026-12-06', reason: 'testing', warning: 'x' }],
	},
	'no servers': { version: 1, environment: 'production', servers: {} },
	'copies for every part': {
		version: 1,
		environment: 'production',
		servers: { 'web-1': { region: 'blr1', size: 's-2vcpu-4gb', parts: ['shop'] } },
		copies: { api: 2, shop: 2, admin: 2, worker: 3, mongo: 1, redis: 1, search: 1, portal: 1, console: 1 },
	},
	'three database members': {
		version: 1,
		environment: 'production',
		servers: { 'web-1': { region: 'blr1', size: 's-2vcpu-4gb', parts: ['shop'] } },
		copies: { mongo: 3 },
	},
	'a member that never leads': {
		version: 1,
		environment: 'production',
		servers: {
			'db-1': { region: 'blr1', size: 's-2vcpu-4gb', parts: ['mongo', 'shop'] },
			'db-2': { region: 'blr1', size: 's-2vcpu-4gb', parts: ['mongo'] },
			'db-3': { region: 'blr1', size: 's-1vcpu-2gb', parts: ['mongo'], neverLeads: true },
		},
		copies: { mongo: 3 },
	},
	'never leads written as a word': {
		version: 1,
		environment: 'production',
		servers: { 'db-1': { region: 'blr1', size: 's-2vcpu-4gb', parts: ['mongo'], neverLeads: 'yes' } },
	},
	'two consoles': {
		version: 1,
		environment: 'production',
		servers: { 'web-1': { region: 'blr1', size: 's-2vcpu-4gb', parts: ['shop'] } },
		copies: { console: 2 },
	},
	'edge copies': {
		version: 1,
		environment: 'production',
		servers: { 'web-1': { region: 'blr1', size: 's-2vcpu-4gb', parts: ['shop'] } },
		copies: { edge: 1 },
	},
	'scaling written': {
		version: 1,
		environment: 'production',
		servers: { 'web-1': { region: 'blr1', size: 's-2vcpu-4gb', parts: ['shop'] } },
		scaling: {
			every: 60,
			parts: { shop: { mode: 'watch', max: 3, up: { p95Ms: 900 } }, worker: { mode: 'off', min: 1, max: 2 } },
			guards: { spareMb: 400 },
			timing: { afterUpMin: 10 },
			sale: { shopMin: 4 },
			alerts: { atMaxForMin: 20 },
			quiet: { from: '00:30', until: '06:00', zone: 'UTC', upOverP95Ms: 2500 },
			noChange: { from: '02:00', until: '03:30' },
		},
	},
	'scaling a part that does not scale': {
		version: 1,
		environment: 'production',
		servers: { 'web-1': { region: 'blr1', size: 's-2vcpu-4gb', parts: ['shop'] } },
		scaling: { parts: { mongo: { max: 3 } } },
	},
	'scaling below the layout count': {
		version: 1,
		environment: 'staging',
		servers: { 'web-1': { region: 'blr1', size: 's-2vcpu-4gb', parts: ['shop'] } },
		scaling: { parts: { shop: { min: 1 } } },
	},
	'scaling maximum below its minimum': {
		version: 1,
		environment: 'tools',
		servers: { 'tools-1': { region: 'blr1', size: 's-1vcpu-1gb', parts: ['portal'] } },
		scaling: { parts: { admin: { min: 2, max: 1 } } },
		copies: { admin: 2 },
	},
	'scaling an unknown zone': {
		version: 1,
		environment: 'production',
		servers: { 'web-1': { region: 'blr1', size: 's-2vcpu-4gb', parts: ['shop'] } },
		scaling: { quiet: { zone: 'Mars/Base' } },
	},
	'scaling a bad time': {
		version: 1,
		environment: 'production',
		servers: { 'web-1': { region: 'blr1', size: 's-2vcpu-4gb', parts: ['shop'] } },
		scaling: { noChange: { from: '24:00' } },
	},
	'scaling a line out of range': {
		version: 1,
		environment: 'production',
		servers: { 'web-1': { region: 'blr1', size: 's-2vcpu-4gb', parts: ['shop'] } },
		scaling: { parts: { api: { down: { copyCpuPct: 101 } } } },
	},
	'scaling an unknown setting': {
		version: 1,
		environment: 'production',
		servers: { 'web-1': { region: 'blr1', size: 's-2vcpu-4gb', parts: ['shop'] } },
		scaling: { speed: 1 },
	},
	'version 2': {
		version: 2,
		environment: 'production',
		servers: { 'web-1': { region: 'blr1', size: 's-2vcpu-4gb', parts: ['shop'] } },
	},
};

describe('layouts', () => {
	it('keeps every part’s copies and every scaling setting the deploy keeps, with the same ranges', () => {
		for (const part of LAYOUT_PARTS) {
			const rule = parts.PARTS[part].copies;
			expect([...LAYOUT_COPY_COUNTS[part]], part).toEqual(rule.apart || rule.fixed ? [1] : rule.counts);
		}
		expect(LAYOUT_DEFAULT_COPIES).toEqual(parts.DEFAULT_COPIES);
		expect([...LAYOUT_SCALED_PARTS]).toEqual(scaling.SCALED_PARTS);
		expect([...LAYOUT_SCALING_MODES]).toEqual(scaling.MODES);
		expect(LAYOUT_SCALING_LINE_RANGES).toEqual(scaling.SCALING_LINE_RANGES);
		expect(LAYOUT_SCALING_GROUP_RANGES).toEqual(scaling.SCALING_GROUP_RANGES);
		expect([...LAYOUT_SCALING_EVERY_RANGE]).toEqual(scaling.SCALING_EVERY_RANGE);
		expect(LAYOUT_SCALING_PRESETS).toEqual(scaling.SCALING_BY_ENVIRONMENT);
		expect([isTimeZone('Asia/Kolkata'), isTimeZone('Mars/Base'), isTimeZone('')]).toEqual([true, false, false]);
	});

	it('a file with every copies key and a scaling block comes back from a console save as it was read', async () => {
		const text = [
			"# production's servers and the parts each runs (docker/production/layouts/README.md).",
			'# Names only: addresses, host keys and private IPs live in Infisical under /servers/<name>.',
			'version: 1',
			'environment: production',
			'servers:',
			'  one-1: { region: blr1, size: s-8vcpu-16gb, parts: [mongo, redis, search, api, worker, shop, admin] }',
			'copies:',
			'  api: 2',
			'  shop: 3',
			'  mongo: 1',
			'  redis: 1',
			'  search: 1',
			'  worker: 2',
			'  admin: 2',
			'  portal: 1',
			'  console: 1',
			'scaling:',
			'  every: 60',
			'  parts:',
			'    shop: { mode: on, min: 3, max: 4, up: { p95Ms: 900, forMin: 3 } }',
			'    api: { mode: watch }',
			'    worker: { mode: off, max: 2 }',
			'  guards: { idleCores: 1, spareMb: 400 }',
			'  timing: { afterUpMin: 10, afterDownMin: 20 }',
			'  sale: { shopMin: 4, beforeMin: 45 }',
			'  alerts: { atMaxForMin: 15 }',
			'  quiet: { from: "01:00", until: "06:00", zone: Asia/Kolkata, upOverP95Ms: 2500 }',
			'  noChange: { from: "02:00", until: "03:30" }',
			'accepted: []',
			'',
		].join('\n');
		// What the console reads: the deploy's own reading, through the console's contract.
		const read = layoutPlanAnswerSchema.parse(await screen.layoutPlan({ environment: 'production', text }));
		expect(read.problems).toEqual([]);
		expect(read.layout?.copies).toEqual({
			api: 2,
			shop: 3,
			mongo: 1,
			redis: 1,
			search: 1,
			worker: 2,
			admin: 2,
			portal: 1,
			console: 1,
		});
		expect(read.layout?.scaling?.parts?.shop).toEqual({
			mode: 'on',
			min: 3,
			max: 4,
			up: { p95Ms: 900, forMin: 3 },
		});
		expect(read.text).toBe(text);
		// What a save sends back (the layout as read, through the contract again) is written as the same file.
		const draft = layoutFileSchema.parse(read.layout);
		const saved = layoutPlanAnswerSchema.parse(await screen.layoutPlan({ environment: 'production', text, draft }));
		expect(saved.problems).toEqual([]);
		expect(saved.text).toBe(text);
	});

	it('a database of three members, one never leading, comes back from a console save as it was read', async () => {
		const text = [
			"# production's servers and the parts each runs (docker/production/layouts/README.md).",
			'# Names only: addresses, host keys and private IPs live in Infisical under /servers/<name>.',
			'version: 1',
			'environment: production',
			'servers:',
			'  db-1: { region: blr1, size: s-8vcpu-16gb, parts: [mongo, redis, search, api, worker, shop, admin], volume: 50 }',
			'  db-2: { region: blr1, size: s-2vcpu-4gb, parts: [mongo], volume: 50 }',
			'  db-3: { region: blr1, size: s-1vcpu-2gb, parts: [mongo], volume: 50, neverLeads: true }',
			'copies:',
			'  api: 2',
			'  shop: 2',
			'  mongo: 3',
			'accepted: []',
			'',
		].join('\n');
		const read = layoutPlanAnswerSchema.parse(await screen.layoutPlan({ environment: 'production', text }));
		expect(read.problems).toEqual([]);
		expect(read.layout?.servers['db-3']).toEqual({
			region: 'blr1',
			size: 's-1vcpu-2gb',
			parts: ['mongo'],
			volume: 50,
			neverLeads: true,
		});
		const draft = layoutFileSchema.parse(read.layout);
		const saved = layoutPlanAnswerSchema.parse(await screen.layoutPlan({ environment: 'production', text, draft }));
		expect(saved.problems).toEqual([]);
		expect(saved.text).toBe(text);
	});

	it('a plan’s links carry Redis’s Sentinels too, which a layout never names', () => {
		expect(layoutLinkPartSchema.parse('sentinel')).toBe('sentinel');
		expect(layoutPartSchema.safeParse('sentinel').success).toBe(false);
	});

	it('names the same parts, ports and checks as the deploy', () => {
		expect([...LAYOUT_PARTS].sort()).toEqual([...parts.PLACEABLE].sort());
		for (const part of LAYOUT_PARTS) expect(LAYOUT_PORTS[part], part).toBe(parts.PARTS[part].port);
		expect([...LAYOUT_DATA_PARTS]).toEqual(parts.DATA_PARTS);
		expect([...LAYOUT_TOOL_PARTS]).toEqual(parts.TOOL_PARTS);
		expect(Object.fromEntries(Object.entries(checks.CHECKS).map(([id, check]) => [id, check.level]))).toEqual(
			LAYOUT_CHECKS,
		);
	});

	it.each(Object.entries(CASES))('judges "%s" as the deploy does', (_name, raw) => {
		expect(layoutFileSchema.safeParse(raw).success).toBe(reader.validateLayout(raw).layout !== null);
	});

	it('takes every example layout, and reads the plans the deploy writes', () => {
		for (const file of readdirSync(EXAMPLES).filter((name) => name.endsWith('.yaml'))) {
			const raw = yaml.parseYaml(readFileSync(join(EXAMPLES, file), 'utf8'));
			expect(layoutFileSchema.safeParse(raw).success, file).toBe(true);
			const { layout } = reader.validateLayout(raw);
			expect(layoutPlanSchema.safeParse(plans.buildPlan(layout)).success, file).toBe(true);
		}
		const plan = plans.buildPlan(reader.defaultLayout('production'));
		expect(layoutPlanSchema.parse(plan).source).toBe('default');
	});
});
