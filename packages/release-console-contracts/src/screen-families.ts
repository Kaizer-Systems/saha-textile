/**
 * The remaining screen families' live pieces (round of 7 December 2026, part G, frames G-01 to G-11): what the console
 * API reads for Overview, Job logs, Dependencies, Images, APM's release flags, Uptime and Health, Database, Job
 * queues with the nightly backups, and Switches. Every figure is read from GitHub, the npm registry, GHCR, MongoDB, the
 * Mac helper, the servers' agents, the shop API's operations address or the console's own history of its checks; a
 * figure nothing measured is null, and the screens draw the kit's empty state for it.
 */
import { z } from 'zod';

import { vendorAnswer } from './projects.js';

/* ----- the console's own history of its checks ----- */

/** One result of a check, as the kit's heartbeat bar draws it: passed, slow, failed or nothing to check. */
export const checkBeatSchema = z.enum(['ok', 'slow', 'failed', 'none']);
export type CheckBeat = z.infer<typeof checkBeatSchema>;
/** How many results the console keeps of each check (the approved rows of 60 beats). */
export const CHECKS_KEPT = 60;
export const checkBeatsSchema = z.array(checkBeatSchema).max(CHECKS_KEPT);

/** The check of an address (Uptime), of this computer's stack, or of an environment's servers. */
export const uptimeCheckId = (url: string): string => `uptime:${url}`;
export const environmentCheckId = (environment: string): string => `env:${environment}`;
export const healthCheckId = (part: string): string => `health:${part}`;
export const LOCAL_STACK_CHECK = 'uptime:local';
export const CONTAINERS_CHECK = 'containers:local';
export const ALERTS_CHECK = 'alerts';

/** Checks' last results, oldest first, padded with `none` to 60 in front. */
export const checksViewSchema = z.object({
	checks: z.array(z.object({ id: z.string(), beats: checkBeatsSchema, lastAt: z.string().nullable() })),
});
export type ChecksView = z.infer<typeof checksViewSchema>;

/* ----- G-01 Overview ----- */

const share = z.number().min(0).max(100).nullable();
export const overviewEnvironmentSchema = z.object({
	name: z.string(),
	label: z.string(),
	/** `live` its agent (or this computer) answers; `silent` its agents went quiet; `none` no server yet. */
	state: z.enum(['live', 'silent', 'none', 'down']),
	/** "this Mac", the server's name, or "no server yet". */
	who: z.string(),
	/** Memory, CPU and disk in percent (the ring is memory), null when nothing is read. */
	ram: share,
	cpu: share,
	disk: share,
	/** Its first domain, and when its agents last sent while they are silent. */
	domain: z.string().nullable(),
	silentSince: z.string().nullable(),
	/** This computer's shop API as `/health/ready` answers it ("ok", "degraded", "not running"); null for a server. */
	shop: z.string().nullable(),
	beats: checkBeatsSchema,
});
export type OverviewEnvironment = z.infer<typeof overviewEnvironmentSchema>;

export const overviewSchema = z.object({
	readAt: z.string(),
	/** Containers up of all read (this Mac's, and each server's that its agent sends), and those in trouble. */
	orb: z.object({
		up: z.number().int(),
		total: z.number().int(),
		warnings: z.number().int(),
		unread: z.boolean(),
		note: z.string().nullable(),
	}),
	/** The servers' edges over the last five minutes, from their agents; null where no agent sends requests. */
	requests: z.object({
		/** Each environment's requests a second over the minutes its agents covered, added up. */
		perSecond: z.number().nullable(),
		/** The slowest minute's p95 (the agents send a p95 a minute, not the requests' own times). */
		p95: z.number().nullable(),
		errorShare: z.number().nullable(),
	}),
	containers: z.object({ up: z.number().int(), total: z.number().int(), where: z.string(), beats: checkBeatsSchema }),
	alerts: z.object({
		open: z.number().int(),
		line: z.string(),
		tone: z.enum(['g', 'a', 'r']),
		beats: checkBeatsSchema,
	}),
	mac: z.object({ ram: share, cpu: share, disk: share }),
	environments: z.array(overviewEnvironmentSchema),
});
export type Overview = z.infer<typeof overviewSchema>;
export const overviewAnswerSchema = vendorAnswer(overviewSchema);

/* ----- G-02 Ship › Job logs ----- */

/** A finished job's whole log, a bar a minute (UTC minute start in ms), and its error lines with their step. */
export const jobLogFiguresSchema = z.object({
	run: z.number().int(),
	conclusion: z.string(),
	lines: z.number().int(),
	bins: z.array(z.object({ t: z.number(), lines: z.number().int(), errors: z.number().int() })),
	errors: z.array(z.object({ step: z.string(), at: z.string(), text: z.string() })),
});
export type JobLogFigures = z.infer<typeof jobLogFiguresSchema>;
export const jobLogFiguresAnswerSchema = vendorAnswer(jobLogFiguresSchema);

/* ----- G-03 Ship › Dependencies ----- */

export const behindSchema = z.enum(['major', 'minor', 'patch']);
export type Behind = z.infer<typeof behindSchema>;
/**
 * Every dependency the lockfile pins behind the registry's latest, as pnpm outdated reads it: the lockfile of the
 * newest commit CI ran (`ref` its branch), the repository's default branch when nothing ran yet.
 */
export const outdatedSchema = z.object({
	readAt: z.string(),
	ref: z.string(),
	packages: z.array(z.object({ name: z.string(), current: z.string(), latest: z.string(), behind: behindSchema })),
});
export type Outdated = z.infer<typeof outdatedSchema>;
export const outdatedAnswerSchema = vendorAnswer(outdatedSchema);

/* ----- G-04 Images ----- */

/** The repository's container images on GHCR: the newest version's tag, digest and size (its layers, compressed). */
export const ghcrImagesSchema = z.object({
	images: z.array(
		z.object({
			name: z.string(),
			tag: z.string().nullable(),
			digest: z.string(),
			bytes: z.number().nullable(),
			updatedAt: z.string(),
			url: z.string(),
		}),
	),
});
export type GhcrImages = z.infer<typeof ghcrImagesSchema>;
export const ghcrImagesAnswerSchema = vendorAnswer(ghcrImagesSchema);

/* ----- G-05 Watch › APM ----- */

/**
 * An environment's releases (deploy.yml's tags), oldest first: the tag's short name, when it went live, its commit, and
 * what changed since the release before (its hover).
 */
export const releaseFlagsSchema = z.object({
	environment: z.string(),
	flags: z.array(z.object({ name: z.string(), at: z.string(), commit: z.string(), changes: z.string() })),
});
export type ReleaseFlags = z.infer<typeof releaseFlagsSchema>;
export const releaseFlagsAnswerSchema = vendorAnswer(releaseFlagsSchema);

/* ----- G-08 Database ----- */

/** Connections, the cache's hits and the replica set of an environment's MongoDB; null where it is not read. */
export const databaseRingsSchema = z.object({
	environment: z.string(),
	/** "this Mac" or the server's name. */
	where: z.string(),
	version: z.string().nullable(),
	open: z.number().int().nullable(),
	free: z.number().int().nullable(),
	/** Pages found in the cache of pages asked for since MongoDB started, in percent. */
	cacheHit: z.number().min(0).max(100).nullable(),
	members: z.array(z.object({ name: z.string(), state: z.string(), healthy: z.boolean() })).nullable(),
	upSeconds: z.number().nullable(),
});
export type DatabaseRings = z.infer<typeof databaseRingsSchema>;
export const databaseRingsAnswerSchema = vendorAnswer(databaseRingsSchema);

/* ----- G-10 Run › Data: nightly backups ----- */

/** One night's backup on a server, as its agent reported it: done, or failed with its one line of why. */
export const backupEventSchema = z.object({ at: z.string(), ok: z.boolean(), reason: z.string().nullable() });
export type BackupEvent = z.infer<typeof backupEventSchema>;
export const backupsViewSchema = z.object({
	environment: z.string(),
	/** Each server that keeps a nightly backup, its last results newest first. */
	servers: z.array(z.object({ server: z.string(), events: z.array(backupEventSchema) })),
});
export type BackupsView = z.infer<typeof backupsViewSchema>;
export const backupsViewAnswerSchema = vendorAnswer(backupsViewSchema);

/* ----- G-11 Run › Switches ----- */

/**
 * The shop's message kill switches (Settings › Communications' channel × kind), as the shop API's operations address
 * answers them: on or off each, and when it was changed; a pair never saved follows its default (on).
 */
export const opsSwitchesSchema = z.object({
	at: z.string(),
	switches: z.array(
		z.object({
			channel: z.string(),
			category: z.string(),
			enabled: z.boolean(),
			updatedAt: z.string().nullable(),
		}),
	),
	/**
	 * The shop's saved settings that cannot be read, so what needs them waits: each one's key and the names inside it,
	 * never a value. An environment whose release does not answer it yet reads as none.
	 */
	unreadableSettings: z.array(z.object({ setting: z.string(), names: z.array(z.string()) })).default([]),
});
export type OpsSwitchesView = z.infer<typeof opsSwitchesSchema>;
export const opsSwitchesAnswerSchema = vendorAnswer(opsSwitchesSchema);
