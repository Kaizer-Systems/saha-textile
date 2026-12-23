import { type ConsoleModeName, consoleModeNameSchema } from '@saha-textile/release-console-contracts';
import { z } from 'zod';

/**
 * The settings that switch on the console's server-only parts (Servers Anywhere brief, C1). On the Mac none is set,
 * and the console behaves exactly as before. Each group is all or nothing: a group set by half stops the start
 * with a message that names what is missing. Messages name settings, never their values.
 */

/** `CONSOLE_ACCESS_*`: every request but the health check must carry a valid Cloudflare Access sign-in. */
export interface AccessSettings {
	/** The Zero Trust team name, as in `<team>.cloudflareaccess.com`. */
	team: string;
	/** The AUD tag of the people's Access application (the whole host). */
	aud: string;
	/** The AUD tag of the agents' Access application (/api/agent/* only, service tokens), or null when there is none. */
	agentAud: string | null;
	/** The Client ID of the Mac's Fleet service token, which may make `@ReaderMay()` reads without a session. */
	readerId: string | null;
}

/** `CONSOLE_INFISICAL_*`: the console's own machine identity (Universal Auth). */
export interface InfisicalSettings {
	clientId: string;
	clientSecret: string;
	projectId: string;
	/** The environment slug, such as `prod`. */
	environment: string;
	/** Where Infisical answers, without a trailing slash. */
	site: string;
	/** The folder of the console's own keys. */
	path: string;
	/**
	 * The identity may also write each server's /servers/<server> (an agent's AGENT_KEY, a layout server's names):
	 * `CONSOLE_INFISICAL_WRITES=servers`. Off by default: on Infisical's Free plan the console's identity, when it has
	 * one at all, is Viewer only, so those writes stay on the Mac (owner, 7 Dec 2026).
	 */
	writesServers: boolean;
}

/** `CONSOLE_FLEET_*`: the Mac reads Fleet from the console on the server, with an Access service token. */
export interface FleetSettings {
	/** The server console's address, https, without a trailing slash. */
	url: string;
	accessId: string;
	accessSecret: string;
}

const blankIsUnset = (value: unknown): unknown => (value === '' ? undefined : value);
const optional = <T extends z.ZodType>(schema: T) => z.preprocess(blankIsUnset, schema.optional());
const httpsAddress = z
	.url({ protocol: /^https$/, error: 'an https:// address' })
	.transform((url) => url.replace(/\/+$/, ''));

const serverEnvSchema = z.object({
	CONSOLE_MODE: z.preprocess(blankIsUnset, consoleModeNameSchema.default('mac')),
	CONSOLE_ACCESS_TEAM: optional(
		z
			.string()
			.regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/, 'the team name alone, as in <team>.cloudflareaccess.com'),
	),
	CONSOLE_ACCESS_AUD: optional(z.string().regex(/^[A-Za-z0-9]{16,128}$/, 'the Access application’s AUD tag')),
	CONSOLE_ACCESS_AGENT_AUD: optional(
		z.string().regex(/^[A-Za-z0-9]{16,128}$/, 'the agents’ Access application’s AUD tag'),
	),
	CONSOLE_ACCESS_READER_ID: optional(
		z.string().regex(/^[A-Za-z0-9._-]{8,128}$/, 'the Client ID of the Mac’s Fleet service token'),
	),
	CONSOLE_INFISICAL_CLIENT_ID: optional(z.string().min(1)),
	CONSOLE_INFISICAL_CLIENT_SECRET: optional(z.string().min(1)),
	CONSOLE_INFISICAL_PROJECT_ID: optional(z.string().min(1)),
	CONSOLE_INFISICAL_ENV: optional(z.string().regex(/^[a-z0-9][a-z0-9-]*$/, 'an environment slug such as prod')),
	CONSOLE_INFISICAL_SITE: optional(httpsAddress),
	CONSOLE_INFISICAL_PATH: optional(
		z.string().regex(/^\/(?:[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*)?$/, 'a folder path such as /release-console'),
	),
	CONSOLE_INFISICAL_WRITES: optional(z.literal('servers', { error: 'servers, or blank' })),
	CONSOLE_FLEET_URL: optional(httpsAddress),
	CONSOLE_FLEET_ACCESS_ID: optional(z.string().min(1)),
	CONSOLE_FLEET_ACCESS_SECRET: optional(z.string().min(1)),
});
type ServerEnv = z.infer<typeof serverEnvSchema>;
type SettingName = keyof ServerEnv;

/** Each group's settings: all of `needs` must be set once any of the group is. */
const GROUPS: readonly { needs: readonly SettingName[]; extra: readonly SettingName[] }[] = [
	{
		needs: ['CONSOLE_ACCESS_TEAM', 'CONSOLE_ACCESS_AUD'],
		extra: ['CONSOLE_ACCESS_AGENT_AUD', 'CONSOLE_ACCESS_READER_ID'],
	},
	{
		needs: [
			'CONSOLE_INFISICAL_CLIENT_ID',
			'CONSOLE_INFISICAL_CLIENT_SECRET',
			'CONSOLE_INFISICAL_PROJECT_ID',
			'CONSOLE_INFISICAL_ENV',
		],
		extra: ['CONSOLE_INFISICAL_SITE', 'CONSOLE_INFISICAL_PATH', 'CONSOLE_INFISICAL_WRITES'],
	},
	{ needs: ['CONSOLE_FLEET_URL', 'CONSOLE_FLEET_ACCESS_ID', 'CONSOLE_FLEET_ACCESS_SECRET'], extra: [] },
];

/** What is wrong with the groups: one sentence per group set by half. */
function halfSet(env: ServerEnv): string[] {
	return GROUPS.flatMap(({ needs, extra }) => {
		const set = [...needs, ...extra].filter((name) => env[name] !== undefined);
		const missing = needs.filter((name) => env[name] === undefined);
		return set.length > 0 && missing.length > 0
			? [`missing ${missing.join(', ')} (set: ${set.join(', ')}). Set the whole group or none of it.`]
			: [];
	});
}

/** The server-only settings, read once when the console starts. Values stay in this process. */
export class ServerSettings {
	readonly mode: ConsoleModeName;
	readonly access: AccessSettings | null;
	readonly infisical: InfisicalSettings | null;
	readonly fleet: FleetSettings | null;

	constructor(parts: {
		mode: ConsoleModeName;
		access: AccessSettings | null;
		infisical: InfisicalSettings | null;
		fleet: FleetSettings | null;
	}) {
		this.mode = parts.mode;
		this.access = parts.access;
		this.infisical = parts.infisical;
		this.fleet = parts.fleet;
	}
}

/** Reads and checks the server-only settings; a wrong or half-set group stops the start with a plain message. */
export function readServerEnv(source: Readonly<Record<string, string | undefined>>): ServerSettings {
	const parsed = serverEnvSchema.safeParse(source);
	if (!parsed.success)
		throw new Error(
			`Release Console settings: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
		);
	const env = parsed.data;
	const problems = halfSet(env);
	if (problems.length > 0) throw new Error(`Release Console settings: ${problems.join(' ')}`);
	const team = env.CONSOLE_ACCESS_TEAM;
	const aud = env.CONSOLE_ACCESS_AUD;
	const clientId = env.CONSOLE_INFISICAL_CLIENT_ID;
	const clientSecret = env.CONSOLE_INFISICAL_CLIENT_SECRET;
	const projectId = env.CONSOLE_INFISICAL_PROJECT_ID;
	const environment = env.CONSOLE_INFISICAL_ENV;
	const url = env.CONSOLE_FLEET_URL;
	const accessId = env.CONSOLE_FLEET_ACCESS_ID;
	const accessSecret = env.CONSOLE_FLEET_ACCESS_SECRET;
	return new ServerSettings({
		mode: env.CONSOLE_MODE,
		access:
			team && aud
				? {
						team,
						aud,
						agentAud: env.CONSOLE_ACCESS_AGENT_AUD ?? null,
						readerId: env.CONSOLE_ACCESS_READER_ID ?? null,
					}
				: null,
		infisical:
			clientId && clientSecret && projectId && environment
				? {
						clientId,
						clientSecret,
						projectId,
						environment,
						site: env.CONSOLE_INFISICAL_SITE ?? 'https://app.infisical.com',
						path: env.CONSOLE_INFISICAL_PATH ?? '/release-console',
						writesServers: env.CONSOLE_INFISICAL_WRITES === 'servers',
					}
				: null,
		fleet: url && accessId && accessSecret ? { url, accessId, accessSecret } : null,
	});
}

/** `CONSOLE_MODE` alone, for the pieces made outside Nest's wiring (the Mac helper's client). */
export function consoleMode(source: Readonly<Record<string, string | undefined>>): ConsoleModeName {
	const parsed = serverEnvSchema.shape.CONSOLE_MODE.safeParse(source['CONSOLE_MODE']);
	if (!parsed.success) throw new Error('Release Console settings: CONSOLE_MODE must be mac or server.');
	return parsed.data;
}

/** The three names that make the Mac read Fleet from the console on its server. */
const FLEET_NAMES = ['CONSOLE_FLEET_URL', 'CONSOLE_FLEET_ACCESS_ID', 'CONSOLE_FLEET_ACCESS_SECRET'] as const;

/**
 * The settings with the Mac's Fleet reader from its key file added (owner, 7 Dec 2026: CONSOLE_FLEET_* live in
 * Infisical /release-console, which `pnpm console:env` copies into the key file). All three filled with an https
 * address, or nothing: the owner may store the service token before the server exists, and Fleet then stays on this
 * Mac. Never on the console's own server (it would read Fleet from itself), and never over a setting given to the
 * process. Read once at start, as the other settings are.
 */
export function withFleetKeys(
	source: Readonly<Record<string, string | undefined>>,
	keys: ReadonlyMap<string, string> | null,
): Record<string, string | undefined> {
	const given = FLEET_NAMES.map((name) => keys?.get(name) ?? '');
	const usable =
		consoleMode(source) === 'mac' &&
		FLEET_NAMES.every((name) => !source[name]) &&
		given.every((value) => value !== '') &&
		httpsAddress.safeParse(given[0]).success;
	return usable
		? { ...source, ...Object.fromEntries(FLEET_NAMES.map((name, i) => [name, given[i]])) }
		: { ...source };
}
