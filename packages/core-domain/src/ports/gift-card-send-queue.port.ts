/**
 * A card to send at a chosen moment (owner, 7 Dec 2026: "On a date" picks a day and a time): a delayed job kept in the
 * queue's store, so it survives restarts, one per card (adding again replaces it). When it is due the card is read again:
 * one blocked or refunded meanwhile isn't sent. The gift card round sends any card a job missed.
 */
export interface GiftCardSendQueuePort {
	/** Refused in the API when the queue doesn't answer in time, so that no order waits for Redis. */
	schedule(cardId: string, at: Date): Promise<void>;
}
