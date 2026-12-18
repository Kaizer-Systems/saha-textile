/**
 * Layouts (Servers Anywhere brief A): which server runs which parts, per environment, and the plan made from one.
 * The deploy reads the same files with plain Node (scripts/deploy/layout/, no package in the deploy job); these
 * schemas are the Release Console's side of the same rules, and a test runs both on the same files.
 *
 *   docker/production/layouts/<environment>.yaml   names only: addresses live in Infisical under /servers/<name>
 */
import { z } from 'zod';

/** The environments a layout is written for; `tools` holds only the portal and the console. */
export const LAYOUT_ENVIRONMENTS = ['development', 'staging', 'production', 'tools'] as const;
export const layoutEnvironmentSchema = z.enum(LAYOUT_ENVIRONMENTS);
export type LayoutEnvironment = z.infer<typeof layoutEnvironmentSchema>;

/** The parts a layout file places (the edge is added to every server that serves a public host). */
export const LAYOUT_PARTS = [
	'shop',
	'admin',
	'api',
	'worker',
	'mongo',
	'redis',
	'search',
	'portal',
	'console',
] as const;
export const layoutPartSchema = z.enum(LAYOUT_PARTS);
export type LayoutPart = z.infer<typeof layoutPartSchema>;

/** Each part's fixed port (null: nothing connects to it). Not secret; opened only on private addresses. */
export const LAYOUT_PORTS: Record<LayoutPart, number | null> = {
	shop: 4200,
	admin: 8080,
	api: 4000,
	worker: null,
	mongo: 27017,
	redis: 6379,
	search: 7700,
	portal: 8081,
	console: 4400,
};

/** Parts whose data moves only through their own move job (move-part.sh; brief A6). */
export const LAYOUT_DATA_PARTS = ['mongo', 'redis', 'search'] as const satisfies readonly LayoutPart[];

/** The parts a tools layout may hold. */
export const LAYOUT_TOOL_PARTS = ['portal', 'console'] as const satisfies readonly LayoutPart[];

/** Every guideline check (brief A10): a stop, or a warning that can be accepted in writing. */
export const LAYOUT_CHECKS = {
	'part-twice': 'stop',
	'part-missing': 'stop',
	'server-folder': 'stop',
	'server-address': 'stop',
	'server-unreachable': 'stop',
	'data-move': 'stop',
	'move-disk': 'stop',
	'volume-change': 'stop',
	'mongo-members': 'stop',
	'mongo-ports': 'stop',
	'search-copies': 'stop',
	'redis-copies': 'stop',
	'acceptance-ended': 'stop',
	'api-db-same-region': 'warn',
	'shop-api-same-region': 'warn',
	'console-with-shop': 'warn',
	'server-memory': 'warn',
	'copies-one': 'warn',
	'data-volume': 'warn',
} as const;
export type LayoutCheck = keyof typeof LAYOUT_CHECKS;
const CHECK_IDS = Object.keys(LAYOUT_CHECKS) as [LayoutCheck, ...LayoutCheck[]];
const WARNING_IDS = CHECK_IDS.filter((id) => LAYOUT_CHECKS[id] === 'warn') as [LayoutCheck, ...LayoutCheck[]];
export const layoutCheckSchema = z.enum(CHECK_IDS);

/** A server's name: lower-case letters, digits and dashes, a letter first, at most 48. */
export const LAYOUT_SERVER_NAME = /^[a-z](?:[a-z0-9-]{0,46}[a-z0-9])?$/;

/** One server of a layout file. */
export const layoutServerSchema = z
	.object({
		region: z.string().regex(/^[a-z]{3}[0-9]$/),
		size: z.string().regex(/^[a-z0-9][a-z0-9-]{1,39}$/),
		parts: z
			.array(layoutPartSchema)
			.min(1)
			.refine((parts) => new Set(parts).size === parts.length, 'A part is listed twice.'),
		/** The attached DigitalOcean volume's size in GB. */
		volume: z.number().int().min(1).max(16_384).optional(),
		/** This server's database member votes but never becomes the primary (F-MONGO-SET; owner pick R3-C a). */
		neverLeads: z.boolean().optional(),
	})
	.strict();
export type LayoutServer = z.infer<typeof layoutServerSchema>;

/** A warning accepted in writing: who, when, why, and the warning's exact words as the plan printed them. */
export const layoutAcceptanceSchema = z
	.object({
		check: z.enum(WARNING_IDS),
		by: z.string().refine((by) => by.trim().length > 0 && by.length <= 60, 'by names who accepted it.'),
		date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
		reason: z.string().refine((reason) => reason.trim().length >= 3 && reason.length <= 500, 'reason says why.'),
		warning: z.string().min(1).max(600),
	})
	.strict();
export type LayoutAcceptance = z.infer<typeof layoutAcceptanceSchema>;

/**
 * How many copies of each part a layout may write today (scripts/deploy/layout/parts.mjs PARTS[part].copies): the app
 * and web parts 1 to 4; the database 1, 3 or 5 members, search 1 to 3 copies and Redis 1 to 4 (the main and its
 * standbys), each on a server of its own; a part that always runs once (the portal, the console) only 1. A test
 * compares the two.
 */
export const LAYOUT_COPY_COUNTS: Record<LayoutPart, readonly number[]> = {
	shop: [1, 2, 3, 4],
	admin: [1, 2, 3, 4],
	api: [1, 2, 3, 4],
	worker: [1, 2, 3, 4],
	mongo: [1, 3, 5],
	redis: [1, 2, 3, 4],
	search: [1, 2, 3],
	portal: [1],
	console: [1],
};
/** Each part's count where the file writes none: the API's and the shop's two, every other part's one. */
export const LAYOUT_DEFAULT_COPIES: Partial<Record<LayoutPart, number>> = { api: 2, shop: 2 };
const countOf = (part: LayoutPart) =>
	z
		.number()
		.int()
		.refine(
			(n) => LAYOUT_COPY_COUNTS[part].includes(n),
			`copies.${part} must be ${LAYOUT_COPY_COUNTS[part].join(', ')}.`,
		);
const copiesSchema = z
	.object(
		Object.fromEntries(LAYOUT_PARTS.map((part) => [part, countOf(part)])) as Record<
			LayoutPart,
			ReturnType<typeof countOf>
		>,
	)
	.partial()
	.strict();

/**
 * The layout's `scaling:` block (scripts/deploy/layout/scaling.mjs, droplet brief SC3/SC6/SC7): its settings and their
 * ranges, the same as the deploy's (a test compares them). The file writes only what differs from the defaults.
 */
export const LAYOUT_SCALED_PARTS = ['shop', 'api', 'admin', 'worker'] as const satisfies readonly LayoutPart[];
export const LAYOUT_SCALING_MODES = ['off', 'watch', 'on'] as const;
export const LAYOUT_SCALING_LINE_RANGES = {
	p95Ms: [50, 60_000],
	forMin: [1, 120],
	errorsPct: [1, 100],
	errorsForMin: [1, 120],
	serverCpuPct: [1, 100],
	copyCpuPct: [1, 100],
} as const;
export const LAYOUT_SCALING_GROUP_RANGES = {
	guards: {
		serverCpuPct: [1, 100],
		cpuPressurePct: [1, 100],
		idleCores: [0, 64],
		spareMb: [0, 65_536],
		queueHold: [0, 1_000_000],
		queueAlert: [0, 1_000_000],
		queueAlertForMin: [1, 120],
	},
	timing: { afterUpMin: [1, 240], afterDownMin: [1, 240] },
	sale: { shopMin: [1, 4], beforeMin: [0, 240] },
	alerts: { atMaxForMin: [1, 240] },
} as const;
export const LAYOUT_SCALING_EVERY_RANGE = [5, 600] as const;
/** Each environment's modes and maximums where the file writes none (scaling.mjs SCALING_BY_ENVIRONMENT). */
export const LAYOUT_SCALING_PRESETS: Record<
	LayoutEnvironment,
	Partial<Record<(typeof LAYOUT_SCALED_PARTS)[number], { mode: (typeof LAYOUT_SCALING_MODES)[number]; max: number }>>
> = {
	production: { shop: { mode: 'on', max: 3 }, api: { mode: 'on', max: 3 } },
	staging: { shop: { mode: 'watch', max: 3 }, api: { mode: 'watch', max: 3 } },
	development: { shop: { mode: 'watch', max: 3 }, api: { mode: 'watch', max: 3 } },
	tools: {},
};
/** A time zone the system knows, such as Asia/Kolkata. */
export function isTimeZone(zone: string): boolean {
	try {
		new Intl.DateTimeFormat('en', { timeZone: zone });
		return zone !== '';
	} catch {
		return false;
	}
}
const ranged = (ranges: Record<string, readonly [number, number]>) =>
	z
		.object(
			Object.fromEntries(
				Object.entries(ranges).map(([key, [min, max]]) => [key, z.number().int().min(min).max(max)]),
			),
		)
		.partial()
		.strict();
const timeOfDay = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
const partScalingSchema = z
	.object({
		mode: z.enum(LAYOUT_SCALING_MODES),
		min: z.number().int().min(1).max(4),
		max: z.number().int().min(1).max(4),
		up: ranged(LAYOUT_SCALING_LINE_RANGES),
		down: ranged(LAYOUT_SCALING_LINE_RANGES),
	})
	.partial()
	.strict();
export const layoutScalingSchema = z
	.object({
		every: z.number().int().min(LAYOUT_SCALING_EVERY_RANGE[0]).max(LAYOUT_SCALING_EVERY_RANGE[1]),
		parts: z
			.object(
				Object.fromEntries(LAYOUT_SCALED_PARTS.map((part) => [part, partScalingSchema])) as Record<
					(typeof LAYOUT_SCALED_PARTS)[number],
					typeof partScalingSchema
				>,
			)
			.partial()
			.strict(),
		guards: ranged(LAYOUT_SCALING_GROUP_RANGES.guards),
		timing: ranged(LAYOUT_SCALING_GROUP_RANGES.timing),
		sale: ranged(LAYOUT_SCALING_GROUP_RANGES.sale),
		alerts: ranged(LAYOUT_SCALING_GROUP_RANGES.alerts),
		quiet: z
			.object({
				from: timeOfDay,
				until: timeOfDay,
				zone: z.string().refine(isTimeZone, 'zone is a time zone such as Asia/Kolkata.'),
				upOverP95Ms: z
					.number()
					.int()
					.min(LAYOUT_SCALING_LINE_RANGES.p95Ms[0])
					.max(LAYOUT_SCALING_LINE_RANGES.p95Ms[1]),
			})
			.partial()
			.strict(),
		noChange: z.object({ from: timeOfDay, until: timeOfDay }).partial().strict(),
	})
	.partial()
	.strict();
export type LayoutScaling = z.infer<typeof layoutScalingSchema>;

/** A layout file, as written (copies default to two each; accepted to none). */
export const layoutFileSchema = z
	.object({
		version: z.literal(1),
		environment: layoutEnvironmentSchema,
		servers: z
			.record(z.string().regex(LAYOUT_SERVER_NAME), layoutServerSchema)
			.refine((servers) => Object.keys(servers).length >= 1 && Object.keys(servers).length <= 20, {
				message: 'A layout names 1 to 20 servers.',
			}),
		copies: copiesSchema.optional(),
		scaling: layoutScalingSchema.optional(),
		accepted: z.array(layoutAcceptanceSchema).optional(),
	})
	.strict()
	.superRefine((layout, context) => {
		if (layout.environment === 'tools') {
			for (const [name, server] of Object.entries(layout.servers)) {
				if (server.parts.some((part) => !(LAYOUT_TOOL_PARTS as readonly string[]).includes(part))) {
					context.addIssue({
						code: 'custom',
						message: `${name}: the tools environment runs only portal and console.`,
					});
				}
			}
		}
		// Each part's scaling counts, as the deploy resolves them: the minimum never below the layout's own count, the
		// maximum never below the minimum.
		for (const part of LAYOUT_SCALED_PARTS) {
			const given = layout.scaling?.parts?.[part];
			const standing = layout.copies?.[part] ?? LAYOUT_DEFAULT_COPIES[part] ?? 1;
			const min = given?.min ?? standing;
			const max =
				given?.max ?? Math.max(LAYOUT_SCALING_PRESETS[layout.environment][part]?.max ?? standing, standing);
			if (min < standing) {
				context.addIssue({
					code: 'custom',
					message: `scaling.parts.${part}.min is below the layout's own count.`,
				});
			}
			if (max < min) context.addIssue({ code: 'custom', message: `scaling.parts.${part}.max is below its min.` });
		}
		const seen = new Set<string>();
		for (const item of layout.accepted ?? []) {
			const key = `${item.check}\n${item.warning}`;
			if (seen.has(key)) context.addIssue({ code: 'custom', message: 'The same warning is accepted twice.' });
			seen.add(key);
		}
	});
export type LayoutFile = z.infer<typeof layoutFileSchema>;

/** One guideline finding, with the acceptance that covers it. */
export const layoutFindingSchema = z.object({
	check: layoutCheckSchema,
	level: z.enum(['stop', 'warn']),
	wording: z.string(),
	why: z.string(),
	accepted: layoutAcceptanceSchema.nullable(),
});
export type LayoutFinding = z.infer<typeof layoutFindingSchema>;

/** A part a link carries: a layout's parts, and Redis's Sentinels, which the plan places itself (scripts/deploy parts.mjs). */
export const layoutLinkPartSchema = z.enum([...LAYOUT_PARTS, 'sentinel']);

/** One server in a plan: its parts, what it reaches elsewhere and who reaches it, and what it receives. */
export const layoutServerPlanSchema = z.object({
	name: z.string(),
	region: z.string(),
	size: z.string(),
	volume: z.number().nullable(),
	parts: z.array(layoutPartSchema),
	edge: z.boolean(),
	link: z.boolean(),
	/** Not in the layout any more: it forwards its public parts for one release, or only stops its parts. */
	leaving: z.boolean(),
	forwards: z.array(layoutPartSchema),
	services: z.array(z.string()),
	outbound: z.array(
		z.object({
			part: layoutLinkPartSchema,
			server: z.string(),
			port: z.number().int(),
			names: z.array(z.string()),
		}),
	),
	inbound: z.array(z.object({ part: layoutLinkPartSchema, port: z.number().int(), from: z.array(z.string()) })),
	aliases: z.record(z.string(), z.array(z.string())),
	certificate: z.array(z.string()),
	secrets: z.array(z.string()),
	images: z.array(z.string()),
	env: z.record(z.string(), z.string()),
	dataVolume: z.string().nullable(),
});
export type LayoutServerPlan = z.infer<typeof layoutServerPlanSchema>;

/** The plan made from a layout (plan-layout.mjs plan --json; the Layout screen's plan and checks). */
export const layoutPlanSchema = z.object({
	environment: layoutEnvironmentSchema,
	source: z.enum(['file', 'default']),
	multi: z.boolean(),
	servers: z.array(layoutServerPlanSchema),
	waves: z.array(z.object({ name: z.string(), servers: z.array(z.string()) })),
	changes: z.array(z.object({ kind: z.string(), words: z.string() })),
	dns: z.array(z.object({ part: layoutPartSchema, host: z.string(), from: z.string(), to: z.string() })),
	findings: z.array(layoutFindingSchema),
	notes: z.array(z.string()),
	verdict: z.enum(['go', 'stop']),
	searchKeyUid: z.string().nullable(),
	moving: z
		.object({
			part: z.enum(LAYOUT_DATA_PARTS),
			from: z.string(),
			to: z.string(),
			phase: z.enum(['join', 'switch']),
		})
		.nullable(),
});
export type LayoutPlan = z.infer<typeof layoutPlanSchema>;
