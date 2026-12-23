/**
 * Moving the console between its own server and the Mac (Servers Anywhere brief C1, owner msg 39, 6 Dec 2026): the
 * console that holds the data hands a copy of its database over (history, alerts, the agents' pinned keys, projects
 * and settings; never a key value, and never the PIN or password, which stay each console's own) and stops taking the
 * agents' frames, so they keep them on their own disks; the other console brings the copy in and takes over. Every
 * step asks for the console PIN.
 */
import { z } from 'zod';

import { consoleModeNameSchema } from './server-mode.js';

/** `active`: this console takes the agents' frames. `moved-out`: it handed its data over and takes none. */
export const consoleMoveStateSchema = z.enum(['active', 'moved-out']);
export type ConsoleMoveState = z.infer<typeof consoleMoveStateSchema>;

/** A copy's or an upload's id: plain words. */
export const moveIdSchema = z.string().regex(/^[a-z0-9-]{8,64}$/);
const pin = z.string().min(6).max(200);
const sha256 = z.string().regex(/^[0-9a-f]{64}$/);

/**
 * GET /api/console/move/state, open (behind Cloudflare Access on a server): which console this is and whether it
 * takes the agents' frames. The tunnel script asks both consoles before it lets the Mac take the public address.
 */
export const consoleMoveBriefSchema = z.object({
	/** This console's own id, made once on its first start; a copy never carries it. */
	consoleId: z.string(),
	state: consoleMoveStateSchema,
	/** Since when it is in that state (ISO), or null for a console that never moved. */
	since: z.string().nullable(),
	/** The Mac reads Fleet from the console on its server (CONSOLE_FLEET_URL): it then cannot take the agents itself. */
	readsFleetFromServer: z.boolean(),
});
export type ConsoleMoveBrief = z.infer<typeof consoleMoveBriefSchema>;

/** A copy of a console's database, ready to fetch in parts. */
export const moveCopySchema = z.object({
	id: moveIdSchema,
	/** When it was made (ISO). */
	at: z.string(),
	/** The compressed copy's size and SHA-256. */
	bytes: z.number().int().min(1),
	sha256,
	parts: z.number().int().min(1),
	partBytes: z.number().int().min(1),
	/** Rows per table in the copy. */
	tables: z.record(z.string(), z.number().int().min(0)),
	/** Each linked agent (`environment/server`) and the last frame the copy holds from it (ISO), or null. */
	agents: z.record(z.string(), z.string().nullable()),
});
export type MoveCopy = z.infer<typeof moveCopySchema>;

/** GET /api/console/move: the whole state, for the Move screen (a session, or the Mac's Fleet reader). */
export const consoleMoveStatusSchema = consoleMoveBriefSchema.extend({
	/** Where this console runs (`CONSOLE_MODE`): the card's "Runs on", and which way a move goes. */
	runsOn: consoleModeNameSchema.default('mac'),
	/** The size of this console's database in bytes: about what a copy holds before it is compressed. */
	bytes: z.number().int().min(0).default(0),
	/** The copy this console handed over, while it can still be fetched. */
	copy: moveCopySchema.nullable(),
	/**
	 * The last copy brought in: when, from which console (and where that one ran, when the copy says), and the file its
	 * own data was saved to first.
	 */
	lastIn: z
		.object({
			at: z.string(),
			from: z.string(),
			fromRunsOn: consoleModeNameSchema.nullable().default(null),
			before: z.string(),
			tables: z.record(z.string(), z.number()),
		})
		.nullable(),
	/** Each linked agent and its last frame here. */
	agents: z.array(z.object({ environment: z.string(), server: z.string(), lastAt: z.string().nullable() })),
});
export type ConsoleMoveStatus = z.infer<typeof consoleMoveStatusSchema>;

/**
 * GET /api/console/move/address: the console's public address (the agents' `CONSOLE_URL`) and which console it reaches,
 * asked at that address. `url` is null where this console does not know it (the Mac, unless it reads Fleet from the
 * server). `reaches`: `here` (this console answered), `other` (another console answered; `other` says its state),
 * `nobody` (nothing answered), `sign-in` (Cloudflare Access asked for a sign-in this console cannot give).
 */
export const consoleMoveAddressSchema = z.object({
	url: z.string().nullable(),
	reaches: z.enum(['here', 'other', 'nobody', 'sign-in']).nullable(),
	other: z.object({ state: consoleMoveStateSchema, since: z.string().nullable() }).nullable(),
});
export type ConsoleMoveAddress = z.infer<typeof consoleMoveAddressSchema>;

/** POST /api/console/move/out, /take-back and /undo: the PIN. */
export const movePinSchema = z.object({ pin });

/**
 * POST /api/console/move/in: an upload of a copy starts with its size and SHA-256. The PIN is optional here: an upload
 * changes nothing (it is checked, shown, and brought in only by `finish`, which asks for the PIN); given, it is checked.
 */
export const moveInStartSchema = z.object({
	pin: pin.optional(),
	bytes: z
		.number()
		.int()
		.min(1)
		.max(64 * 1024 ** 3),
	sha256,
});
export const moveInStartedSchema = z.object({
	id: moveIdSchema,
	parts: z.number().int().min(1),
	partBytes: z.number().int().min(1),
});
export type MoveInStarted = z.infer<typeof moveInStartedSchema>;

/** PUT /api/console/move/in/:id/:part: one part, base64 (at most 24 MiB before encoding, within the body limit). */
export const MOVE_PART_BYTES = 24 * 1024 * 1024;
export const moveInPartSchema = z.object({ data: z.string().max(Math.ceil(MOVE_PART_BYTES / 3) * 4) });

/**
 * POST /api/console/move/in/:id/check: what a whole upload holds, before it is brought in (brief D5): who made it and
 * when, its rows, whether it is of this console's version, and each agent this console holds newer figures for.
 */
export const moveCopyFactsSchema = z.object({
	/** The console that made it, when, and where that console ran (null for a copy that does not say). */
	from: z.string(),
	madeAt: z.string(),
	runsOn: consoleModeNameSchema.nullable(),
	/** Rows per table in the copy. */
	tables: z.record(z.string(), z.number().int().min(0)),
	/** The copy's version and this console's: it can be brought in only when they are the same. */
	version: z.number().int().min(0),
	here: z.number().int().min(0),
	/** Agents whose last frame here is newer than the copy's (ISO times; the copy's is null when it has none). */
	newer: z.array(z.object({ agent: z.string(), here: z.string(), copy: z.string().nullable() })),
});
export type MoveCopyFacts = z.infer<typeof moveCopyFactsSchema>;

/** POST /api/console/move/in/:id/finish: the PIN, and whether to replace newer figures held here. */
export const moveInFinishSchema = z.object({ pin, force: z.boolean().default(false) });
export type MoveInFinish = z.input<typeof moveInFinishSchema>;

/** What bringing a copy in (or undoing it) did. */
export const moveInDoneSchema = z.object({
	/** The console the copy came from (none for an undo). */
	from: z.string().nullable(),
	tables: z.record(z.string(), z.number().int().min(0)),
	/** The file this console's own data was saved to first (data folder, `move/`). */
	before: z.string(),
});
export type MoveInDone = z.infer<typeof moveInDoneSchema>;
