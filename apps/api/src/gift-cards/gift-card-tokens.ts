/** The gift card codes' hasher and sealer (`GiftCardCodes`), made from the server's token key. */
export const GIFT_CARD_CODES = Symbol('GiftCardCodes');
/** The gift card's pictures at the edge (`GiftCardArtPort`, sharp). */
export const GIFT_CARD_ART = Symbol('GiftCardArtPort');
/** Cards set for a moment: one delayed job each (`GiftCardSendQueuePort`, BullMQ). */
export const GIFT_CARD_SEND_QUEUE = Symbol('GiftCardSendQueuePort');
