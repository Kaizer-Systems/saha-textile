import { HttpException, Injectable } from '@nestjs/common';
import { envNameSchema } from '@saha-textile/release-console-contracts';
import { z } from 'zod';

import { type InfisicalSettings, ServerSettings } from './server-env.js';

const TIMEOUT_MS = 10_000;
/** A token is used until this long before Infisical says it ends. */
const RENEW_EARLY_S = 60;

/** Infisical refused or could not be reached; the message is safe to show and never holds a value. */
export class InfisicalError extends HttpException {}

const loginSchema = z.object({ accessToken: z.string().min(1), expiresIn: z.number().nonnegative() });
const secretsSchema = z.object({
	secrets: z.array(
		z.object({ secretKey: z.string(), secretValue: z.string(), secretValueHidden: z.boolean().optional() }),
	),
});
const namesSchema = z.object({ secrets: z.array(z.object({ secretKey: z.string() })) });
const foldersSchema = z.object({ folders: z.array(z.object({ name: z.string() })) });
const folderMadeSchema = z.object({ folder: z.object({ name: z.string() }) });
const savedSchema = z.union([
	z.object({ secret: z.object({ secretKey: z.string() }) }),
	z.object({ approval: z.object({ id: z.string() }) }),
]);
/** A server's folder name under /servers: lower case, digits and dashes, as server names are. */
const serverNameSchema = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/);

/**
 * The console's own Infisical machine identity (Universal Auth), on only when `CONSOLE_INFISICAL_CLIENT_ID`,
 * `_CLIENT_SECRET`, `_PROJECT_ID` and `_ENV` are set: on its server the console reads its keys with it instead of a
 * key file, and, when allowed (`CONSOLE_INFISICAL_WRITES=servers`), saves a server's own secrets (an agent's key, a
 * layout server's names) under /servers/<server> of its environment's project. Values and the access token
 * stay in this process's memory; they are never written to disk, logged or put in a message.
 *
 * Infisical's REST API as documented at infisical.com/docs/api-reference, read 6 Dec 2026 (OpenAPI document 0.0.1):
 * POST /api/v1/auth/universal-auth/login · GET /api/v4/secrets · POST and PATCH /api/v4/secrets/{secretName} ·
 * GET and POST /api/v2/folders.
 */
@Injectable()
export class InfisicalIdentity {
	private session: { token: string; until: number } | null = null;

	constructor(private readonly settings: ServerSettings) {}

	available(): boolean {
		return this.settings.infisical !== null;
	}

	/** Where the console's keys are read from, for the Connections page: never a value. */
	where(): string {
		const c = this.config();
		return `Infisical · ${c.environment} · ${c.path} (the console's machine identity)`;
	}

	/** The console's own keys, read from its folder. Hidden values (no permission to read them) are left out. */
	async readKeys(): Promise<Record<string, string>> {
		const c = this.config();
		const { secrets } = await this.call(
			c,
			'read the console’s keys',
			'GET',
			`/api/v4/secrets?${new URLSearchParams({
				projectId: c.projectId,
				environment: c.environment,
				secretPath: c.path,
				viewSecretValue: 'true',
				expandSecretReferences: 'true',
				includeImports: 'false',
				recursive: 'false',
			}).toString()}`,
			undefined,
			secretsSchema,
		);
		return Object.fromEntries(
			secrets.filter((s) => s.secretValueHidden !== true).map((s) => [s.secretKey, s.secretValue]),
		);
	}

	/**
	 * Whether the identity may write each server's /servers/<server> (`CONSOLE_INFISICAL_WRITES=servers`). Off unless
	 * set: on Infisical's Free plan the console's identity is Viewer only, so those writes stay on the Mac.
	 */
	writesServers(): boolean {
		return this.settings.infisical?.writesServers === true;
	}

	/**
	 * Saves one secret of a server in its environment's own project at /servers/<server> (an agent's AGENT_KEY), making
	 * /servers and /servers/<server> first when they are missing, and changing the secret when it is already there.
	 */
	async writeServerSecret(
		place: { projectId: string; environment: string },
		server: string,
		name: string,
		value: string,
	): Promise<{ folder: string }> {
		return this.writeIn({ ...this.config(), ...place }, server, name, value);
	}

	/**
	 * Run › Layout on the console's server: one of a layout server's names (SSH_HOST, SSH_KNOWN_HOSTS, PRIVATE_IP,
	 * DEPLOY_SSH_KEY) in its environment's own project at /servers/<server>, which the deploy reads (brief A8).
	 */
	async writeLayoutName(
		projectId: string,
		environment: string,
		server: string,
		name: string,
		value: string,
	): Promise<{ folder: string }> {
		return this.writeIn({ ...this.config(), projectId, environment }, server, name, value);
	}

	/**
	 * Run › Layout on the console's server: an environment's /servers folders in its own project, each with the names
	 * it holds (never a value), as the Mac helper's name reader answers them; a folder Infisical refuses is an error.
	 */
	async serverFolders(
		projectId: string,
		environment: string,
	): Promise<{
		folders: { folder: string; rows: { name: string; state: 'set' }[] }[];
		errors: { folder: string }[];
	}> {
		const c = { ...this.config(), projectId, environment };
		let names: string[];
		try {
			const { folders } = await this.call(
				c,
				'list the servers’ folders',
				'GET',
				`/api/v2/folders?${new URLSearchParams({ projectId, environment, path: '/servers' }).toString()}`,
				undefined,
				foldersSchema,
			);
			names = folders.map((f) => f.name).filter((n) => serverNameSchema.safeParse(n).success);
		} catch {
			return { folders: [], errors: [{ folder: 'servers' }] };
		}
		const folders = [];
		for (const name of names) {
			const { secrets } = await this.call(
				c,
				`look in /servers/${name}`,
				'GET',
				`/api/v4/secrets?${new URLSearchParams({
					projectId,
					environment,
					secretPath: `/servers/${name}`,
					viewSecretValue: 'false',
					expandSecretReferences: 'false',
					includeImports: 'false',
					recursive: 'false',
				}).toString()}`,
				undefined,
				namesSchema,
			);
			folders.push({
				folder: `servers/${name}`,
				rows: secrets.map((s) => ({ name: s.secretKey, state: 'set' as const })),
			});
		}
		return { folders, errors: [] };
	}

	private async writeIn(
		c: InfisicalSettings,
		server: string,
		name: string,
		value: string,
	): Promise<{ folder: string }> {
		if (!serverNameSchema.safeParse(server).success)
			throw new InfisicalError('A server name is lower-case letters, digits and dashes.', 400);
		if (!envNameSchema.safeParse(name).success)
			throw new InfisicalError('A secret name is capitals, digits and underscores, starting with a letter.', 400);
		if (value === '') throw new InfisicalError('A secret needs a value.', 400);
		const folder = `/servers/${server}`;
		await this.ensureFolder(c, '/', 'servers');
		await this.ensureFolder(c, '/servers', server);
		const { secrets } = await this.call(
			c,
			`look in ${folder}`,
			'GET',
			`/api/v4/secrets?${new URLSearchParams({
				projectId: c.projectId,
				environment: c.environment,
				secretPath: folder,
				viewSecretValue: 'false',
				expandSecretReferences: 'false',
				includeImports: 'false',
				recursive: 'false',
			}).toString()}`,
			undefined,
			namesSchema,
		);
		const there = secrets.some((s) => s.secretKey === name);
		const saved = await this.call(
			c,
			`save ${name} in ${folder}`,
			there ? 'PATCH' : 'POST',
			`/api/v4/secrets/${encodeURIComponent(name)}`,
			{
				projectId: c.projectId,
				environment: c.environment,
				secretPath: folder,
				secretValue: value,
				type: 'shared',
			},
			savedSchema,
		);
		if ('approval' in saved)
			throw new InfisicalError(
				`Infisical holds the change to ${name} in ${folder} for approval. Approve it in Infisical, then try again.`,
				409,
			);
		return { folder };
	}

	private config(): InfisicalSettings {
		const c = this.settings.infisical;
		if (c === null)
			throw new InfisicalError('The console has no Infisical machine identity on this computer.', 409);
		return c;
	}

	private async ensureFolder(c: InfisicalSettings, path: string, name: string): Promise<void> {
		const { folders } = await this.call(
			c,
			`list the folders in ${path}`,
			'GET',
			`/api/v2/folders?${new URLSearchParams({ projectId: c.projectId, environment: c.environment, path }).toString()}`,
			undefined,
			foldersSchema,
		);
		if (folders.some((f) => f.name === name)) return;
		await this.call(
			c,
			`make the folder ${name} in ${path}`,
			'POST',
			'/api/v2/folders',
			{ projectId: c.projectId, environment: c.environment, name, path },
			folderMadeSchema,
		);
	}

	/** Signs in with the client id and secret, or reuses the token until shortly before it ends. */
	private async token(c: InfisicalSettings): Promise<string> {
		if (this.session !== null && Date.now() < this.session.until) return this.session.token;
		const login = await this.send(
			c,
			'sign in',
			'POST',
			'/api/v1/auth/universal-auth/login',
			{ clientId: c.clientId, clientSecret: c.clientSecret },
			loginSchema,
			null,
		);
		this.session = {
			token: login.accessToken,
			until: Date.now() + Math.max(0, login.expiresIn - RENEW_EARLY_S) * 1000,
		};
		return login.accessToken;
	}

	private async call<T>(
		c: InfisicalSettings,
		step: string,
		method: 'GET' | 'POST' | 'PATCH',
		path: string,
		body: unknown,
		schema: z.ZodType<T>,
	): Promise<T> {
		return this.send(c, step, method, path, body, schema, await this.token(c));
	}

	private async send<T>(
		c: InfisicalSettings,
		step: string,
		method: 'GET' | 'POST' | 'PATCH',
		path: string,
		body: unknown,
		schema: z.ZodType<T>,
		token: string | null,
	): Promise<T> {
		let res: Response;
		try {
			res = await fetch(`${c.site}${path}`, {
				method,
				headers: {
					accept: 'application/json',
					...(token === null ? {} : { authorization: `Bearer ${token}` }),
					...(body === undefined ? {} : { 'content-type': 'application/json' }),
				},
				body: body === undefined ? undefined : JSON.stringify(body),
				signal: AbortSignal.timeout(TIMEOUT_MS),
			});
		} catch {
			throw new InfisicalError(`Infisical could not be reached to ${step}.`, 502);
		}
		// A token Infisical no longer takes is dropped, so the next call signs in again.
		if (res.status === 401) this.session = null;
		if (!res.ok) throw new InfisicalError(`Infisical answered ${res.status} to ${step}.`, 502);
		const parsed = schema.safeParse(await res.json().catch(() => null));
		if (!parsed.success)
			throw new InfisicalError(`Infisical answered “${step}” in a shape the console does not know.`, 502);
		return parsed.data;
	}
}
