/**
 * The server agent (Servers Anywhere brief D1, C2): one small process per server that sends the
 * machine's and every container's figures to the console. It sends only, opens no port and takes no
 * command but "send faster" or "send slower". Every frame is signed with the server's own Ed25519 key,
 * whose public half the console pinned at enrolment.
 */
import { z } from 'zod';

import { LATENCY_BUCKETS_MS } from './local.js';
import { agentScalerFieldsSchema } from './scaler.js';

const n = z.number().nullable();

/** A name for a server, an environment or a container: plain words, never a path or markup. */
export const agentNameSchema = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,62}$/);

/**
 * How long an agent keeps its durable backlog on its own disk: one frame per 30 seconds, for 7 days. A console that
 * was away (the Mac asleep, a move between the Mac and a server) gets every one of them when it answers again.
 */
export const AGENT_BACKLOG_MS = 7 * 24 * 60 * 60_000;
/** The console takes a backlog frame this much older still, for clocks and a slow drain. */
export const AGENT_BACKLOG_SLACK_MS = 60 * 60_000;

/**
 * One process inside a container on a server, read by the agent from the host's /proc (read only): the container's
 * own process list (its cgroup's `cgroup.procs`, else its main process and that one's children), as Fleet's
 * "Inside the container" lists this Mac's.
 */
export const agentProcessSchema = z.object({
	pid: z.number().int().positive(),
	/** The program's short name (`/proc/<pid>/stat`). */
	command: z.string().max(64),
	/** Its command line, with any value after a secret-looking name hidden, cut to 240 characters. */
	args: z.string().max(240),
	/** CPU in percent of one core since the frame before (none on its first frame). */
	cpu: n,
	/** Resident memory in kB. */
	rssKb: n,
	threads: n,
	/** Seconds since it started. */
	elapsedS: n,
});
export type AgentProcess = z.infer<typeof agentProcessSchema>;
/** The busiest processes the agent sends of one container. */
export const AGENT_PROCESSES_PER_CONTAINER = 5;

export const agentContainerSchema = z.object({
	name: agentNameSchema,
	/** The Compose service it runs (`com.docker.compose.service`), or its name. */
	service: z.string().max(64),
	image: z.string().max(200),
	digest: z.string().max(100),
	state: z.string().max(20),
	health: z.string().max(20),
	restarts: z.number().int().min(0),
	startedAt: z.string().nullable(),
	/** The release it runs from: its Compose folder's name under `releases/` (none outside a release). */
	release: z.string().max(120).nullable().default(null),
	oomKilled: z.boolean(),
	/** CPU in percent of one core (Docker's own measure), memory and its limit in bytes. */
	cpu: n,
	mem: n,
	memLimit: n,
	/** Byte counters since the container started. */
	netRx: n,
	netTx: n,
	blkRead: n,
	blkWrite: n,
	/** Its busiest processes, CPU first (older agents send none; none when /proc could not be read). */
	processes: z.array(agentProcessSchema).max(AGENT_PROCESSES_PER_CONTAINER).optional(),
	/**
	 * How long its last restart took, in whole seconds (round-7 brief Q12 A): from Docker's stop (or its start, for a
	 * container made new) to its first passing health check (to its start, without a health check), as Docker's own
	 * start, stop and health-check times say. None until the agent saw that restart through (older agents send none).
	 */
	readyS: z.number().int().min(0).max(86_400).nullable().optional(),
});
export type AgentContainer = z.infer<typeof agentContainerSchema>;

/** One Docker volume on a server, as the agent reads it: its name, Compose's own name for it, its size. */
export const agentVolumeSchema = z.object({
	name: z.string().max(200),
	/** The volume's key in its Compose file (`com.docker.compose.volume`), or '' for one Compose did not make. */
	compose: z.string().max(64),
	/** Bytes, or null when Docker does not measure it (a volume bound to another place reports -1). */
	bytes: z.number().int().nonnegative().nullable(),
});
export type AgentVolume = z.infer<typeof agentVolumeSchema>;

/**
 * The server's nightly backup, from /opt/saha-textile/status (first-boot part `backup`): when the last one finished,
 * and when the last one failed with its one line of why, which the next backup that works removes. Times in UTC.
 */
export const agentBackupSchema = z.object({
	lastAt: z.string().max(40).nullable(),
	failedAt: z.string().max(40).nullable(),
	reason: z.string().max(240).nullable(),
});
export type AgentBackup = z.infer<typeof agentBackupSchema>;

/**
 * Parts that did not come back after the server started, from /opt/saha-textile/status/last-boot-failed (bin/boot.sh):
 * when that was found, and which parts, in one line. The server removes the file once every part is back. Time in UTC.
 */
export const agentBootSchema = z.object({
	failedAt: z.string().max(40),
	reason: z.string().max(240).nullable(),
});
export type AgentBoot = z.infer<typeof agentBootSchema>;

/**
 * The server's clock as chrony keeps it (first-boot part F-TIME writes status/clock.json every minute): its offset from
 * true time in milliseconds, signed as `chronyc -c tracking` gives its System time (positive when the clock is slow,
 * negative when it is fast), its stratum and leap status, and when it was read. Nulls when chrony did not answer.
 */
export const agentClockSchema = z.object({
	offsetMs: z.number().finite().nullable(),
	stratum: z.number().int().min(0).max(16).nullable(),
	leap: z.string().max(40).nullable(),
	at: z.string().max(40),
});
export type AgentClock = z.infer<typeof agentClockSchema>;
/** Past this many milliseconds either way the console raises the clock alert (F-TIME). */
export const CLOCK_ALERT_MS = 500;
/** What chrony calls a clock that follows no time server; its offset then reads 0 and says nothing. */
export const CLOCK_UNSYNCED = 'Not synchronised';
/** A clock last written this long before its frame is old news: the server's timer writes it every minute. */
export const CLOCK_STALE_MS = 5 * 60_000;
/** A clock nobody can vouch for raises the alert once it has lasted this long: a restart of chrony takes less. */
export const CLOCK_QUIET_MS = 3 * 60_000;
/**
 * Why a frame carries no clock, from an agent that looks for it: the server has no status/clock.json, or one that is not
 * its shape. An older agent sends neither this nor `clock`, so its silence is told from a fault.
 */
export const agentClockGapSchema = z.enum(['missing', 'unreadable']);
export type AgentClockGap = z.infer<typeof agentClockGapSchema>;

/** Which latency bucket (LATENCY_BUCKETS_MS, milliseconds) a request's duration falls in; the last one has no end. */
export function latencyBucketOf(ms: number): number {
	const i = LATENCY_BUCKETS_MS.findIndex((b) => ms <= b);
	return i < 0 ? LATENCY_BUCKETS_MS.length : i;
}

/**
 * A percentile in milliseconds from per-bucket counts (or per-bucket rates), interpolated inside its bucket; null
 * when there were no requests. The open-ended last bucket counts as twice the one before.
 */
export function bucketPercentile(buckets: readonly number[], q: number): number | null {
	const total = buckets.reduce((a, b) => a + b, 0);
	if (!(total > 0)) return null;
	const target = q * total;
	let before = 0;
	for (let i = 0; i < buckets.length; i++) {
		const count = buckets[i] as number;
		if (count > 0 && before + count >= target) {
			const lower = i === 0 ? 0 : (LATENCY_BUCKETS_MS[i - 1] as number);
			const upper = LATENCY_BUCKETS_MS[i] ?? lower * 2;
			return Math.round(lower + (upper - lower) * ((target - before) / count));
		}
		before += count;
	}
	// Only a share past the whole (q over 1) gets here: the slowest bucket's start, as this Mac's request log says.
	return LATENCY_BUCKETS_MS.at(-1) as number;
}

/** A service the edge sends to, named from the host a request asked for (`api`, `admin`, `storefront`). */
export const agentRequestServiceSchema = z.string().regex(/^[a-z0-9-]{1,20}$/);

const requestCounts = {
	/** Requests answered, server errors (5xx) and client errors (4xx) among them. */
	count: z.number().int().min(0),
	e5: z.number().int().min(0),
	e4: z.number().int().min(0),
	/** p95 response time in ms (the edge's own `$request_time`), and the server-error share, 0 to 1. */
	p95: n,
	errorShare: z.number().min(0).max(1),
	/** Requests per latency bucket (LATENCY_BUCKETS_MS; the last open-ended), so the console can merge spans. */
	buckets: z.array(z.number().int().min(0)).length(LATENCY_BUCKETS_MS.length + 1),
};

/**
 * The shop's requests since the frame before (owner, 7 Dec 2026, msg 53 decision 7): the agent reads the edge's
 * (Nginx) JSON request log through Docker's read-only logs call, only for the edge container, from where its last
 * read ended, and sends the counts, p95 and error share, in all and per service the edge sends to (the Live map's
 * edge → shop, admin and API lines). No address, visitor or path ever leaves the server.
 */
export const agentRequestsSchema = z.object({
	/** The seconds these figures cover (from the last read to this one; shorter when one read could not take all). */
	seconds: z
		.number()
		.positive()
		.max(AGENT_BACKLOG_MS / 1000),
	...requestCounts,
	services: z.array(z.object({ service: agentRequestServiceSchema, ...requestCounts })).max(8),
});
export type AgentRequests = z.infer<typeof agentRequestsSchema>;

/** MongoDB's slow queries over a span (agentFrameSchema.slowQueries). */
export const agentSlowQueriesSchema = z.object({
	seconds: z
		.number()
		.positive()
		.max(AGENT_BACKLOG_MS / 1000),
	count: z.number().int().min(0),
});
export type AgentSlowQueries = z.infer<typeof agentSlowQueriesSchema>;

export const agentFrameSchema = z.object({
	v: z.literal(1),
	server: agentNameSchema,
	environment: agentNameSchema,
	/**
	 * When it was read (the console refuses a frame more than 2 minutes ahead of its own clock, more than 15 minutes
	 * behind it, or 7 days for a backlog frame, or not newer than the last one it took from this server), and its
	 * number: it keeps growing across the agent's restarts while its backlog is kept.
	 */
	at: z.string(),
	seq: z.number().int().min(0),
	/**
	 * Set on a frame from the agent's durable backlog (kept on its own disk while the console could not take it).
	 * Inside the signed frame. The console takes it up to 7 days late (AGENT_BACKLOG_MS), still only when it is newer
	 * than the last frame it took from that server, and keeps it as history only: no live view, no alert.
	 */
	backlog: z.literal(true).optional(),
	host: z.object({
		/** Each core's busy share since the last frame, in percent. */
		cores: z.array(z.number()).max(256),
		cpu: n,
		memTotal: n,
		memUsed: n,
		diskTotal: n,
		diskUsed: n,
		/** Byte counters of the machine's network since it started. */
		netRx: n,
		netTx: n,
		load1: n,
		uptimeS: n,
		/**
		 * The host's system as /etc/os-release names it ("Ubuntu 24.04"), and Docker's version (its read-only `/version`
		 * call), for D2.3's title tags (round-7 brief Q6 A). Older agents send neither; null when not readable.
		 */
		os: z.string().max(80).nullable().optional(),
		docker: z.string().max(40).nullable().optional(),
	}),
	containers: z.array(agentContainerSchema).max(200),
	links: z
		.array(
			z.object({
				from: agentNameSchema,
				to: agentNameSchema,
				port: z.number().int(),
				connections: z.number().int(),
			}),
		)
		.max(500),
	/**
	 * Docker's volumes and the bytes each holds (GET /system/df?type=volume, read every 10 minutes: it walks the
	 * files), by the name Compose gives each in its file (`mongo_data`): Run › Layout's data sizes. Older agents
	 * send none.
	 */
	volumes: z.array(agentVolumeSchema).max(64).optional(),
	/** The nightly backup's state, where the server keeps one (a server running MongoDB or Redis); none elsewhere. */
	backup: agentBackupSchema.optional(),
	/** Parts that did not come back after the server's last start; none when all did, and from older agents. */
	boot: agentBootSchema.optional(),
	/** The server's clock, from status/clock.json (F-TIME); none before the server writes it, and from older agents. */
	clock: agentClockSchema.optional(),
	/** Why there is no `clock`; none beside one, and from older agents. */
	clockGap: agentClockGapSchema.optional(),
	/**
	 * The edge's requests since the frame before, on a server that runs the edge; none elsewhere, on an agent's first
	 * frame, and from older agents.
	 */
	requests: agentRequestsSchema.optional(),
	/**
	 * MongoDB's slow queries since the frame before (round-7 brief part C: "slow queries over 100 ms"), on a server that
	 * runs mongo: how many "Slow query" lines its log wrote (MongoDB's own slowms, 100 ms by default) over the seconds
	 * they cover. Read through the same read-only logs call as the edge's, for the mongo container only; only the count
	 * leaves the server, never a query, a collection or a value. None elsewhere, on the agent's first frame, and from
	 * older agents.
	 */
	slowQueries: agentSlowQueriesSchema.optional(),
	/**
	 * The scaler's three fields (droplet brief SC7; scaler.ts agentScalerFieldsSchema): its state in short, the upstream
	 * p95 per part and the CPU pressure, on a server that runs the scaler. Older agents send none: each is optional.
	 */
	...agentScalerFieldsSchema.partial().shape,
});
export type AgentFrame = z.infer<typeof agentFrameSchema>;

/** What travels: the frame exactly as signed, and its Ed25519 signature (base64). */
export const agentEnvelopeSchema = z.object({
	frame: z.string().max(512_000),
	sig: z.string().max(200),
});
export type AgentEnvelope = z.infer<typeof agentEnvelopeSchema>;

/** The console's answer: how often to send now (2 s while someone has Fleet open, else 30 s). */
export const agentPaceSchema = z.object({ everyMs: z.number().int().min(1000).max(300_000) });
export type AgentPace = z.infer<typeof agentPaceSchema>;

/** On the agent's WebSocket: a frame taken (and the pace now), a frame refused, or a new pace. */
export const agentAckSchema = z.object({ ack: z.number().int().min(0), everyMs: agentPaceSchema.shape.everyMs });
export type AgentAck = z.infer<typeof agentAckSchema>;
export const agentRefusedSchema = z.object({
	refused: z.number().int().min(0).nullable(),
	reason: z.string().max(200),
});
export type AgentRefused = z.infer<typeof agentRefusedSchema>;
export const agentConsoleMessageSchema = z.union([agentAckSchema, agentRefusedSchema, agentPaceSchema]);
export type AgentConsoleMessage = z.infer<typeof agentConsoleMessageSchema>;

/**
 * Linking a server's agent asks for the console PIN. Its key goes straight into that environment's Infisical at
 * /servers/<server>/AGENT_KEY, never shown (owner decision E1 A, 6 Dec 2026), through the Mac helper: that needs the
 * project and repository whose environment it is. `show` hands the private half back once instead, for when
 * Infisical cannot be reached.
 */
const ids = z.string().regex(/^[a-z0-9-]+$/);
export const enrolAgentSchema = z.object({
	environment: agentNameSchema,
	server: agentNameSchema,
	pin: z.string().min(6).max(200),
	keyTo: z.enum(['infisical', 'show']).default('infisical'),
	projectId: ids.optional(),
	repositoryId: ids.optional(),
});
export type EnrolAgent = z.input<typeof enrolAgentSchema>;
export const enrolledAgentSchema = z.object({
	environment: z.string(),
	server: z.string(),
	publicKey: z.string(),
	/** PKCS#8, base64, only when it was asked to be shown once; never kept by the console. */
	privateKey: z.string().nullable(),
	/** Where the private half was saved instead (`/servers/<server>/AGENT_KEY`), or none when it is shown. */
	savedIn: z.string().nullable(),
});
export type EnrolledAgent = z.infer<typeof enrolledAgentSchema>;

/** Revoking a server's agent asks for the console PIN too; its key stops working at once. */
export const revokeAgentSchema = z.object({
	environment: agentNameSchema,
	server: agentNameSchema,
	pin: z.string().min(6).max(200),
});

/** One enrolled agent as Fleet reads it: when it last sent, and its latest frame (kept in memory). */
export const agentSeenSchema = z.object({
	environment: z.string(),
	server: z.string(),
	enrolledAt: z.string(),
	lastAt: z.string().nullable(),
	/** No frame for over 2 minutes after it had sent one. */
	silent: z.boolean(),
	frame: agentFrameSchema.nullable(),
});
export type AgentSeen = z.infer<typeof agentSeenSchema>;
export const agentsViewSchema = z.object({
	agents: z.array(agentSeenSchema),
	/** How often the agents send right now. */
	everyMs: z.number().int(),
});
export type AgentsView = z.infer<typeof agentsViewSchema>;

/** One server's or one container's figures over time (Fleet history, brief D1's tiers). */
export const agentHistoryQuerySchema = z.object({
	environment: agentNameSchema,
	server: agentNameSchema,
	/** A container's name, or none for the machine itself. */
	container: agentNameSchema.optional(),
	names: z
		.string()
		.regex(/^[a-z0-9_]+(,[a-z0-9_]+)*$/)
		.transform((v) => v.split(',')),
	minutes: z.coerce
		.number()
		.int()
		.min(1)
		.max(366 * 24 * 60),
});

/**
 * An environment's requests from its servers' edges (or one server's), in the shape this Mac's request log answers
 * (requestsViewSchema): Fleet's Requests/s, p95 and Errors, and the Live map's edge labels on a server environment.
 */
export const agentRequestsQuerySchema = agentHistoryQuerySchema.pick({ environment: true }).extend({
	server: agentNameSchema.optional(),
	/** Up to 7 days (Fleet's longest range): each answer reads the stored points of that span (review R2 #12). */
	minutes: z.coerce
		.number()
		.int()
		.min(1)
		.max(7 * 24 * 60),
});

/** Every container of one server at once, each line thinned to `points` (Fleet's Server page, D2.3). */
export const agentContainersQuerySchema = agentHistoryQuerySchema.omit({ container: true }).extend({
	points: z.coerce.number().int().min(2).max(500),
});
