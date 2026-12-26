/**
 * Where the console runs (Servers Anywhere brief, C1): on the owner's Mac, as today, or on its own server behind
 * Cloudflare Access. The server-only parts stay off on the Mac and are each switched on by their own settings.
 */
import { z } from 'zod';

import { isRealDay } from './india-time.js';

/** `CONSOLE_MODE`: `mac` (the default) or `server`. */
export const consoleModeNameSchema = z.enum(['mac', 'server']);
export type ConsoleModeName = z.infer<typeof consoleModeNameSchema>;

/** GET /api/console/mode: which server-only parts are on. Never a key or a value, only yes or no. */
export const consoleModeSchema = z.object({
	mode: consoleModeNameSchema,
	/** The Mac helper can be used: Mac mode, and the helper has written its key. */
	helper: z.boolean(),
	/** The console reads its keys from Infisical with its own machine identity. */
	infisical: z.boolean(),
	/**
	 * That identity may also write each server's /servers/<server> (an agent's key). Off on Infisical's Free plan,
	 * where the console has no identity or a Viewer one: those writes are made from the console on the Mac.
	 */
	infisicalWrites: z.boolean().default(false),
	/** Every request but the health check must carry a valid Cloudflare Access sign-in. */
	access: z.boolean(),
	/** The Mac reads Fleet from the console on the server, through Access. */
	fleetFromServer: z.boolean(),
	/** Today in India by this API's clock: what the calendars of the connections and code pages offer. */
	today: z.string().refine(isRealDay).optional(),
});
export type ConsoleMode = z.infer<typeof consoleModeSchema>;
