import { z } from 'zod';

/**
 * One line of the admin's bell, and the number it says: how many items wait, how full the storage is, or 1 for a line
 * without a number. `line` names what the line is about (`worklist`, `stock-late-<order>`), never its words.
 */
export const BellLine = z
	.object({
		line: z
			.string()
			.min(1)
			.max(160)
			.regex(/^[\w.:-]+$/),
		count: z.number().int().nonnegative(),
	})
	.strict();
export type BellLine = z.infer<typeof BellLine>;

/** How many lines one person's bell remembers as read; the ones read longest ago go first. */
export const BELL_LINES_KEPT = 200;

/** `GET` and `POST /admin/bell/read`: the lines the signed-in person read, each with the number it said then. */
export const BellRead = z.object({ lines: z.array(BellLine) });
export type BellRead = z.infer<typeof BellRead>;

/** `POST /admin/bell/read`: these lines are read, at the numbers they say now. */
export const BellReadRequest = z.object({ lines: z.array(BellLine).min(1).max(BELL_LINES_KEPT) }).strict();
export type BellReadRequest = z.infer<typeof BellReadRequest>;
