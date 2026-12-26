import { z } from 'zod';

import { projectSchema, rotationStateSchema } from '@saha-textile/release-console-contracts';

/** A PIN or password as it is kept: salted and hashed, never itself. */
export const secretHashSchema = z.object({ salt: z.string(), hash: z.string() });
export type SecretHash = z.infer<typeof secretHashSchema>;

/**
 * The lock as it was kept before accounts (25 Dec 2026): one PIN, password and lock for everybody. Read once, to make
 * the console's first account of it (console-store.ts), then gone from the state.
 */
export const oldLockSchema = z.object({
	pin: secretHashSchema.nullable().default(null),
	password: secretHashSchema.nullable().default(null),
	preferred: z.enum(['pin', 'password']).default('pin'),
	lock: z
		.object({ failures: z.number().int().nonnegative(), lockedUntil: z.string().nullable() })
		.default({ failures: 0, lockedUntil: null }),
});

/**
 * The console's state, kept in its database. It holds projects and key links; key values stay in
 * Infisical, and people with their PINs in the accounts table (accounts-store.ts).
 */
export const consoleFileSchema = z.object({
	version: z.literal(1),
	workspaces: z.array(z.string()).default([]),
	projects: z.array(projectSchema).default([]),
	/**
	 * Which environment a cloud resource belongs to, set by the owner (owner, 23 Nov): per
	 * `project/repository`, a resource key (`do:droplet:<id>`, `do:database:<id>`, `do:spaces:<bucket>`,
	 * `do:k8s:<id>`, `do:app:<id>`) → one of that repository's environment names.
	 */
	envTags: z.record(z.string(), z.record(z.string(), z.string())).default({}),
	/**
	 * Per `project/repository`, per environment: what secret rotations left behind (Release Path brief,
	 * Part 3): values waiting for a deploy with rotation, old keys kept 30 days, the last change. Names
	 * and dates only; the values live in Infisical.
	 */
	rotations: z.record(z.string(), z.record(z.string(), rotationStateSchema)).default({}),
});
export type ConsoleFile = z.infer<typeof consoleFileSchema>;

export const emptyConsoleFile = (): ConsoleFile => ({
	version: 1,
	workspaces: [],
	projects: [],
	envTags: {},
	rotations: {},
});
