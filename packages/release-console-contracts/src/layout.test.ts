import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
	LAYOUT_CHECKS,
	LAYOUT_DATA_PARTS,
	LAYOUT_PARTS,
	LAYOUT_PORTS,
	LAYOUT_TOOL_PARTS,
	layoutFileSchema,
	layoutPlanSchema,
} from './layout.js';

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
	PARTS: Record<string, { port: number | null }>;
	DATA_PARTS: string[];
	TOOL_PARTS: string[];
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
	'version 2': {
		version: 2,
		environment: 'production',
		servers: { 'web-1': { region: 'blr1', size: 's-2vcpu-4gb', parts: ['shop'] } },
	},
};

describe('layouts', () => {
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
