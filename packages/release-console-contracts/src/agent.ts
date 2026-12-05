/**
 * The server agent (Servers Anywhere brief D1, C2): one small process per server that sends the
 * machine's and every container's figures to the console. It sends only, opens no port and takes no
 * command but "send faster" or "send slower". Every frame is signed with the server's own Ed25519 key,
 * whose public half the console pinned at enrolment.
 */
import { z } from 'zod';

const n = z.number().nullable();

/** A name for a server, an environment or a container: plain words, never a path or markup. */
export const agentNameSchema = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,62}$/);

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
});
export type AgentContainer = z.infer<typeof agentContainerSchema>;

export const agentFrameSchema = z.object({
	v: z.literal(1),
	server: agentNameSchema,
	environment: agentNameSchema,
	/**
	 * When it was read (the console refuses a frame more than 2 minutes off its own clock, or not newer than
	 * the last one it took from this server), and its number since the agent started.
	 */
	at: z.string(),
	seq: z.number().int().min(0),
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

/** Enrolling a server's agent asks for the console PIN; the answer holds the private key once. */
export const enrolAgentSchema = z.object({
	environment: agentNameSchema,
	server: agentNameSchema,
	pin: z.string().min(6).max(200),
});
export const enrolledAgentSchema = z.object({
	environment: z.string(),
	server: z.string(),
	publicKey: z.string(),
	/** PKCS#8, base64: shown once, for Infisical /servers/<name>/AGENT_KEY. Never kept by the console. */
	privateKey: z.string(),
});
export type EnrolledAgent = z.infer<typeof enrolledAgentSchema>;

/** Revoking a server's agent asks for the console PIN too; its key stops working at once. */
export const revokeAgentSchema = enrolAgentSchema;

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

/** Every container of one server at once, each line thinned to `points` (Fleet's Server page, D2.3). */
export const agentContainersQuerySchema = agentHistoryQuerySchema.omit({ container: true }).extend({
	points: z.coerce.number().int().min(2).max(500),
});
