import { pageQueue } from '../page-queue';

/**
 * Reads the page queue's settings (`../page-queue.ts`) when the copy starts, so a wrong `ST_PAGE_*` value stops the
 * start with a message naming it, instead of failing every page later.
 */
export default function pageQueueSettings(): void {
	pageQueue();
}
