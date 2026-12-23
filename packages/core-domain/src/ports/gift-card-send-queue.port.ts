/**
 * A card to send at a chosen moment (owner, 7 Dec 2026: "On a date" picks a day and a time): a delayed job kept in the
 * queue's store, so it survives restarts, one per card (adding again replaces it), cancelled when the card is. The
 * gift card round sends any card a job missed.
 */
export interface GiftCardSendQueuePort {
	schedule(cardId: string, at: Date): Promise<void>;
	cancel(cardId: string): Promise<void>;
}
