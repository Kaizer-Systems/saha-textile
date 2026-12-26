import { z } from 'zod';

import { type Login, unpackLogins } from './logins.js';

/** The Cloudflare Access application that lets people in: the Zero Trust team name and the application's AUD tag. */
export interface AccessSettings {
	team: string;
	aud: string;
}

/** The program's settings, from its environment, checked once at start. */
export interface Settings {
	/** The folder holding answers.db and logins.db. */
	dataDir: string;
	/** The questions file written by scripts/ca-questionnaire/live-questions.mjs. */
	questionsFile: string;
	host: string;
	port: number;
	/** On when PORTAL_ACCESS_TEAM and PORTAL_ACCESS_AUD are set: every request but the health check needs a token. */
	access: AccessSettings | null;
	/** Everyone who can sign in to the portal, or null to keep logins.db as it is (the Mac, where it is the list). */
	logins: readonly Login[] | null;
	/** The release check's Access service token, by client ID: it may open a ten-minute session for itself. */
	linkCheck: string | null;
	/** On the Mac only: a request from this computer itself is the developer. */
	allowLocal: boolean;
	/** The portal's dev server origin, given CORS (only with allowLocal). */
	devOrigin: string | null;
}

/** A setting the program cannot start with; the message names the settings, never their values. */
export class SettingsError extends Error {}

/** Blank counts as unset. */
const blank = (value: unknown): unknown => (value === '' ? undefined : value);
const optional = <T extends z.ZodType>(schema: T) => z.preprocess(blank, schema.optional());

/** As the Release Console's CONSOLE_ACCESS_TEAM: the team name alone, as in `<team>.cloudflareaccess.com`. */
const TEAM = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** The list of logins `pnpm portal:logins` keeps in Infisical, on one line (logins.ts). */
const loginsLine = z.string().transform((line, ctx) => {
	try {
		return unpackLogins(line);
	} catch (error) {
		ctx.addIssue({ code: 'custom', message: messageOf(error) });
		return z.NEVER;
	}
});

/** One exact origin, such as `http://localhost:3215`. */
const originSchema = z.string().refine((value) => {
	try {
		return new URL(value).origin === value;
	} catch {
		return false;
	}
}, 'one exact origin, such as http://localhost:3215');

const envSchema = z
	.object({
		PORTAL_ANSWERS_DATA_DIR: z.string().min(1),
		PORTAL_ANSWERS_QUESTIONS: z.string().min(1),
		PORTAL_ANSWERS_HOST: z.preprocess(blank, z.string().default('127.0.0.1')),
		PORTAL_ANSWERS_PORT: z.preprocess(blank, z.coerce.number().int().min(0).max(65_535).default(8090)),
		PORTAL_ACCESS_TEAM: optional(z.string().regex(TEAM, 'the team name alone, as in <team>.cloudflareaccess.com')),
		PORTAL_ACCESS_AUD: optional(z.string().min(1)),
		PORTAL_LOGINS: optional(loginsLine),
		PORTAL_LINK_CHECK_CLIENT_ID: optional(z.string().min(1)),
		PORTAL_ANSWERS_ALLOW_LOCAL: optional(z.enum(['0', '1'])),
		PORTAL_ANSWERS_DEV_ORIGIN: optional(originSchema),
	})
	.superRefine((env, ctx) => {
		const team = env.PORTAL_ACCESS_TEAM !== undefined;
		const aud = env.PORTAL_ACCESS_AUD !== undefined;
		const allowLocal = env.PORTAL_ANSWERS_ALLOW_LOCAL === '1';
		const problem = (message: string) => ctx.addIssue({ code: 'custom', message });
		if (team !== aud) problem('PORTAL_ACCESS_TEAM and PORTAL_ACCESS_AUD go together: set both or neither');
		if (env.PORTAL_ANSWERS_DEV_ORIGIN !== undefined && !allowLocal)
			problem('PORTAL_ANSWERS_DEV_ORIGIN works only with PORTAL_ANSWERS_ALLOW_LOCAL=1');
		if (!team && !allowLocal)
			problem(
				'nobody could sign in: set PORTAL_ACCESS_TEAM and PORTAL_ACCESS_AUD, or PORTAL_ANSWERS_ALLOW_LOCAL=1',
			);
	});

/** The settings, or a SettingsError naming every setting it cannot use (fail closed). */
export function readSettings(env: Record<string, string | undefined>): Settings {
	const parsed = envSchema.safeParse(env);
	if (!parsed.success) throw new SettingsError(z.prettifyError(parsed.error));
	const settings = parsed.data;
	const team = settings.PORTAL_ACCESS_TEAM;
	const aud = settings.PORTAL_ACCESS_AUD;
	return {
		dataDir: settings.PORTAL_ANSWERS_DATA_DIR,
		questionsFile: settings.PORTAL_ANSWERS_QUESTIONS,
		host: settings.PORTAL_ANSWERS_HOST,
		port: settings.PORTAL_ANSWERS_PORT,
		access: team !== undefined && aud !== undefined ? { team, aud } : null,
		logins: settings.PORTAL_LOGINS ?? null,
		linkCheck: settings.PORTAL_LINK_CHECK_CLIENT_ID ?? null,
		allowLocal: settings.PORTAL_ANSWERS_ALLOW_LOCAL === '1',
		devOrigin: settings.PORTAL_ANSWERS_DEV_ORIGIN ?? null,
	};
}

/** An error's own words, for a log line. */
export function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
