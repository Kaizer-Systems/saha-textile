import { z } from 'zod';

import { agentNameSchema } from './agent.js';
import {
	LAYOUT_DEFAULT_COPIES,
	LAYOUT_SCALED_PARTS,
	LAYOUT_SCALING_PRESETS,
	type LayoutEnvironment,
	type LayoutFile,
	type LayoutScaling,
	layoutFileSchema,
} from './layout.js';
import { restartRequestSchema } from './server-restart.js';

/**
 * Scaling in the Release Console (droplet brief Part 1 pictures 2–5, round 2 picture 2; SC3–SC7): the Copies panel on
 * Fleet › the server, the Scale dialog, and Run › Servers › Scaling with its Settings and Activity tabs. A scale by hand
 * starts the GitHub Scale workflow (scale.yml), which production's reviewer approves, like a restart; the limits and
 * lines live in the layout file's `scaling:` block, changed by a pull request like Save layout.
 */

export type ScaledPart = (typeof LAYOUT_SCALED_PARTS)[number];
export const scaledPartSchema = z.enum(LAYOUT_SCALED_PARTS);

/** A part's lines, every one filled in. */
export type ResolvedLines = Partial<
	Record<'p95Ms' | 'forMin' | 'errorsPct' | 'errorsForMin' | 'serverCpuPct' | 'copyCpuPct', number>
>;
export interface ResolvedPartScaling {
	mode: 'off' | 'watch' | 'on';
	min: number;
	max: number;
	up: ResolvedLines;
	down: ResolvedLines;
}
/** The layout's scaling with the defaults filled in, as the deploy resolves it (scaling.mjs readScaling). */
export interface ResolvedScaling {
	every: number;
	parts: Record<ScaledPart, ResolvedPartScaling>;
	guards: Record<
		'serverCpuPct' | 'cpuPressurePct' | 'idleCores' | 'spareMb' | 'queueHold' | 'queueAlert' | 'queueAlertForMin',
		number
	>;
	timing: Record<'afterUpMin' | 'afterDownMin', number>;
	quiet: { from: string; until: string; zone: string; upOverP95Ms: number };
	noChange: { from: string; until: string };
	sale: Record<'shopMin' | 'beforeMin', number>;
	alerts: Record<'atMaxForMin', number>;
}

/**
 * The defaults where the layout writes none: scripts/deploy/layout/scaling.mjs SCALING_DEFAULTS, word for word (a test
 * compares the two). Operating figures from the load test, never law values.
 */
export const SCALING_DEFAULTS: Omit<ResolvedScaling, 'parts'> & {
	parts: Record<ScaledPart, Pick<ResolvedPartScaling, 'up' | 'down'> | Record<string, never>>;
} = {
	every: 30,
	parts: {
		shop: {
			up: { p95Ms: 1000, forMin: 2, errorsPct: 1, errorsForMin: 1 },
			down: { p95Ms: 400, serverCpuPct: 35, forMin: 15 },
		},
		api: {
			up: { p95Ms: 700, copyCpuPct: 85, forMin: 2 },
			down: { p95Ms: 250, copyCpuPct: 30, forMin: 15 },
		},
		admin: {},
		worker: {},
	},
	guards: {
		serverCpuPct: 85,
		cpuPressurePct: 40,
		idleCores: 1,
		spareMb: 300,
		queueHold: 100,
		queueAlert: 500,
		queueAlertForMin: 5,
	},
	timing: { afterUpMin: 5, afterDownMin: 15 },
	quiet: { from: '01:30', until: '06:30', zone: 'Asia/Kolkata', upOverP95Ms: 2000 },
	noChange: { from: '02:00', until: '03:30' },
	sale: { shopMin: 3, beforeMin: 30 },
	alerts: { atMaxForMin: 10 },
};

/** A part's standing count: the layout's `copies:`, else the API's and the shop's two and every other part's one. */
export function standingOf(copies: LayoutFile['copies'], part: string): number {
	return (
		(copies as Record<string, number> | undefined)?.[part] ??
		(LAYOUT_DEFAULT_COPIES as Record<string, number>)[part] ??
		1
	);
}

/** The layout's scaling with the defaults filled in, key by key (a valid file; the deploy's readScaling does the same). */
export function resolveScaling(layout: Pick<LayoutFile, 'environment' | 'copies' | 'scaling'>): ResolvedScaling {
	const given: LayoutScaling = layout.scaling ?? {};
	const parts = {} as Record<ScaledPart, ResolvedPartScaling>;
	for (const part of LAYOUT_SCALED_PARTS) {
		const standing = standingOf(layout.copies, part);
		const preset = LAYOUT_SCALING_PRESETS[layout.environment][part];
		const lines = SCALING_DEFAULTS.parts[part] as Partial<Pick<ResolvedPartScaling, 'up' | 'down'>>;
		const own = given.parts?.[part] ?? {};
		parts[part] = {
			mode: own.mode ?? preset?.mode ?? 'off',
			min: own.min ?? standing,
			max: own.max ?? Math.max(preset?.max ?? standing, standing),
			up: { ...lines.up, ...own.up },
			down: { ...lines.down, ...own.down },
		};
	}
	return {
		every: given.every ?? SCALING_DEFAULTS.every,
		parts,
		guards: { ...SCALING_DEFAULTS.guards, ...given.guards },
		timing: { ...SCALING_DEFAULTS.timing, ...given.timing },
		quiet: { ...SCALING_DEFAULTS.quiet, ...given.quiet },
		noChange: { ...SCALING_DEFAULTS.noChange, ...given.noChange },
		sale: { ...SCALING_DEFAULTS.sale, ...given.sale },
		alerts: { ...SCALING_DEFAULTS.alerts, ...given.alerts },
	};
}

/** The keys of `wanted` whose values differ from `base`, in `order` (the file writes only what differs). */
function differing<T extends Record<string, unknown>>(wanted: T, base: T, order: readonly string[]): Partial<T> {
	const out: Record<string, unknown> = {};
	for (const key of order) if (key in wanted && wanted[key] !== base[key]) out[key] = wanted[key];
	return out as Partial<T>;
}
const LINE_KEYS = ['p95Ms', 'forMin', 'errorsPct', 'errorsForMin', 'serverCpuPct', 'copyCpuPct'] as const;
const GROUP_KEYS = {
	guards: ['serverCpuPct', 'cpuPressurePct', 'idleCores', 'spareMb', 'queueHold', 'queueAlert', 'queueAlertForMin'],
	timing: ['afterUpMin', 'afterDownMin'],
	sale: ['shopMin', 'beforeMin'],
	alerts: ['atMaxForMin'],
} as const;
const WINDOW_KEYS = { quiet: ['from', 'until', 'zone', 'upOverP95Ms'], noChange: ['from', 'until'] } as const;
const isEmpty = (value: object) => Object.keys(value).length === 0;

/**
 * The `scaling:` block a layout file writes for `wanted`: only what differs from the defaults, in the deploy's own order
 * (scaling.mjs orderScaling), or none at all when nothing differs. Settings › Save writes it into the layout.
 */
export function scalingBlockOf(
	wanted: ResolvedScaling,
	layout: Pick<LayoutFile, 'environment' | 'copies'>,
): LayoutScaling | undefined {
	const base = resolveScaling({ environment: layout.environment, copies: layout.copies });
	const out: Record<string, unknown> = {};
	if (wanted.every !== base.every) out['every'] = wanted.every;
	const parts: Record<string, unknown> = {};
	for (const part of LAYOUT_SCALED_PARTS) {
		const w = wanted.parts[part];
		const b = base.parts[part];
		const own: Record<string, unknown> = differing(
			{ mode: w.mode, min: w.min, max: w.max },
			{ mode: b.mode, min: b.min, max: b.max },
			['mode', 'min', 'max'],
		);
		for (const side of ['up', 'down'] as const) {
			const lines = differing(w[side], b[side], LINE_KEYS);
			if (!isEmpty(lines)) own[side] = lines;
		}
		if (!isEmpty(own)) parts[part] = own;
	}
	if (!isEmpty(parts)) out['parts'] = parts;
	for (const group of Object.keys(GROUP_KEYS) as (keyof typeof GROUP_KEYS)[]) {
		const changed = differing(wanted[group], base[group], GROUP_KEYS[group]);
		if (!isEmpty(changed)) out[group] = changed;
	}
	for (const window of Object.keys(WINDOW_KEYS) as (keyof typeof WINDOW_KEYS)[]) {
		const changed = differing(wanted[window], base[window], WINDOW_KEYS[window]);
		if (!isEmpty(changed)) out[window] = changed;
	}
	return isEmpty(out) ? undefined : (out as LayoutScaling);
}

/* ----------------------------------------------------------------------------------------- the Scale workflow -- */

/** The GitHub Scale workflow (.github/workflows/scale.yml) and its job's name (`Scale on production`). */
export const SCALE_WORKFLOW = 'scale.yml';
export const SCALE_JOB = 'Scale on';
/** The start of a console-started scale run's name: `Scale production · shop → 3 · request <id> · main`. */
export function scaleRunTitle(environment: string, part: ScaledPart, copies: number, request: string): string {
	return `Scale ${environment} · ${part} → ${copies} · request ${request} · `;
}

const confirmation = z.string().min(6).max(200);
const copiesCount = z.number().int().min(1).max(4);
/** Why, one line of 3 to 200 characters (scale.yml refuses anything else). */
const why = z
	.string()
	.trim()
	.min(3)
	.max(200)
	.refine((text) => [...text].every((c) => c.charCodeAt(0) >= 32 && c.charCodeAt(0) !== 127), 'Say why in one line.');

/** Scale a part on a server: how many copies and why, after the device check. */
export const startScaleSchema = z.object({
	pin: confirmation,
	server: agentNameSchema,
	part: scaledPartSchema,
	copies: copiesCount,
	why,
});
export type StartScale = z.infer<typeof startScaleSchema>;
export const scaleQuerySchema = z.object({
	server: agentNameSchema,
	part: scaledPartSchema,
	copies: z.coerce.number().int().min(1).max(4),
	request: restartRequestSchema,
});
export type ScaleQuery = z.infer<typeof scaleQuerySchema>;
export const reviewScaleSchema = z.object({
	pin: confirmation,
	runId: z.number().int().positive(),
	approve: z.boolean(),
	server: agentNameSchema,
	part: scaledPartSchema,
	copies: copiesCount,
	request: restartRequestSchema,
});
export type ReviewScale = z.infer<typeof reviewScaleSchema>;

/* ----------------------------------------------------------------------------------------- Settings, Activity -- */

/** Run › Servers › Scaling › Settings reads the environment's layout file (or the one-server layout without one). */
export const scalingViewSchema = z.object({
	environment: z.string(),
	source: z.enum(['file', 'default']),
	/** The branch the layout file is read from and its pull request goes into. */
	branch: z.string(),
	/** Where the file lives, as the Settings words name it. */
	file: z.string(),
	/** The layout as committed (or today's one server), or null when the file cannot be read. */
	layout: layoutFileSchema.nullable(),
	problems: z.array(z.string()),
});
export type ScalingView = z.infer<typeof scalingViewSchema>;

/** One line of Scaling › Activity: a change, a decision watch mode only wrote, a refusal, or an alert. */
export const scalingActivityRowSchema = z.object({
	at: z.string(),
	kind: z.enum(['change', 'watch', 'refused', 'alert']),
	/** The part, or parts (`shop · api`). */
	part: z.string().max(40),
	/** `2 → 3`, `would 3 → 2`, `kept 2 · 2`. */
	change: z.string().max(80),
	/** The figures at that moment, or the words a person gave. */
	why: z.string().max(240),
	/** owner · console · request …, owner · GitHub › Scale #3, scaler, Deploy #41. */
	by: z.string().max(120),
	result: z.object({ text: z.string().max(120), tone: z.enum(['g', 'c', 'a', 'r']) }),
	/** The run on GitHub, for a change that went through it. */
	url: z.string().nullable(),
});
export type ScalingActivityRow = z.infer<typeof scalingActivityRowSchema>;
/** Activity is kept 90 days (picture 5). */
export const SCALING_ACTIVITY_DAYS = 90;
export const scalingActivityViewSchema = z.object({ rows: z.array(scalingActivityRowSchema).max(2000) });
export type ScalingActivityView = z.infer<typeof scalingActivityViewSchema>;

/* ------------------------------------------------------------------------------------------------ the room -- */

/** Why a number of copies cannot be picked, or null when it can. */
export type CopiesRefusal = string | null;

/**
 * The server's own room rule for added copies (bin/scale.sh, section 3a): each added copy needs the layout's idle cores
 * (`guards.idleCores`) and its memory limit plus the layout's spare megabytes free. Below the running count nothing is
 * checked (scaling down frees room). A figure that is not measured checks nothing.
 */
export function roomFor(
	target: number,
	running: number,
	eachMb: number | null,
	room: { freeMb: number | null; idleCores: number | null },
	guards: Pick<ResolvedScaling['guards'], 'spareMb' | 'idleCores'>,
): CopiesRefusal {
	const added = target - running;
	if (added <= 0) return null;
	const needs = added === 1 ? 'one more copy needs' : `${added} more copies need`;
	const needCores = added * guards.idleCores;
	if (room.idleCores !== null && needCores > room.idleCores)
		return `Not enough room: ${needs} ${needCores} idle ${needCores === 1 ? 'core' : 'cores'}`;
	if (room.freeMb !== null && eachMb !== null) {
		const needMb = added * (eachMb + guards.spareMb);
		if (needMb > room.freeMb) return `Not enough room: ${needs} ${(needMb / 1024).toFixed(1)} GB free`;
	}
	return null;
}

/** The environments a layout is written for, as the Scale workflow's `environment` input takes them. */
export const SCALE_ENVIRONMENTS: readonly LayoutEnvironment[] = ['production', 'staging', 'development'];
