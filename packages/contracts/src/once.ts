import { z } from 'zod';

/**
 * The once-only key of a save that adds something, as its header carries it (`ONCE_KEY_HEADER`): a UUID in double quotes,
 * a string of the header standard (RFC 9651), read here without them. Any other text is refused: a key is found in the
 * store by what the page sent, so its shape is fixed.
 */
export const OnceKey = z
	.string()
	.regex(/^"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"$/)
	.transform((value) => value.slice(1, -1));
export type OnceKey = z.infer<typeof OnceKey>;
