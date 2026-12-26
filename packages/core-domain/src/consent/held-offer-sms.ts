import type { HeldOfferSmsDrop, ShopEvent } from '@saha-textile/contracts';

import { endMoment } from '../days/days';

/**
 * Offer SMS batched for each person's own sending window (owner, 23 Dec 2026: "Offer SMS for a sale published outside
 * 9am–9pm are skipped, not held until morning. Holding them would be a small extra build. - do it."; 24 Dec 2026:
 * "each customer is put in a batch for their own next 9 AM. Nobody is tried.").
 */

/**
 * The key an event's offer SMS to one person carries, whether it goes at once or is held: one SMS per event and
 * person, which the outbox claims before sending.
 */
export const offerSmsKey = (eventId: string, consentRecordId: string): string =>
	`event:${eventId}:sms:${consentRecordId}`;

/**
 * Whether a held offer SMS for this event may still go at `now` (the send, or the batch's due moment): the event must
 * still be published (scheduled or running) and not over. A sale is over at its end, even before the clock has marked
 * it ended; a launch has no end.
 */
export function heldOfferSmsEventCheck(event: ShopEvent | null, now: Date): HeldOfferSmsDrop | null {
	if (!event || event.status === 'draft') return 'event_not_published';
	if (event.status === 'ended' || event.status === 'cancelled') return 'event_ended';
	if (event.endsAt && endMoment(event.endsAt) <= now) return 'event_ended';
	return null;
}
