import { z } from 'zod';

/**
 * MongoDB connection config for the self-hosted Docker MongoDB 9.0.4 replica set (`rs0`), the same profile locally and
 * in prod (never Atlas). Credentials are taken RAW from env and percent-encoded at runtime via encodeURIComponent (so a
 * literal `@` becomes `%40`), then the `mongodb://` URI is assembled. Alternatively a full pre-encoded MONGODB_URI may
 * be provided and is used verbatim (it must include `replicaSet=rs0`); its database applies when MONGODB_DB_NAME is
 * not set.
 *
 * Members (S-02, owner pick R3-C a): one member is MONGODB_HOST and MONGODB_PORT, connected directly, as launch runs a
 * one-member set. Once the layout lists the set's members in MONGODB_HOSTS (`host:port,host:port`, three members on
 * three servers), the address names them all as seeds and drops `directConnection`, so the driver finds the primary
 * and follows a new one after an election. Writes keep `w: majority` and retry once; reads stay on the primary and
 * retry once; server selection waits up to 30 seconds, longer than an election (about 10 to 12 seconds).
 */
const PORT = z.coerce.number().int().min(1).max(65_535);

/** `host:port`, or `[ipv6]:port`. */
const MEMBER = /^(?:\[([^\]]+)\]|([^:\s[\],/]+)):(\d+)$/;

export interface MongoMember {
	host: string;
	port: number;
}

/** MONGODB_HOSTS: the members as the layout writes them, comma-separated `host:port`. Empty means one member. */
const MemberList = z
	.string()
	.optional()
	.transform((value, context): MongoMember[] | undefined => {
		const entries = (value ?? '')
			.split(',')
			.map((entry) => entry.trim())
			.filter(Boolean);
		if (!entries.length) return undefined;
		const members: MongoMember[] = [];
		for (const entry of entries) {
			const match = MEMBER.exec(entry);
			const port = PORT.safeParse(match?.[3]);
			if (!match || !port.success) {
				context.addIssue({
					code: 'custom',
					message: `"${entry}" is not a MongoDB member address (host:port).`,
				});
				return z.NEVER;
			}
			members.push({ host: (match[1] ?? match[2]) as string, port: port.data });
		}
		return members;
	});

/** Longer than an election, so a save or read started during one waits for the new primary instead of failing. */
export const SERVER_SELECTION_TIMEOUT_MS = 30_000;

const EnvSchema = z.object({
	MONGODB_URI: z.string().min(1).optional(),
	MONGODB_HOST: z.string().min(1).default('127.0.0.1'),
	MONGODB_PORT: PORT.default(27017),
	MONGODB_HOSTS: MemberList,
	MONGODB_USERNAME: z.string().min(1).optional(),
	MONGODB_PASSWORD: z.string().min(1).optional(),
	MONGODB_REPLICA_SET: z.string().min(1).default('rs0'),
	MONGODB_DB_NAME: z.string().min(1).default('saha_textile_local'),
	MONGODB_APP_NAME: z.string().min(1).optional(),
});

export interface MongoConfig {
	uri: string;
	dbName: string;
}

/**
 * A developer machine's test login (scripts/secrets/test-login.mjs). MongoDB cannot limit a login by
 * database name, so it may read, write and drop any database on that machine; here it is held to
 * test databases, so a run that forgets MONGODB_DB_NAME can never reach the working database.
 */
export const TEST_LOGIN = 'saha_textile_tests';

/** A test database: a name ending in _it, _e2e or _test, or one of those followed by more words. */
export const TEST_DATABASE_NAME = /_(it|e2e|test)(_[a-z0-9_]+)?$/;

/** The database named in a `mongodb://` address, if any. */
function databaseInUri(uri: string): string | undefined {
	const name = /^mongodb(?:\+srv)?:\/\/[^/]+\/([^?]+)/.exec(uri)?.[1];
	return name ? decodeURIComponent(name) : undefined;
}

/** The login named in a `mongodb://` address, if any. */
function loginInUri(uri: string): string | undefined {
	const user = /^mongodb(?:\+srv)?:\/\/([^:@/]+)(?::[^@/]*)?@/.exec(uri)?.[1];
	return user ? decodeURIComponent(user) : undefined;
}

function refuseTestLoginOutsideTests(login: string | undefined, dbName: string): void {
	if (login === TEST_LOGIN && !TEST_DATABASE_NAME.test(dbName)) {
		throw new Error(
			`MongoDB config refused: the test login may only open a test database (a name ending in _it, _e2e or _test), not ${dbName}.`,
		);
	}
}

export function buildMongoConfig(env: NodeJS.ProcessEnv = process.env): MongoConfig {
	const parsed = EnvSchema.parse({
		// Blank strings in .env mean "unset" — let defaults/optionals apply.
		MONGODB_URI: env.MONGODB_URI || undefined,
		MONGODB_HOST: env.MONGODB_HOST || undefined,
		MONGODB_PORT: env.MONGODB_PORT || undefined,
		MONGODB_HOSTS: env.MONGODB_HOSTS || undefined,
		MONGODB_USERNAME: env.MONGODB_USERNAME || undefined,
		MONGODB_PASSWORD: env.MONGODB_PASSWORD || undefined,
		MONGODB_REPLICA_SET: env.MONGODB_REPLICA_SET || undefined,
		MONGODB_DB_NAME: env.MONGODB_DB_NAME || undefined,
		MONGODB_APP_NAME: env.MONGODB_APP_NAME || undefined,
	});

	if (parsed.MONGODB_URI) {
		// Without MONGODB_DB_NAME, the database the address names, never the working default.
		const dbName =
			(env.MONGODB_DB_NAME ? parsed.MONGODB_DB_NAME : databaseInUri(parsed.MONGODB_URI)) ??
			parsed.MONGODB_DB_NAME;
		refuseTestLoginOutsideTests(loginInUri(parsed.MONGODB_URI), dbName);
		return { uri: parsed.MONGODB_URI, dbName };
	}

	// Local dev runs the Docker replica set without auth; deployed profiles set
	// both username and password (never just one).
	if (!parsed.MONGODB_USERNAME !== !parsed.MONGODB_PASSWORD) {
		throw new Error('MongoDB config invalid: set both MONGODB_USERNAME and MONGODB_PASSWORD, or neither.');
	}

	refuseTestLoginOutsideTests(parsed.MONGODB_USERNAME, parsed.MONGODB_DB_NAME);

	const auth =
		parsed.MONGODB_USERNAME && parsed.MONGODB_PASSWORD
			? `${encodeURIComponent(parsed.MONGODB_USERNAME)}:${encodeURIComponent(parsed.MONGODB_PASSWORD)}@` // '@' -> '%40'
			: '';

	const members = parsed.MONGODB_HOSTS ?? [{ host: parsed.MONGODB_HOST, port: parsed.MONGODB_PORT }];
	const seeds = members.map(({ host, port }) => `${host.includes(':') ? `[${host}]` : host}:${port}`).join(',');
	const params = new URLSearchParams({
		replicaSet: parsed.MONGODB_REPLICA_SET,
		// One member: connected directly, as launch runs a one-member set. Several: seeds, so the primary is found.
		...(members.length === 1 ? { directConnection: 'true' } : {}),
		retryWrites: 'true',
		retryReads: 'true',
		w: 'majority',
		serverSelectionTimeoutMS: String(SERVER_SELECTION_TIMEOUT_MS),
	});
	if (parsed.MONGODB_APP_NAME) params.set('appName', parsed.MONGODB_APP_NAME);

	const uri = `mongodb://${auth}${seeds}/${parsed.MONGODB_DB_NAME}?${params.toString()}`;
	return { uri, dbName: parsed.MONGODB_DB_NAME };
}
