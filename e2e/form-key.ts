import { randomUUID } from 'node:crypto';

/**
 * The once-only key a form sends with its save, for the requests these tests send without a page: each is a form of its
 * own. The API refuses a save that adds something and has none, and adds nothing for a second one with the same key.
 */
export const formKey = () => ({ 'idempotency-key': `"${randomUUID()}"` });
