/**
 * What one push alert carries to a device (Servers Anywhere brief D5). It has a file and a package path of its own
 * (`@saha-textile/release-console-contracts/push-message`) because the console's service worker reads it: written
 * with `zod/mini`, whose pieces are separate functions, a bundle keeps only the few this schema uses, so the worker
 * validates every push without carrying the rest of zod or the other contracts. `devices.ts` re-exports it, so the
 * package's index offers the same names.
 */
import { z } from 'zod/mini';

/** How loud an alert is: red alerts are critical, amber ones warnings; deploy news is info. */
export const pushLevelSchema = z.enum(['critical', 'warning', 'info']);
export type PushLevel = z.infer<typeof pushLevelSchema>;

/** A button on a notification, where the system shows them (Android, Windows, Chrome on a Mac). */
export const pushActionSchema = z.enum(['acknowledge', 'open', 'snooze']);
export type PushAction = z.infer<typeof pushActionSchema>;

/**
 * What one push carries to the device's service worker, encrypted for that device only. `show` draws or replaces the
 * notification with this tag (one alert, one notification); `clear` removes it everywhere when the alert ends.
 */
export const pushMessageSchema = z.object({
	v: z.literal(1),
	kind: z.enum(['show', 'clear']),
	tag: z.string().check(z.minLength(1), z.maxLength(64)),
	title: z.string().check(z.maxLength(120)),
	body: z.string().check(z.maxLength(240)),
	level: pushLevelSchema,
	/** The page a tap opens: the alert itself. */
	url: z.string().check(z.startsWith('/'), z.maxLength(400)),
	actions: z.array(pushActionSchema).check(z.maxLength(3)),
	/** Lets the notification's Acknowledge and Snooze buttons act on this one alert, without a session. */
	token: z.nullable(z.string().check(z.maxLength(400))),
	/** Open alerts, for the app icon's count. */
	badge: z.int().check(z.nonnegative()),
	/** A quiet replacement (no sound or vibration), as a clear on a system that must always show something. */
	quiet: z._default(z.boolean(), false),
});
export type PushMessage = z.infer<typeof pushMessageSchema>;
