import { z } from 'zod';

/**
 * The on-server scaler (droplet brief SC7 a, R2-A; `.claude/droplet-build/SCALER-DESIGN.md`): the files it reads and
 * writes on a server, its requests to the server's host helper, and what the server agent passes on. One type for the
 * scaler (apps/server-scaler), its host helper (docker/production/bin/scaler-host.sh), the agent and the console.
 *
 * On a server, under /opt/saha-textile/:
 *   scaler/host/copies.json     the copies running, written by the host helper (root) on Docker's events
 *   scaler/host/layout.json     the live layout's scaling block (layout/scaling.json), copied by the deploy
 *   scaler/host/results/<id>    each request's outcome, written by the host helper
 *   scaler/requests/<id>.json   the scaler's requests (a scale, a copy out of or back in traffic)
 *   scaler/out/state.json       the scaler's state, every 5 s, read by the agent
 *   scaler/out/activity-<day>.jsonl  one line per change, refusal or alert, 7 days kept
 *   status/scale.json           the last scale per service (bin/scale.sh)
 *   status/traffic.json         the copies out of traffic and who took them out (bin/traffic.sh)
 */

/** The parts the scaler watches, and the service each runs as. */
export const SCALER_PARTS = ['shop', 'api', 'admin', 'worker'] as const;
export type ScalerPart = (typeof SCALER_PARTS)[number];
export const scalerPartSchema = z.enum(SCALER_PARTS);
export const SERVICE_OF_PART: Readonly<Record<ScalerPart, string>> = {
	shop: 'storefront',
	api: 'api',
	admin: 'admin',
	worker: 'worker',
};

const at = z.string().max(40);
/** A container of the stack by its own name, such as saha-textile-api-2. */
export const scalerCopyNameSchema = z.string().regex(/^[a-z0-9][a-z0-9_.-]{0,127}$/);

/* ----------------------------------------------------------------------------------------- host helper → scaler -- */

/** One running copy, as the host helper read it from Docker. */
export const scalerCopySchema = z.object({
	service: z.string().regex(/^[a-z][a-z0-9-]{0,62}$/),
	number: z.number().int().min(1),
	name: scalerCopyNameSchema,
	/** The container's id, first 12 characters. */
	id: z.string().regex(/^[0-9a-f]{12}$/),
	/** Its address on the stack's private network, or null while it has none. */
	address: z.ipv4().nullable(),
	/** Its cgroup folder under the cgroup tree (`system.slice/docker-<id>.scope`), or null when not found. */
	cgroup: z.string().max(300).nullable(),
	health: z.enum(['starting', 'healthy', 'unhealthy', 'none']),
	startedAt: at,
});
export type ScalerCopy = z.infer<typeof scalerCopySchema>;

/** `scaler/host/copies.json`. */
export const scalerCopiesSchema = z.object({
	at,
	/** The server's change lock is held, or a release is being deployed in waves: no change is asked for. */
	busy: z.boolean(),
	copies: z.array(scalerCopySchema),
});
export type ScalerCopies = z.infer<typeof scalerCopiesSchema>;

/** A server's public parts, each with its public name in Cloudflare (the shop, the API, the admin). */
export const WATCH_PARTS = ['shop', 'api', 'admin'] as const;
export const watchPartSchema = z.enum(WATCH_PARTS);
/** A server as the layout names it. */
export const watchServerSchema = z
	.string()
	.regex(/^[a-z](?:-?[a-z0-9])*$/)
	.max(40);

/**
 * `scaler/host/self.json`, written by the host helper: this server's name in the layout, its private address (where
 * the other servers' watchers check it), its public address (Cloudflare's records) and the public parts its edge
 * serves. `server` is null on a server of a one-server layout: its watcher then checks nobody, and changes nothing.
 */
export const scalerSelfSchema = z.object({
	server: watchServerSchema.nullable(),
	privateAddress: z.ipv4().nullable(),
	publicAddress: z.ipv4().nullable(),
	parts: z.array(watchPartSchema).max(3),
});
export type ScalerSelf = z.infer<typeof scalerSelfSchema>;

/** One copy out of traffic in `status/traffic.json`: the scaler's (failing) or a person's (held). */
export const scalerTrafficEntrySchema = z.object({
	service: z.string(),
	by: z.string().max(80),
	kind: z.enum(['failing', 'held']),
	reason: z.string().max(240),
	since: at,
});
export type ScalerTrafficEntry = z.infer<typeof scalerTrafficEntrySchema>;

/** `status/traffic.json`, written by bin/traffic.sh only: copies out of traffic, by name. */
export const scalerTrafficSchema = z.object({ copies: z.record(scalerCopyNameSchema, scalerTrafficEntrySchema) });
export type ScalerTraffic = z.infer<typeof scalerTrafficSchema>;

/** One service's last scale in `status/scale.json` (bin/scale.sh). */
export const scalerScaleEntrySchema = z.object({
	part: z.string(),
	copies: z.number().int(),
	from: z.number().int(),
	by: z.string(),
	why: z.string(),
	at,
});
/** `status/scale.json`. */
export const scalerScaleRecordSchema = z.object({ services: z.record(z.string(), scalerScaleEntrySchema).default({}) });
export type ScalerScaleRecord = z.infer<typeof scalerScaleRecordSchema>;

/* ------------------------------------------------------------------------------------------------ layout rules -- */

const whole = z.number().int().nonnegative();
const time = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);

/** A part's lines (scripts/deploy/layout/scaling.mjs, LINE_KEYS): each optional, as the layout writes it. */
export const scalingLinesSchema = z.object({
	p95Ms: whole.optional(),
	forMin: whole.optional(),
	errorsPct: whole.optional(),
	errorsForMin: whole.optional(),
	serverCpuPct: whole.optional(),
	copyCpuPct: whole.optional(),
});
export type ScalingLines = z.infer<typeof scalingLinesSchema>;

export const scalingPartSchema = z.object({
	mode: z.enum(['off', 'watch', 'on']),
	min: z.number().int().min(1),
	max: z.number().int().min(1),
	up: scalingLinesSchema,
	down: scalingLinesSchema,
});
export type ScalingPart = z.infer<typeof scalingPartSchema>;

/** `scaler/host/layout.json`: the layout's resolved `scaling:` block (layout/scaling.json, written by the deploy). */
export const scalingRulesSchema = z.object({
	every: z.number().int().min(5).max(600),
	parts: z.record(z.string(), scalingPartSchema),
	guards: z.object({
		serverCpuPct: whole,
		cpuPressurePct: whole,
		idleCores: whole,
		spareMb: whole,
		queueHold: whole,
		queueAlert: whole,
		queueAlertForMin: whole,
	}),
	timing: z.object({ afterUpMin: whole, afterDownMin: whole }),
	quiet: z.object({ from: time, until: time, zone: z.string().min(1), upOverP95Ms: whole }),
	noChange: z.object({ from: time, until: time }),
	sale: z.object({ shopMin: z.number().int().min(1), beforeMin: whole }),
	alerts: z.object({ atMaxForMin: whole }),
});
export type ScalingRules = z.infer<typeof scalingRulesSchema>;

/* -------------------------------------------------------------------------------------- scaler → host helper -- */

/** A request id: time-ordered, safe as a file name. */
export const scalerRequestIdSchema = z.string().regex(/^[0-9a-z]{10,40}$/);

/** `scaler/requests/<id>.json`: one receive-release.sh word for the host helper to run under the server lock. */
export const scalerRequestSchema = z.discriminatedUnion('word', [
	z.object({
		id: scalerRequestIdSchema,
		at,
		word: z.literal('scale'),
		part: scalerPartSchema,
		copies: z.number().int().min(1).max(4),
		why: z.string().min(3).max(200),
	}),
	z.object({
		id: scalerRequestIdSchema,
		at,
		word: z.literal('rotation'),
		/** The server whose address leaves or rejoins Cloudflare's rotation (R3-E d). */
		server: watchServerSchema,
		direction: z.enum(['out', 'in']),
		/** That server's public address, and the public parts whose names hold it. */
		address: z.ipv4(),
		parts: z.array(watchPartSchema).min(1).max(3),
		why: z.string().min(3).max(200),
	}),
	z.object({
		id: scalerRequestIdSchema,
		at,
		word: z.literal('traffic'),
		copy: scalerCopyNameSchema,
		direction: z.enum(['out', 'in']),
		why: z.string().min(3).max(200),
	}),
]);
export type ScalerRequest = z.infer<typeof scalerRequestSchema>;

/** `scaler/host/results/<id>.json`. */
export const scalerResultSchema = z.object({
	id: scalerRequestIdSchema,
	at,
	outcome: z.enum(['done', 'refused', 'failed']),
	/** The script's last words (a refusal's reason), one line, never an address or a secret. */
	detail: z.string().max(400),
});
export type ScalerResult = z.infer<typeof scalerResultSchema>;

/* ----------------------------------------------------------------------------------------------- edge's lines -- */

/**
 * One upstream request as the edge sends it over syslog (log_format `edge_upstream`): the upstream's name, the
 * copies tried (comma-separated when a copy was skipped), their times and statuses, and the answer's status.
 */
export const edgeUpstreamLineSchema = z.object({
	part: z.string().max(40),
	copy: z.string().max(400),
	seconds: z.string().max(200),
	upstream_status: z.string().max(200),
	status: z.number().int(),
});
export type EdgeUpstreamLine = z.infer<typeof edgeUpstreamLineSchema>;

/** `GET /ops/sale-events` (read-only, behind the ops token): sale events coming or running. */
export const scalerSaleEventsSchema = z.object({
	at,
	events: z.array(z.object({ id: z.string().max(80), startsAt: at, endsAt: at.nullable() })),
});
export type ScalerSaleEvents = z.infer<typeof scalerSaleEventsSchema>;

/* -------------------------------------------------------------------------------------------- scaler's state -- */

export const scalerDecisionSchema = z.object({
	at,
	action: z.enum(['up', 'down', 'none']),
	/** Why, in words: the line crossed, or what held the change back. */
	reason: z.string().max(240),
	/** True when the scale was asked for (mode on); false in watch mode or when held back. */
	asked: z.boolean(),
});
export type ScalerDecision = z.infer<typeof scalerDecisionSchema>;

export const scalerPartStateSchema = z.object({
	mode: z.enum(['off', 'watch', 'on']),
	min: z.number().int(),
	max: z.number().int(),
	running: z.number().int(),
	inTraffic: z.number().int(),
	/** p95 of upstream time over 1, 2 and 15 minutes; null without requests. */
	p95Ms: z.object({ m1: z.number().nullable(), m2: z.number().nullable(), m15: z.number().nullable() }),
	/** Share of upstream answers that were server errors over the last minute, in %. */
	errorsPct: z.number().nullable(),
	/** The part's copies' CPU, as a share of one core each, in %. */
	copyCpuPct: z.number().nullable(),
	lastDecision: scalerDecisionSchema.nullable(),
	coolDownUntil: at.nullable(),
});
export type ScalerPartState = z.infer<typeof scalerPartStateSchema>;

/**
 * What the edge measured of one copy over the last 5 minutes (R2-B, the Copies tab): its p95 in ms, the share of its
 * answers that were server errors in %, and the requests it had open at once (the last minute's average, the most in 5
 * minutes). Null without requests; optional, as they came after the first copies list, so an older scaler or agent
 * sends none.
 */
const copyFigures = {
	p95Ms: z.number().nullable().optional(),
	errorsPct: z.number().nullable().optional(),
	open: z.number().nullable().optional(),
	openPeak: z.number().nullable().optional(),
};

export const scalerCopyStateSchema = z.object({
	name: scalerCopyNameSchema,
	part: scalerPartSchema,
	number: z.number().int(),
	check: z.object({ at, ok: z.boolean(), ms: z.number().nullable(), detail: z.string().max(120) }).nullable(),
	passes: z.number().int(),
	fails: z.number().int(),
	traffic: z.enum(['in', 'out']),
	out: scalerTrafficEntrySchema.nullable(),
	/** Its share of the part's requests over the last 5 minutes, in %; null without requests. */
	sharePct: z.number().nullable(),
	...copyFigures,
});
export type ScalerCopyState = z.infer<typeof scalerCopyStateSchema>;

export const scalerAlertSchema = z.object({
	at,
	level: z.enum(['info', 'warning', 'red']),
	kind: z.enum([
		'scaled',
		'server-full',
		'at-max',
		'queue-long',
		'copy-failing',
		'copy-back',
		'refused',
		'server-out',
		'server-back',
		'server-kept',
	]),
	part: scalerPartSchema.nullable(),
	/** The server a watcher's alert is about (R3-E d): `server-out`, `server-back`, `server-kept`, a refused rotation. */
	server: watchServerSchema.optional(),
	text: z.string().max(240),
});
export type ScalerAlert = z.infer<typeof scalerAlertSchema>;

/** One watcher's view of one server, as the watchers' matrix shows it. */
export const watchCellSchema = z.object({
	ok: z.boolean(),
	since: at,
	detail: z.string().max(120),
	/** The watcher reported within the last 30 seconds: only then does its view count. */
	fresh: z.boolean(),
});

/** One server in the watchers' matrix (the console's Servers tab, R3-E d). */
export const watchServerRowSchema = z.object({
	server: watchServerSchema,
	parts: z.array(watchPartSchema).max(3),
	rotation: z.enum(['in', 'out']),
	/** What two watchers agree on: well for a minute, unwell for 30 seconds, kept in (the last address of a name), or not yet agreed. */
	verdict: z.enum(['well', 'unwell', 'kept', 'unknown']),
	note: z.string().max(240),
	/** Each watcher's view, by the watcher's server. */
	views: z.record(watchServerSchema, watchCellSchema),
});

/** The watchers' matrix: every watcher's view of every server that holds a public address. */
export const watchMatrixSchema = z.object({
	at,
	/** This server's own watcher. */
	self: watchServerSchema,
	servers: z.array(watchServerRowSchema).max(32),
});
export type WatchMatrix = z.infer<typeof watchMatrixSchema>;

/** A scaler's time (its state.json, or its watchers' matrix) counts while it is at most this old (written every 5 s)… */
export const SCALER_STATE_FRESH_MS = 60_000;
/** …and at most this far ahead of the reader's clock: the servers' clocks are kept by chrony, a few seconds apart at most. */
export const SCALER_CLOCK_AHEAD_MS = 5_000;

/**
 * True while <at> lies between 5 s ahead of <now> and 60 s before it. A time further ahead (a wrong clock, a file left
 * with a far-future time) or unreadable never counts, so it can never stand for a live scaler.
 */
export function isScalerTimeFresh(at: string, now: number): boolean {
	const age = now - Date.parse(at);
	return age >= -SCALER_CLOCK_AHEAD_MS && age <= SCALER_STATE_FRESH_MS;
}

/** `scaler/out/state.json`. */
export const scalerStateSchema = z.object({
	at,
	server: z.object({
		cpuPct: z.number().nullable(),
		/** Share of time tasks waited for a core (PSI `some avg10`), in %. */
		cpuPressurePct: z.number().nullable(),
		memAvailableMb: z.number().nullable(),
		edgeConnections: z.number().int().nullable(),
		queueWaiting: z.number().int().nullable(),
	}),
	busy: z.boolean(),
	parts: z.record(scalerPartSchema, scalerPartStateSchema),
	copies: z.array(scalerCopyStateSchema),
	/** The alerts of the last hour, newest first. */
	alerts: z.array(scalerAlertSchema).max(50),
	/** The servers' health watchers (R3-E d): null on a one-server layout, or before the first round. */
	watchers: watchMatrixSchema.nullable().optional(),
});
export type ScalerState = z.infer<typeof scalerStateSchema>;

/** One line of `scaler/out/activity-<day>.jsonl`. */
export const scalerActivitySchema = z.object({
	at,
	kind: z.enum(['scale', 'traffic', 'watch', 'result', 'alert', 'rotation']),
	part: scalerPartSchema.nullable(),
	copy: scalerCopyNameSchema.nullable(),
	text: z.string().max(400),
});
export type ScalerActivity = z.infer<typeof scalerActivitySchema>;

/* ------------------------------------------------------------------------------------------- agent's 3 fields -- */

/** One copy in the agent's short state: what the Copies tab shows of the scaler's own check (scalerCopyStateSchema). */
export const agentScalerCopySchema = z.object({
	name: scalerCopyNameSchema,
	part: scalerPartSchema,
	number: z.number().int(),
	traffic: z.enum(['in', 'out']),
	/** The check's own short words (`200`, a refusal), optional: added after the first copies list. */
	check: z
		.object({ at, ok: z.boolean(), ms: z.number().nullable(), detail: z.string().max(120).optional() })
		.nullable(),
	passes: z.number().int(),
	fails: z.number().int(),
	sharePct: z.number().nullable(),
	...copyFigures,
	/** Since when it is out of traffic, and why, when it is (optional, as above). */
	out: z
		.object({ kind: z.enum(['failing', 'held']), by: z.string().max(80), since: at, reason: z.string().max(240) })
		.nullable()
		.optional(),
});
export type AgentScalerCopy = z.infer<typeof agentScalerCopySchema>;

/**
 * What the server agent adds to its frame from the scaler (SC7: the agent stays read-only and gains three fields):
 * the scaler's state in short, the upstream p95 per part, and the CPU pressure. Null where the server runs no
 * scaler, or its state is older than a minute.
 */
export const agentScalerFieldsSchema = z.object({
	scaler: z
		.object({
			at,
			busy: z.boolean(),
			parts: z.record(
				scalerPartSchema,
				z.object({
					mode: z.enum(['off', 'watch', 'on']),
					running: z.number().int(),
					inTraffic: z.number().int(),
					lastDecision: scalerDecisionSchema.nullable(),
				}),
			),
			out: z.array(z.object({ name: scalerCopyNameSchema, kind: z.enum(['failing', 'held']), by: z.string() })),
			alerts: z.array(scalerAlertSchema).max(50),
			/**
			 * Each copy the scaler checks (droplet brief Part 6 and 7, the Copies tab): in or out of traffic, its last
			 * health check and its share of the part's requests over 5 minutes. Added after the first agents: an older
			 * agent sends none, and an older console leaves it.
			 */
			copies: z.array(agentScalerCopySchema).max(200).optional(),
			/** The jobs waiting in the queues (the Redis column of the Copies tab), when the scaler read them. */
			queueWaiting: z.number().int().nullable().optional(),
			/** The servers' health watchers' matrix (the Servers tab, R3-E d); null on a one-server layout. */
			watchers: watchMatrixSchema.nullable().optional(),
		})
		.nullable(),
	upstreamP95Ms: z.record(scalerPartSchema, z.number().nullable()).nullable(),
	cpuPressurePct: z.number().nullable(),
});
export type AgentScalerFields = z.infer<typeof agentScalerFieldsSchema>;

/** One value per part, in the parts' order. */
const perPart = <T>(value: (part: ScalerPart) => T): Record<ScalerPart, T> => ({
	shop: value('shop'),
	api: value('api'),
	admin: value('admin'),
	worker: value('worker'),
});

/** The agent's three fields from the scaler's state (null state: no scaler here, or it stopped writing). */
export function agentScalerFields(state: ScalerState | null, cpuPressurePct: number | null): AgentScalerFields {
	if (!state) return { scaler: null, upstreamP95Ms: null, cpuPressurePct };
	return {
		scaler: {
			at: state.at,
			busy: state.busy,
			parts: perPart((part) => {
				const { mode, running, inTraffic, lastDecision } = state.parts[part];
				return { mode, running, inTraffic, lastDecision };
			}),
			out: state.copies.flatMap((copy) =>
				copy.out ? [{ name: copy.name, kind: copy.out.kind, by: copy.out.by }] : [],
			),
			alerts: state.alerts,
			copies: state.copies.map(({ check, out, ...copy }) => ({
				...copy,
				check: check ? { at: check.at, ok: check.ok, ms: check.ms, detail: check.detail } : null,
				out: out ? { kind: out.kind, by: out.by, since: out.since, reason: out.reason } : null,
			})),
			queueWaiting: state.server.queueWaiting,
			watchers: state.watchers ?? null,
		},
		upstreamP95Ms: perPart((part) => state.parts[part].p95Ms.m2),
		cpuPressurePct: cpuPressurePct ?? state.server.cpuPressurePct,
	};
}
