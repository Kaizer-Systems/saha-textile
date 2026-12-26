import { z } from 'zod';

import { pickedWords } from './when-picked.js';

/** What a freeze says it holds when it holds every environment. */
export const EVERY_ENVIRONMENT = 'every environment';

/** A release freeze that is on right now. */
export const runningFreezeSchema = z.object({
	/** The environment it holds, in the words of the day it was added, or "every environment". */
	env: z.string(),
	/** The moment it ends, in India's time (`2026-12-28T24:00`). */
	until: z.string(),
	why: z.string(),
});
export type RunningFreeze = z.infer<typeof runningFreezeSchema>;
export const runningFreezesSchema = z.array(runningFreezeSchema);

/** The warning before a release into a freeze: until when, why, and that it may still go on. */
export const freezeWords = ({ env, until, why }: RunningFreeze): string => {
	const place = env === EVERY_ENVIRONMENT ? 'Every environment' : env;
	return `${place} is frozen until ${pickedWords(until)}${why ? `: ${why.replace(/[.\s]+$/, '')}` : ''}. You can still go on.`;
};
