import { z } from 'zod';

import { PhoneNumber, PhoneNumberInput } from './address-book';
import { filledFrom, Id, IsoDateTime, LocalizedText } from './common';
import { IsoDate } from './purchasing';

/**
 * Gift cards (brief "Gift cards: buying, giving, spending and the books", approved 7 Dec 2026; owner's rules in
 * REQUEST.md messages 9–11 and 16). One gift card balance per customer, kept apart from the wallet, made of dated LOTS.
 * Spending draws the lot that expires soonest, then the oldest. Gift card balance never pays for a gift card. A refund's
 * gift card share comes back as a new lot, usable until the card's own expiry or 90 days after the refund, whichever is
 * later, given once per amount. An expired lot's unspent balance stays in income. Promotional cards are a discount when
 * used, never a payment, and get no grace.
 */

/** The gift card "product": one product of the kind Gift card, whose designs are its variations. */
export const GIFT_CARD_PRODUCT_ID = 'gift-card';

/**
 * A code: 16 characters in four groups of four (`K9TM-4WQ2-HX7B-3PRL`), from letters and digits that can't be misread
 * (no 0, 1, I, L, O or U). Typed with or without dashes and spaces; the server reads it in capitals.
 */
export const GIFT_CARD_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
export const GIFT_CARD_CODE_LENGTH = 16;

/**
 * Adding a card: the code as typed (up to 40 characters; the server strips dashes and spaces), or the card's own link
 * from its email or its SMS.
 */
export const GiftCardAddWrite = z
	.object({ code: z.string().trim().max(40).optional(), link: z.string().trim().max(120).optional() })
	.refine((write) => !!(write.code || write.link), { message: 'gift_card_code_needed', path: ['code'] });
export type GiftCardAddWrite = z.infer<typeof GiftCardAddWrite>;

/* ------------------------------------------------------------------ settings */

/** Sold cards last 12 months by default (decision 2); 24 and 36 are the other choices. */
export const GiftCardValidityMonths = z.union([z.literal(12), z.literal(24), z.literal(36)]);
export type GiftCardValidityMonths = z.infer<typeof GiftCardValidityMonths>;

/** The owner's fixed rules, shown read-only on Settings › Gift cards. */
export const GIFT_CARD_REFUND_GRACE_DAYS = 90;
export const GIFT_CARD_REMINDER_DAYS: readonly number[] = [30, 7];
/** Decision 3 (a): a buyer may have their money back within 7 days, only while nobody has added the card. */
export const GIFT_CARD_BUYER_REFUND_DAYS = 7;
/** Adding: 5 wrong codes in an hour make adding wait 15 minutes. */
export const GIFT_CARD_WRONG_CODES_ALLOWED = 5;
export const GIFT_CARD_WRONG_CODES_WINDOW_MINUTES = 60;
export const GIFT_CARD_ADDING_PAUSE_MINUTES = 15;

const Rupees = z.number().int().positive().max(10_000_000);

/** Settings › Gift cards (picture gc-a4-settings): every rule the cards follow, in one place. */
export const GiftCardSettings = z.object({
	/** Off hides the gift card page and its links; cards already sold keep working. */
	sellOnWebsite: z.boolean().default(true),
	validityMonths: GiftCardValidityMonths.default(12),
	/** The chips on the gift card page, in rupees. */
	amountsINR: z.array(Rupees).max(8).default([1_000, 2_500, 5_000, 10_000]),
	/** Other amount: from and to, in rupees; a typed amount is any multiple of 100 between them. */
	minINR: Rupees.default(500),
	maxINR: Rupees.default(50_000),
	updatedAt: IsoDateTime.nullable().default(null),
	updatedBy: Id.nullable().default(null),
});
export type GiftCardSettings = z.infer<typeof GiftCardSettings>;

/** What Save sends: chips and the other amount's edges are whole hundreds, from below to, the chips between them. */
export const GiftCardSettingsWrite = z
	.object({
		sellOnWebsite: z.boolean(),
		validityMonths: GiftCardValidityMonths,
		amountsINR: z
			.array(Rupees.refine((n) => n % 100 === 0, 'gift_card_hundreds'))
			.min(1)
			.max(8),
		minINR: Rupees.refine((n) => n % 100 === 0, 'gift_card_hundreds'),
		maxINR: Rupees.refine((n) => n % 100 === 0, 'gift_card_hundreds'),
		/** The settings' `updatedAt` as the page was filled, null before the first Save; an older one is refused. */
		expectedUpdatedAt: IsoDateTime.nullable(),
	})
	.refine((write) => write.minINR < write.maxINR, { message: 'gift_card_min_below_max', path: ['maxINR'] })
	.refine((write) => write.amountsINR.every((n) => n >= write.minINR && n <= write.maxINR), {
		message: 'gift_card_chip_outside_range',
		path: ['amountsINR'],
	});
export type GiftCardSettingsWrite = z.infer<typeof GiftCardSettingsWrite>;

/* ------------------------------------------------------------------ occasions and their designs (the product's variations) */

/**
 * Owner, 7 Dec 2026 (after the brief's approval): several designs per occasion or theme, chosen in the shop occasion
 * first, then one of its designs. Two levels under the Gift card product: OCCASIONS (a festival, a life event, or any
 * time) and the DESIGNS under each. The season belongs to the occasion.
 */
export const GiftCardOccasionKind = z.enum(['festival', 'life_event', 'any_time']);
export type GiftCardOccasionKind = z.infer<typeof GiftCardOccasionKind>;

/** The words over the art are white on a dark picture, dark on a light one. */
export const GiftCardTextTone = z.enum(['light', 'dark']);
export type GiftCardTextTone = z.infer<typeof GiftCardTextTone>;

/** The side of the card the words sit on (gift card face brief, 11 Dec 2026): the art's calm side; left by default. */
export const GiftCardWordsSide = z.enum(['left', 'right']);
export type GiftCardWordsSide = z.infer<typeof GiftCardWordsSide>;

/**
 * "First in the shop": the first and last day, and Every year (the same dates come back every year; off, only that
 * year's dates). Outside it the occasion simply stays among the rest.
 */
export const GiftCardSeason = z
	.object({ from: IsoDate, to: IsoDate, everyYear: z.boolean() })
	.refine((season) => season.everyYear || season.from <= season.to, {
		message: 'gift_card_season_order',
		path: ['to'],
	});
export type GiftCardSeason = z.infer<typeof GiftCardSeason>;

/** An occasion or theme: names in English and বাংলা, its kind, its season, its place and whether the shop shows it. */
export const GiftCardOccasion = z.object({
	id: Id,
	name: LocalizedText,
	kind: GiftCardOccasionKind.default('any_time'),
	season: GiftCardSeason.nullable().default(null),
	live: z.boolean().default(false),
	position: z.number().int().nonnegative().default(0),
	createdAt: IsoDateTime,
	updatedAt: IsoDateTime,
});
export type GiftCardOccasion = z.infer<typeof GiftCardOccasion>;

/** Add or change an occasion (names set with the form's one Language switch). */
export const GiftCardOccasionWrite = z.object({
	name: z
		.record(z.string(), z.string().trim().max(60))
		.refine((name) => (name['en'] ?? '').length > 0, { message: 'gift_card_occasion_name_needed', path: ['en'] }),
	kind: GiftCardOccasionKind,
	season: GiftCardSeason.nullable().default(null),
	live: z.boolean().default(false),
});
export type GiftCardOccasionWrite = z.infer<typeof GiftCardOccasionWrite>;
/** `PUT /admin/gift-card-designs/occasions/:id`: the occasion, over the copy it was changed from. */
export const GiftCardOccasionUpdate = GiftCardOccasionWrite.extend(filledFrom);
export type GiftCardOccasionUpdate = z.infer<typeof GiftCardOccasionUpdate>;

/** One size made once by the image worker, served from the CDN. */
export const GiftCardArtSize = z.object({
	width: z.number().int().positive(),
	format: z.enum(['avif', 'webp', 'jpeg']),
	url: z.string().min(1),
	key: z.string().min(1),
});
export type GiftCardArtSize = z.infer<typeof GiftCardArtSize>;

/**
 * A design's art at one version: the original in the media library (never recompressed) and the sizes made from it
 * (1024, 512 and 256 wide in AVIF and WebP; a 1600-wide JPEG for emails). Replacing the art makes a new version; a card
 * keeps the version it was bought with.
 */
export const GiftCardArt = z.object({
	version: z.number().int().positive(),
	assetId: Id,
	/** The 2048 × 1292 master kept for this version (the upload, scaled down when it was larger). */
	masterKey: z.string().min(1),
	width: z.number().int().positive(),
	height: z.number().int().positive(),
	sizes: z.array(GiftCardArtSize).default([]),
	at: IsoDateTime,
	by: Id.nullable().default(null),
});
export type GiftCardArt = z.infer<typeof GiftCardArt>;

/** A design under an occasion: its art, its own name (optional), its text colour, its place, and whether it shows. */
export const GiftCardDesign = z.object({
	id: Id,
	occasionId: Id,
	/** Its own name, in English and বাংলা; empty reads as the occasion's. */
	name: LocalizedText.default({}),
	textTone: GiftCardTextTone.default('light'),
	wordsSide: GiftCardWordsSide.default('left'),
	live: z.boolean().default(false),
	position: z.number().int().nonnegative().default(0),
	/** The current art; null until a picture is added. */
	art: GiftCardArt.nullable().default(null),
	/** Every earlier version, kept for the cards bought with it. */
	history: z.array(GiftCardArt).default([]),
	createdAt: IsoDateTime,
	updatedAt: IsoDateTime,
});
export type GiftCardDesign = z.infer<typeof GiftCardDesign>;

/** Add or change a design (the art goes through its own upload). */
export const GiftCardDesignWrite = z.object({
	occasionId: Id,
	name: z.record(z.string(), z.string().trim().max(60)).default({}),
	textTone: GiftCardTextTone,
	wordsSide: GiftCardWordsSide.default('left'),
	live: z.boolean().default(false),
});
export type GiftCardDesignWrite = z.infer<typeof GiftCardDesignWrite>;
/** `PUT /admin/gift-card-designs/designs/:id`: the design, over the copy it was changed from. */
export const GiftCardDesignUpdate = GiftCardDesignWrite.extend(filledFrom);
export type GiftCardDesignUpdate = z.infer<typeof GiftCardDesignUpdate>;

/** Drag to reorder: occasions, or one occasion's designs. `expectedIds`: the order they stood in before. */
export const GiftCardOrderWrite = z.object({
	ids: z.array(Id).min(1).max(200),
	expectedIds: z.array(Id).min(1).max(200),
});
export type GiftCardOrderWrite = z.infer<typeof GiftCardOrderWrite>;

/** The art's size: the shape of a bank card. */
export const GIFT_CARD_ART_WIDTH = 2048;
export const GIFT_CARD_ART_HEIGHT = 1292;
export const GIFT_CARD_ART_MAX_BYTES = 10 * 1024 * 1024;

/** Why a picture can't be a design's art, each with its plain fix in the admin. */
export const GiftCardArtProblem = z.enum(['not_png_or_jpg', 'too_large', 'too_small', 'wrong_shape']);
export type GiftCardArtProblem = z.infer<typeof GiftCardArtProblem>;

/** Adding a design's picture: step 1 asks where to put it, step 2 has it checked and made into the design's new art. */
export const GiftCardArtUploadWrite = z.object({ contentType: z.enum(['image/png', 'image/jpeg']) });
export type GiftCardArtUploadWrite = z.infer<typeof GiftCardArtUploadWrite>;
export const GiftCardArtUpload = z.object({
	key: z.string(),
	url: z.string(),
	headers: z.record(z.string(), z.string()),
});
export type GiftCardArtUpload = z.infer<typeof GiftCardArtUpload>;
export const GiftCardArtSaveWrite = z.object({ key: z.string().min(1).max(300) });
export type GiftCardArtSaveWrite = z.infer<typeof GiftCardArtSaveWrite>;

/** The gift card product's two levels, for the admin (screens to come). */
export const AdminGiftCardDesigns = z.object({
	occasions: z.array(GiftCardOccasion),
	designs: z.array(GiftCardDesign),
	/** Cards sold per occasion, by its id (Products › Gift card's Sold column). */
	sold: z.record(z.string(), z.number().int().nonnegative()).default({}),
});
export type AdminGiftCardDesigns = z.infer<typeof AdminGiftCardDesigns>;

/** A design as the shop's gift card page shows it: its own name in the page's language, its sizes, its text colour. */
export const ShopGiftCardDesign = z.object({
	id: Id,
	name: z.string(),
	textTone: GiftCardTextTone,
	wordsSide: GiftCardWordsSide.default('left'),
	sizes: z.array(GiftCardArtSize),
});
export type ShopGiftCardDesign = z.infer<typeof ShopGiftCardDesign>;

/** An occasion as the shop shows it: its name in the page's language, whether it is in season, and its live designs. */
export const ShopGiftCardOccasion = z.object({
	id: Id,
	name: z.string(),
	kind: GiftCardOccasionKind,
	inSeason: z.boolean(),
	designs: z.array(ShopGiftCardDesign),
});
export type ShopGiftCardOccasion = z.infer<typeof ShopGiftCardOccasion>;

/** What the gift card page needs: whether cards are on sale, the amounts, the occasions (in season first), the dates. */
export const ShopGiftCardPage = z.object({
	onSale: z.boolean(),
	amountsINR: z.array(z.number()),
	minINR: z.number(),
	maxINR: z.number(),
	validityMonths: GiftCardValidityMonths,
	/** A card bought today is usable until this day. */
	validUntil: IsoDate,
	/**
	 * The last moment a card can be set to go: the end of the day so many days ahead that gift cards may (core
	 * `OWN_LIMITS.giftCardSent`), or of the furthest day plans go to where that is sooner (Settings › Date rules).
	 */
	sendUntil: IsoDateTime,
	/** Those days ahead, for the calendar's line; null where the company's plans end sooner. */
	sendWithinDays: z.number().int().positive().nullable(),
	buyerRefundDays: z.number().int(),
	occasions: z.array(ShopGiftCardOccasion),
});
export type ShopGiftCardPage = z.infer<typeof ShopGiftCardPage>;

/* ------------------------------------------------------------------ buying: the bag line */

/**
 * Send it to someone (by email and by SMS, now or on a date), or give it yourself (a printable card to you). The card
 * always goes by email, and the SMS with its link goes too, to a mobile in any country (owner, 24 Dec 2026: "Gift card,
 * send the email and SMS to every number").
 */
export const GiftCardDelivery = z.enum(['send', 'self']);
export type GiftCardDelivery = z.infer<typeof GiftCardDelivery>;

const PersonName = z.string().trim().max(80);
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * What the buyer chose on the gift card page, kept on the bag line. The amount is in the shop's currency, any multiple
 * of 100 of it; the card holds its rupee value at the day's rate (canonical prices are rupees).
 */
export const GiftCardChoice = z
	.object({
		designId: Id,
		amount: z.number().int().positive().max(10_000_000),
		currency: z.string().length(3).default('INR'),
		delivery: GiftCardDelivery,
		recipientName: PersonName.default(''),
		/** Their email address: the card itself always goes here. */
		recipientContact: z.string().trim().max(120).default(''),
		/**
		 * Their mobile number, as the address book keeps one (calling code and number). Required to send it to someone
		 * (owner, 23 Dec 2026, question h); the server checks it (10 digits starting 6–9 with +91, the country's lengths
		 * abroad). A bag line kept from before it came back has none, and the card is chosen again.
		 */
		recipientMobile: PhoneNumberInput.nullable().default(null),
		message: z.string().trim().max(200).default(''),
		fromName: PersonName.default(''),
		/** Send it at this moment (a day and time, India time, chosen in the shop); null sends it now. */
		sendAt: IsoDateTime.nullable().default(null),
	})
	.refine((choice) => choice.amount % 100 === 0, { message: 'gift_card_hundreds', path: ['amount'] })
	.refine((choice) => choice.delivery === 'self' || choice.recipientName.length > 0, {
		message: 'gift_card_recipient_name_needed',
		path: ['recipientName'],
	})
	.refine((choice) => choice.delivery === 'self' || EMAIL.test(choice.recipientContact), {
		message: 'gift_card_recipient_contact_needed',
		path: ['recipientContact'],
	})
	.refine((choice) => choice.delivery === 'self' || choice.recipientMobile !== null, {
		message: 'gift_card_recipient_mobile_needed',
		path: ['recipientMobile'],
	});
export type GiftCardChoice = z.infer<typeof GiftCardChoice>;

/** Whether a typed contact is an email address (a bag line kept from 7 to 22 Dec 2026 may hold a mobile number). */
export function isEmailContact(contact: string): boolean {
	return EMAIL.test(contact.trim());
}

/** A gift card line as the bag and checkout show it. */
export const CartGiftCard = z.object({
	designId: Id,
	occasionId: Id,
	/** The occasion's name, with the design's own after it when it has one ("Durga Puja · Dhunuchi"). */
	designName: z.string(),
	textTone: GiftCardTextTone,
	wordsSide: GiftCardWordsSide.default('left'),
	amount: z.number(),
	currency: z.string().length(3),
	amountINR: z.number().nonnegative(),
	delivery: GiftCardDelivery,
	recipientName: z.string(),
	/** The email address the buyer typed, shown back to them (a line kept from 7 to 22 Dec 2026 may hold a mobile number). */
	recipientContact: z.string().default(''),
	/** The mobile number the buyer typed; null for Give it yourself and on a line kept from before it came back. */
	recipientMobile: PhoneNumber.nullable().default(null),
	fromName: z.string(),
	message: z.string(),
	sendAt: IsoDateTime.nullable(),
});
export type CartGiftCard = z.infer<typeof CartGiftCard>;

/* ------------------------------------------------------------------ the cards on an order */

/** A card bought on an order: what the buyer chose, frozen at checkout, and the card it became once paid for. */
export const OrderGiftCard = z.object({
	lineId: Id,
	designId: Id,
	occasionId: Id,
	/** The exact art version bought: a card keeps it whatever happens to the design later. */
	designVersion: z.number().int().nonnegative(),
	/** The occasion's name with the design's own, in each language, as bought. */
	designName: LocalizedText,
	textTone: GiftCardTextTone,
	wordsSide: GiftCardWordsSide.default('left'),
	/** The rupees the card holds. */
	amountINR: z.number().positive(),
	/** As bought: the shop's currency and the amount in it. */
	currency: z.string().length(3),
	amount: z.number().positive(),
	delivery: GiftCardDelivery,
	recipientName: z.string(),
	recipientEmail: z.string().nullable(),
	/**
	 * The recipient's mobile, E.164 (`+919830012345`), for the card's SMS in any country (owner, 24 Dec 2026). Null for
	 * Give it yourself, and on cards bought on 23 Dec 2026 before it came back.
	 */
	recipientMobile: z.string().nullable(),
	message: z.string(),
	fromName: z.string(),
	sendAt: IsoDateTime.nullable(),
	cardId: Id.nullable().default(null),
	issuedAt: IsoDateTime.nullable().default(null),
	/** The buyer had their money back (within 7 days, not added yet). */
	refundedAt: IsoDateTime.nullable().default(null),
});
export type OrderGiftCard = z.infer<typeof OrderGiftCard>;

/* ------------------------------------------------------------------ cards, lots and the statement */

export const GiftCardKind = z.enum(['sold', 'promotional']);
export type GiftCardKind = z.infer<typeof GiftCardKind>;

/**
 * `scheduled`: sold to be sent on a date; `not_added`: sent, nobody has added it; `active`: on someone's account with
 * money left; `used_up`; `expired`; `blocked` (lost or misused: stopped at once); `refunded` (the buyer had the money
 * back within 7 days).
 */
export const GiftCardStatus = z.enum(['scheduled', 'not_added', 'active', 'used_up', 'expired', 'blocked', 'refunded']);
export type GiftCardStatus = z.infer<typeof GiftCardStatus>;

export const GiftCardPerson = z.object({ customerId: Id.nullable(), name: z.string() });
export type GiftCardPerson = z.infer<typeof GiftCardPerson>;

/** A card. Its code is never stored or shown in full: the last four and a keyed hash only. */
export const GiftCard = z.object({
	id: Id,
	last4: z.string().length(4),
	kind: GiftCardKind,
	status: GiftCardStatus,
	amountINR: z.number().positive(),
	currency: z.string().length(3).default('INR'),
	amount: z.number().positive(),
	designId: Id.nullable(),
	occasionId: Id.nullable().default(null),
	designVersion: z.number().int().nonnegative().default(0),
	designName: LocalizedText.default({}),
	textTone: GiftCardTextTone.default('light'),
	wordsSide: GiftCardWordsSide.default('left'),
	orderId: Id.nullable(),
	orderNumber: z.string().nullable(),
	lineId: Id.nullable().default(null),
	boughtBy: GiftCardPerson.nullable(),
	/** A promotional card: who issued it and why (logged). */
	promo: z.object({ reason: z.string(), issuedBy: Id.nullable(), issuedByName: z.string() }).nullable().default(null),
	delivery: GiftCardDelivery,
	recipientName: z.string().default(''),
	recipientEmail: z.string().nullable().default(null),
	/** As on the order's card: E.164, the SMS goes to it when it is Indian; null for Give it yourself. */
	recipientMobile: z.string().nullable().default(null),
	message: z.string().default(''),
	fromName: z.string().default(''),
	sendAt: IsoDateTime.nullable().default(null),
	sentAt: IsoDateTime.nullable().default(null),
	heldBy: GiftCardPerson.nullable().default(null),
	addedAt: IsoDateTime.nullable().default(null),
	soldOn: IsoDate,
	/** The sold (or promotional) lot's last usable day. */
	expiresOn: IsoDate,
	/** The soonest last day among its lots still open (a refund lot may run later); null when none is open. */
	nextExpiresOn: IsoDate.nullable().default(null),
	/** What is left on the card's lots, kept with every move. */
	leftINR: z.number().nonnegative(),
	blocked: z.object({ at: IsoDateTime, by: Id.nullable(), reason: z.string() }).nullable().default(null),
	refundedAt: IsoDateTime.nullable().default(null),
	createdAt: IsoDateTime,
	updatedAt: IsoDateTime,
});
export type GiftCard = z.infer<typeof GiftCard>;

/** `loaded`: the card's own money; `refund`: a refund's share given back (its own date); `promotional`: a free card. */
export const GiftCardLotKind = z.enum(['loaded', 'refund', 'promotional']);
export type GiftCardLotKind = z.infer<typeof GiftCardLotKind>;

/** Why a lot carries its date, for "Why that date". */
export const GiftCardLotWhy = z.discriminatedUnion('rule', [
	/** The card's own validity: 12 months from the sale (or what the setting was then). */
	z.object({ rule: z.literal('validity'), months: z.number().int().positive() }),
	/** A refund: 90 days from the refund, later than the card's own date. */
	z.object({ rule: z.literal('grace'), cardExpiresOn: IsoDate, days: z.number().int().positive() }),
	/** A refund: the card's own date was later than 90 days from the refund. */
	z.object({ rule: z.literal('card_date'), cardExpiresOn: IsoDate }),
	/** Money refunded again from a refund lot keeps that lot's date: the grace is given once per amount. */
	z.object({ rule: z.literal('once'), lotExpiresOn: IsoDate }),
	/** Given back to the same lot when an order was never paid. */
	z.object({ rule: z.literal('returned'), lotExpiresOn: IsoDate }),
	/** A promotional card's own date, chosen when it was issued. */
	z.object({ rule: z.literal('promotional') }),
]);
export type GiftCardLotWhy = z.infer<typeof GiftCardLotWhy>;

/**
 * Why a reminder did not go: its holder has no email address and no mobile; the message or its channels are switched
 * off; or the provider did not take it.
 */
export const GiftCardReminderStop = z.enum(['no_address', 'switched_off', 'not_sent']);
export type GiftCardReminderStop = z.infer<typeof GiftCardReminderStop>;

export const GiftCardLot = z.object({
	id: Id,
	cardId: Id,
	/** The account it belongs to; null until the card is added. */
	customerId: Id.nullable(),
	kind: GiftCardLotKind,
	amountINR: z.number().positive(),
	leftINR: z.number().nonnegative(),
	/** Its last usable day. */
	expiresOn: IsoDate,
	addedOn: IsoDate,
	why: GiftCardLotWhy,
	/** A refund lot: the order and the document that gave it back. */
	source: z
		.object({
			orderId: Id.nullable(),
			orderNumber: z.string().nullable(),
			document: z.object({ type: z.string(), id: Id, number: z.string().nullable() }).nullable(),
		})
		.default({ orderId: null, orderNumber: null, document: null }),
	/** Set when its last money lapsed into income. */
	lapsedOn: IsoDate.nullable().default(null),
	/** The 30- and 7-day reminders sent, by days before. */
	reminded: z.array(z.number().int()).default([]),
	/** The reminder that could not go when it was last tried: the day, and why. Null once one goes, absent until then. */
	reminderHeld: z.object({ days: z.number().int(), on: IsoDate, reason: GiftCardReminderStop }).nullish(),
	createdAt: IsoDateTime,
});
export type GiftCardLot = z.infer<typeof GiftCardLot>;

/** One lot a gift card payment drew from: kept on the payment, so a refund knows where the money came from. */
export const GiftCardDraw = z.object({
	lotId: Id,
	cardId: Id,
	last4: z.string().length(4),
	lotKind: GiftCardLotKind,
	amountINR: z.number().positive(),
	expiresOn: IsoDate,
	/** Given back so far by refunds of this draw. */
	refundedINR: z.number().nonnegative().default(0),
});
export type GiftCardDraw = z.infer<typeof GiftCardDraw>;

/**
 * What moved a card: sold, sent, added to an account, spent on an order, given back (an unpaid order's spend; a refund
 * as a new lot), lapsed into income, blocked, refunded to its buyer, or issued as a promotion.
 */
export const GiftCardEntryKind = z.enum([
	'sold',
	'promo_issued',
	'added',
	'spent',
	'spend_returned',
	'refund',
	'expired',
	'blocked',
	'refunded_to_buyer',
	/** B7-ED5: a credit note's refund reversed: its new lot, still whole, taken back off the card. */
	'refund_undone',
]);
export type GiftCardEntryKind = z.infer<typeof GiftCardEntryKind>;

export const GiftCardEntry = z.object({
	id: Id,
	cardId: Id,
	last4: z.string().length(4),
	lotId: Id.nullable(),
	/** The account whose balance it moved; null while the card is nobody's. */
	customerId: Id.nullable(),
	kind: GiftCardEntryKind,
	/** A promotional card's move: a discount, never money owed, so the books' check leaves it out. */
	promotional: z.boolean().default(false),
	/** Rupees in (positive) or out (negative); 0 for a move that changes no money (added, blocked). */
	amountINR: z.number(),
	/** The card's balance just after. */
	cardBalanceINR: z.number().nonnegative(),
	/** The account's whole gift card balance just after (0 while the card is nobody's). */
	balanceINR: z.number().nonnegative(),
	orderId: Id.nullable().default(null),
	orderNumber: z.string().nullable().default(null),
	/** The document behind it: the receipt, credit note, refund voucher or journal. */
	document: z.object({ type: z.string(), id: Id, number: z.string().nullable() }).nullable().default(null),
	/** The books' voucher number, when one was posted. */
	voucherNumber: z.string().nullable().default(null),
	/** A refund lot's last usable day ("until 5 Apr 2027"). */
	until: IsoDate.nullable().default(null),
	/** Who, in words, for "Added gift card from Rohan", "Sold to Ananya Das", "Added to Priya Sharma's account". */
	party: z.string().nullable().default(null),
	note: z.string().max(300).default(''),
	/** Promotional money a debit note could not take back, because it was no longer on the card. */
	notTakenINR: z.number().positive().optional(),
	/** One entry per document and kind, so a retry never moves money twice. */
	key: z.string().min(1).max(200),
	at: IsoDateTime,
	by: Id.nullable().default(null),
});
export type GiftCardEntry = z.infer<typeof GiftCardEntry>;

/* ------------------------------------------------------------------ the shopper's account */

/** One lot as the account's My gift cards list shows it. */
export const ShopGiftCardLot = z.object({
	lotId: Id,
	cardId: Id,
	last4: z.string(),
	kind: GiftCardLotKind,
	/** "from Ananya"; a refund lot names its order instead. */
	fromName: z.string(),
	orderNumber: z.string().nullable(),
	designName: z.string(),
	textTone: GiftCardTextTone,
	wordsSide: GiftCardWordsSide.default('left'),
	sizes: z.array(GiftCardArtSize),
	amountINR: z.number(),
	leftINR: z.number(),
	addedOn: IsoDate,
	expiresOn: IsoDate,
	/** Days of grace a refund lot got (90), else null. */
	graceDays: z.number().int().nullable(),
	state: z.enum(['active', 'used_up', 'expired', 'blocked']),
	/** The day it was used in full, when it was. */
	usedUpOn: IsoDate.nullable(),
});
export type ShopGiftCardLot = z.infer<typeof ShopGiftCardLot>;

/** Account › Gift cards and wallet: two balances, the next expiry, the lots and the statement's cards. */
export const ShopGiftCards = z.object({
	balanceINR: z.number().nonnegative(),
	/** The lot that lapses next: how much and when. */
	nextExpiry: z.object({ amountINR: z.number().positive(), on: IsoDate }).nullable(),
	lots: z.array(ShopGiftCardLot),
	/** The cards for the statement's filter: last four and who sent it. */
	cards: z.array(z.object({ cardId: Id, last4: z.string(), fromName: z.string() })),
	walletINR: z.number().nonnegative(),
});
export type ShopGiftCards = z.infer<typeof ShopGiftCards>;

export const GiftCardStatementQuery = z.object({
	cardId: Id.optional(),
	page: z.coerce.number().int().min(1).default(1),
	pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
export type GiftCardStatementQuery = z.infer<typeof GiftCardStatementQuery>;

export const GiftCardStatementFile = z.enum(['pdf', 'xlsx']);
export type GiftCardStatementFile = z.infer<typeof GiftCardStatementFile>;

export const GiftCardStatement = z.object({
	entries: z.array(GiftCardEntry),
	total: z.number().int().nonnegative(),
	page: z.number().int().min(1),
	pageSize: z.number().int().min(1),
});
export type GiftCardStatement = z.infer<typeof GiftCardStatement>;

/** The page a card's link opens: the card, who it is for and from, until when; never its code. */
export const ShopGiftCardLink = z.object({
	amountINR: z.number(),
	recipientName: z.string(),
	fromName: z.string(),
	message: z.string(),
	designName: z.string(),
	textTone: GiftCardTextTone,
	wordsSide: GiftCardWordsSide.default('left'),
	sizes: z.array(GiftCardArtSize),
	expiresOn: IsoDate,
	/** Already on an account: the page says so instead of offering Add. */
	added: z.boolean(),
	usable: z.boolean(),
});
export type ShopGiftCardLink = z.infer<typeof ShopGiftCardLink>;

/** Adding a code: what was added and until when ("₹5,000 added, usable until 7 Dec 2027"). */
export const GiftCardAdded = z.object({
	cardId: Id,
	last4: z.string(),
	amountINR: z.number(),
	expiresOn: IsoDate,
	balanceINR: z.number(),
});
export type GiftCardAdded = z.infer<typeof GiftCardAdded>;

/* ------------------------------------------------------------------ checkout */

/** One lot the checkout draws from, for "Card ending 7Q4R … expires 10 Jan, in 34 days". */
export const CheckoutGiftCardDraw = z.object({
	lotId: Id,
	last4: z.string(),
	kind: GiftCardLotKind,
	/** A refund lot names its order ("Refund from order SO/26-27/000142"). */
	orderNumber: z.string().nullable(),
	amountINR: z.number().positive(),
	expiresOn: IsoDate,
});
export type CheckoutGiftCardDraw = z.infer<typeof CheckoutGiftCardDraw>;

/** The gift card balance at checkout, before the wallet. */
export const CheckoutGiftCards = z.object({
	balanceINR: z.number().nonnegative(),
	takesINR: z.number().nonnegative(),
	takes: z.number().nonnegative(),
	draws: z.array(CheckoutGiftCardDraw),
	/** A gift card in the bag switches the balance off ("Gift card balance can't pay for a gift card…"). */
	blocked: z.enum(['giftCardInBag']).nullable(),
});
export type CheckoutGiftCards = z.infer<typeof CheckoutGiftCards>;

/* ------------------------------------------------------------------ the admin */

export const AdminGiftCardFilter = z.enum([
	'all',
	'not_added',
	'active',
	'expiring_soon',
	'used_up',
	'expired',
	'blocked',
]);
export type AdminGiftCardFilter = z.infer<typeof AdminGiftCardFilter>;

export const AdminGiftCardListQuery = z.object({
	filter: AdminGiftCardFilter.default('all'),
	search: z.string().trim().max(80).default(''),
	page: z.coerce.number().int().min(1).default(1),
	pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
export type AdminGiftCardListQuery = z.infer<typeof AdminGiftCardListQuery>;

/** A row of Customers › Gift cards: the code always masked. */
export const AdminGiftCardRow = GiftCard.pick({
	id: true,
	last4: true,
	kind: true,
	status: true,
	amountINR: true,
	leftINR: true,
	expiresOn: true,
	nextExpiresOn: true,
	boughtBy: true,
	heldBy: true,
	promo: true,
	orderNumber: true,
}).extend({
	/** Expires within 30 days with money left. */
	expiringSoon: z.boolean(),
});
export type AdminGiftCardRow = z.infer<typeof AdminGiftCardRow>;

/** The four tiles: money owed on cards (equal to the ledger), what lapses soon, what lapsed this year, sold this month. */
export const AdminGiftCardTiles = z.object({
	outstandingINR: z.number(),
	outstandingCards: z.number().int(),
	/** The Gift cards outstanding ledger's balance, to show they agree. */
	ledgerINR: z.number().nullable(),
	expiringINR: z.number(),
	expiringCards: z.number().int(),
	lapsedThisYearINR: z.number(),
	soldThisMonthINR: z.number(),
	soldThisMonthCards: z.number().int(),
	promotionalThisMonth: z.number().int(),
});
export type AdminGiftCardTiles = z.infer<typeof AdminGiftCardTiles>;

export const AdminGiftCardList = z.object({
	tiles: AdminGiftCardTiles,
	counts: z.record(AdminGiftCardFilter, z.number().int().nonnegative()),
	rows: z.array(AdminGiftCardRow),
	total: z.number().int().nonnegative(),
	page: z.number().int().min(1),
	pageSize: z.number().int().min(1),
});
export type AdminGiftCardList = z.infer<typeof AdminGiftCardList>;

/** One card's page: the card, its lots with "why that date", its statement with the vouchers, what may be done. */
export const AdminGiftCardDetail = z.object({
	card: GiftCard,
	lots: z.array(GiftCardLot),
	entries: z.array(GiftCardEntry),
	/** The art at the version the card was bought with, when it has one. */
	sizes: z.array(GiftCardArtSize),
	/** The days the 30- and 7-day reminders go out for the card's own lot. */
	remindOn: z.array(IsoDate),
	can: z.object({ resend: z.boolean(), block: z.boolean(), refundToBuyer: z.boolean() }),
});
export type AdminGiftCardDetail = z.infer<typeof AdminGiftCardDetail>;

export const GiftCardBlockWrite = z.object({ reason: z.string().trim().min(3).max(300) });
export type GiftCardBlockWrite = z.infer<typeof GiftCardBlockWrite>;

/**
 * Issue a promotional card (only people with "Issue promotional gift cards"): to a customer, or as a code to hand out;
 * logged with its reason. A discount when used, never a payment.
 */
export const PromotionalGiftCardWrite = z.object({
	amountINR: Rupees.refine((n) => n % 100 === 0, 'gift_card_hundreds'),
	reason: z.string().trim().min(5).max(300),
	/** The account it goes straight to; null makes a code to hand out. */
	customerId: Id.nullable().default(null),
	recipientName: PersonName.default(''),
	/** Its last usable day. */
	expiresOn: IsoDate,
});
export type PromotionalGiftCardWrite = z.infer<typeof PromotionalGiftCardWrite>;

/** A promotional card just issued: the code is shown this once, to be handed out. */
export const PromotionalGiftCardIssued = z.object({ card: GiftCard, code: z.string() });
export type PromotionalGiftCardIssued = z.infer<typeof PromotionalGiftCardIssued>;

/* ------------------------------------------------------------------ refunds */

/**
 * A refund's gift card share for the refund popup: the new lot, its date, and why. A promotional share (B10-PROMO) is a
 * promotional lot whose why is `promotional`: usable until the promotion's own date.
 */
export const GiftCardRefundLot = z.object({
	cardId: Id,
	last4: z.string(),
	paidINR: z.number().nonnegative(),
	backINR: z.number().nonnegative(),
	until: IsoDate,
	why: GiftCardLotWhy,
});
export type GiftCardRefundLot = z.infer<typeof GiftCardRefundLot>;

/**
 * B10-PROMO (owner, 22 Dec 2026: "Give it back to the card as promotional balance, usable until the promotion's own
 * date; no money entry"): an order's promotional gift card money (its `giftCardDiscounts`) given back when the order or
 * some of its pieces are cancelled, or pieces come back on a credit note that is refunded. It goes back to the same card
 * as a new promotional lot usable until the date of the lot it was drawn from, never a fresh one; when that date has
 * passed on the day, nothing usable can come back and it is kept as ended. Never money, so nothing is posted. Kept on the
 * order as issued on purpose: the day, the card and the date it went back with; only an undo of its credit note's refund,
 * or of the note itself, marks it later. A debit note takes back what is still on the card: a part that was spent stays as
 * a row of its own.
 */
export const GiftCardPromoBack = z.object({
	/** The promotional lot it was drawn from at checkout, and its card. */
	drawLotId: Id,
	cardId: Id,
	last4: z.string(),
	amountINR: z.number().positive(),
	/** The promotion's own date: the new lot's last usable day, or the day the promotion ended. */
	until: IsoDate,
	/** The promotion had ended before the day: nothing was put back. */
	ended: z.boolean(),
	/** The new promotional lot; null when the promotion had ended. */
	lotId: Id.nullable(),
	/** `pieces_left_out`: pieces a stock-out note left out, never supplied, whose held money went back. */
	reason: z.enum(['order_cancelled', 'pieces_cancelled', 'credit_note', 'pieces_left_out']),
	/**
	 * The document it went back for: the order, or the credit note of its pieces. Cancelled pieces get theirs from the
	 * cancel, named for their note; a note still a draft then has no number yet, and this keeps none.
	 */
	document: z
		.object({ type: z.enum(['order', 'creditNote']), id: Id, number: z.string().nullable() })
		.nullable()
		.default(null),
	/** A credit note's refund round (B7-ED5: the undos before it); 0 for every other give-back. */
	round: z.number().int().nonnegative().default(0),
	/**
	 * What its pieces carried, as the order's lines measure it (core `promoMeasure`), in rupees: credited and left-out
	 * pieces stay on the order.
	 */
	valueINR: z.number().nonnegative().default(0),
	on: IsoDate,
	at: IsoDateTime,
	by: Id.nullable(),
	/** B7-ED5: its credit note or that note's refund was undone: taken back off the card (or, ended, simply undone). */
	undoneAt: IsoDateTime.nullable().default(null),
});
export type GiftCardPromoBack = z.infer<typeof GiftCardPromoBack>;
