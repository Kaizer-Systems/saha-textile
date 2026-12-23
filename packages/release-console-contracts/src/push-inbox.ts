/**
 * The console's news that is not an alert (phone P7's INFO rows): a deploy finished or waiting for approval, a rollback
 * done, the weekly list of accepted layout warnings, a layout's allowances removed. Read from the events the console
 * keeps so each is pushed once, whether or not any device has push on.
 */
import { z } from 'zod';

export const pushInboxItemSchema = z.object({
	id: z.string(),
	kind: z.string(),
	/** Where it happened: an environment's name as pushes write it ("Staging"), or "Layouts". */
	where: z.string(),
	/** What happened, in the words of the one list of what gets pushed ("deploy finished"). */
	what: z.string(),
	/** The push's own sentence ("A deploy finished."). */
	body: z.string(),
	/** Where a tap opens, inside the console. */
	url: z.string(),
	at: z.string(),
});
export type PushInboxItem = z.infer<typeof pushInboxItemSchema>;
export const pushInboxSchema = z.object({ items: z.array(pushInboxItemSchema) });
export type PushInbox = z.infer<typeof pushInboxSchema>;
