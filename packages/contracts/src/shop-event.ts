import { z } from 'zod';

import { Id, IsoDateTime, ListIds, LocaleCode, LocalizedText, PriceINR } from './common';
import { GoLiveGap } from './catalog-write';
import { ResolvedImage } from './media';

/**
 * Launch and sale events (owner log § launch and sale events, 2026-11-09).
 *
 * A launch puts draft categories and products live at its start time and never ends. A sale
 * gives products a sale price between its start and end times. Nothing on the shop changes
 * until the owner presses Publish; the clock then does the rest. Sale prices are an overlay
 * read at price time, so no product price is ever rewritten and nothing has to be put back.
 *
 * Times are entered in India time (IST) and stored in UTC. Shoppers see the moment as fixed
 * IST text, and a live countdown that ticks from the server's clock.
 */

export const ShopEventType = z.enum(['launch', 'sale']);
export type ShopEventType = z.infer<typeof ShopEventType>;

/**
 * draft → scheduled (Publish) → live (the start time) → ended (a sale's end time).
 * Unpublish returns a scheduled event to draft. Cancel ends any published event for good.
 * A launch stays `live`: it has no end.
 */
export const ShopEventStatus = z.enum(['draft', 'scheduled', 'live', 'ended', 'cancelled']);
export type ShopEventStatus = z.infer<typeof ShopEventStatus>;

/** The three kinds of discount. `fixed` is a sale price; per-SKU prices can override it. */
export const SaleRuleKind = z.enum(['percent', 'amount', 'fixed']);
export type SaleRuleKind = z.infer<typeof SaleRuleKind>;

const Rupees = z.number().int().nonnegative();

export const SaleRule = z.object({
	kind: SaleRuleKind,
	/** Percent for `percent`, whole rupees for `amount` and `fixed`. */
	value: z.number().nonnegative(),
	/** `fixed` only: a sale price per SKU, for a product with several price rows. */
	skuPrices: z.record(z.string(), Rupees).default({}),
});
export type SaleRule = z.infer<typeof SaleRule>;

/**
 * The running sale that set a price: its event, the price before the sale and the sale price, all from one answer of
 * the sale price book, so a price can never be paired with the event of another moment. It stands beside the price it
 * set and is for the same unit (a piece, a metre, one set); a price no sale set has none.
 */
export const PriceSale = z.object({ eventId: Id, regularINR: PriceINR, saleINR: PriceINR });
export type PriceSale = z.infer<typeof PriceSale>;

/** A running sale's rule on a set, with its event: the set's quote takes the lowest price and names whose it is. */
export const SetSaleRule = SaleRule.extend({ eventId: Id });
export type SetSaleRule = z.infer<typeof SetSaleRule>;

/** One product inside a category, or with a tag, that does not follow that line's rule. */
export const SaleException = z.object({
	productId: Id,
	/** `held`: no sale price at all. `own`: the product's own rule. */
	mode: z.enum(['held', 'own']),
	rule: SaleRule.nullable().default(null),
});
export type SaleException = z.infer<typeof SaleException>;

export const SaleCategoryLine = z.object({
	categoryId: Id,
	rule: SaleRule,
	exceptions: z.array(SaleException).max(500).default([]),
});
export type SaleCategoryLine = z.infer<typeof SaleCategoryLine>;

/**
 * Every product with one tag, also one that gets it while the sale runs. A tag counts as a category does: the same
 * kind of rule, the same exceptions, and the lower price where the two meet.
 */
export const SaleTagLine = z.object({
	tagId: Id,
	rule: SaleRule,
	exceptions: z.array(SaleException).max(500).default([]),
});
export type SaleTagLine = z.infer<typeof SaleTagLine>;

export const SaleProductLine = z.object({
	productId: Id,
	rule: SaleRule,
});
export type SaleProductLine = z.infer<typeof SaleProductLine>;

export const SaleSetup = z.object({
	categories: z.array(SaleCategoryLine).max(100).default([]),
	tags: z.array(SaleTagLine).max(100).default([]),
	products: z.array(SaleProductLine).max(1_000).default([]),
	/**
	 * Sets (bundles) the sale reaches get its rule on their set price; off (the default) leaves every set at
	 * its own price, whatever category it sits in or even when picked (owner, 2026-11-23).
	 */
	includeSets: z.boolean().default(false),
});
export type SaleSetup = z.infer<typeof SaleSetup>;

export const LaunchSetup = z.object({
	/** Draft categories that go live at the start. Their draft products come with them. */
	categoryIds: z.array(Id).max(100).default([]),
	/** Draft products with one of these tags go live at the start; one tagged after it does not. */
	tagIds: z.array(Id).max(100).default([]),
	/** Single draft products outside those categories and tags. */
	productIds: z.array(Id).max(1_000).default([]),
	/** Draft products inside a picked category, or with a picked tag, that stay draft. */
	heldProductIds: z.array(Id).max(1_000).default([]),
});
export type LaunchSetup = z.infer<typeof LaunchSetup>;

/** A launch's items as they were at its start, saved with the start: whatever is tagged or filed later is not one of them. */
export const LaunchList = z.object({
	liveCategoryIds: z.array(Id).default([]),
	/** The products the launch puts live. A launch stopped part-way goes on with those it has not put live yet. */
	productIds: z.array(Id).default([]),
	/** Those it has put live so far, each noted in the same step: none is put live twice, or once the launch is over. */
	liveProductIds: z.array(Id).default([]),
	/** Already live by hand before the start: left alone. */
	skippedProductIds: z.array(Id).default([]),
});
export type LaunchList = z.infer<typeof LaunchList>;

/** What the start of a launch did, item by item. */
export const LaunchReport = z.object({
	liveProductIds: z.array(Id).default([]),
	liveCategoryIds: z.array(Id).default([]),
	/** Already live by hand: left alone. */
	skippedProductIds: z.array(Id).default([]),
	/** Edited since Publish and no longer ready: still draft. */
	failed: z.array(z.object({ productId: Id, gaps: z.array(GoLiveGap) })).default([]),
});
export type LaunchReport = z.infer<typeof LaunchReport>;

/** The compact record a sale keeps after it ends: each SKU's prices and what it sold. */
export const SaleRecordRow = z.object({
	productId: Id,
	/** The product's English title when the sale ended, so the record reads without the catalogue. */
	productTitle: z.string().default(''),
	sku: z.string(),
	normalINR: Rupees,
	saleINR: Rupees,
	unitsSold: z.number().int().nonnegative(),
	revenueINR: Rupees,
	discountINR: Rupees,
});
export type SaleRecordRow = z.infer<typeof SaleRecordRow>;

export const SaleRecord = z.object({
	rows: z.array(SaleRecordRow).default([]),
	orders: z.number().int().nonnegative().default(0),
	unitsSold: z.number().int().nonnegative().default(0),
	revenueINR: Rupees.default(0),
	discountINR: Rupees.default(0),
});
export type SaleRecord = z.infer<typeof SaleRecord>;

/** The most popup pictures one event takes. */
export const MAX_POPUP_PICTURES = 5;
const PopupAssetIds = z.array(Id).max(MAX_POPUP_PICTURES).default([]);
export const PopupImageSide = z.enum(['right', 'left']);
export type PopupImageSide = z.infer<typeof PopupImageSide>;

export const ShopEvent = z.object({
	id: Id,
	type: ShopEventType,
	/** Admin only, for example "Durga Puja Collection 2027". */
	name: z.string().min(1).max(120),
	/** The line the top bar, the phone strip and the popup heading show. */
	title: LocalizedText.default({}),
	/** The customer message: the popup's text and the email body. Article markup, sanitised on save. */
	message: LocalizedText.default({}),
	startsAt: IsoDateTime.nullable().default(null),
	/** A sale's end. Always null for a launch. */
	endsAt: IsoDateTime.nullable().default(null),
	/** Where the top bar line, the popup button and the message lead. A shop path. */
	linkHref: z.string().max(500).nullable().default(null),
	showCountdown: z.boolean().default(true),
	showPopup: z.boolean().default(true),
	/** Up to five popup pictures, in the order they slide. Optional (owner, 2026-11-10). */
	popupAssetIds: PopupAssetIds,
	/** The version each popup picture shows, by photo id (R4-1; media step 4d). Empty: the shop's own pick. */
	imageVersions: z.record(z.string(), z.string()).default({}),
	/** Which side of the text the pictures sit on, on computers. Phones show them above. */
	popupImageSide: PopupImageSide.default('right'),
	/** A launch keeps a "Now live" line in the top bar this many days after its start. */
	nowLiveDays: z.number().int().min(0).max(60).default(3),
	launch: LaunchSetup.default({ categoryIds: [], tagIds: [], productIds: [], heldProductIds: [] }),
	sale: SaleSetup.default({ categories: [], tags: [], products: [], includeSets: false }),
	status: ShopEventStatus.default('draft'),
	publishedAt: IsoDateTime.nullable().default(null),
	startedAt: IsoDateTime.nullable().default(null),
	endedAt: IsoDateTime.nullable().default(null),
	cancelledAt: IsoDateTime.nullable().default(null),
	/** The first Publish asked for the customer message; the timed job sends it from then on. */
	messageQueuedAt: IsoDateTime.nullable().default(null),
	/** When the message had gone to everyone. */
	messageSentAt: IsoDateTime.nullable().default(null),
	/** A launch's items, from its start on; null before it, and on a launch started before the list was kept. */
	launchList: LaunchList.nullable().default(null),
	/** What the launch did, once it has gone through its list. */
	launchReport: LaunchReport.nullable().default(null),
	saleRecord: SaleRecord.nullable().default(null),
	/** Goes up by one with every change; a save names the one it was made from, so an older copy is refused. */
	revision: z.number().int().nonnegative().default(0),
	createdAt: IsoDateTime.optional(),
	updatedAt: IsoDateTime.optional(),
});
export type ShopEvent = z.infer<typeof ShopEvent>;

// ── Admin writes ───────────────────────────────────────────────────────────────

const Text = z.record(z.string(), z.string().max(300));
/** The rich editor's markup, sanitised by the API on save. */
const MessageText = z.record(z.string(), z.string().max(6_000));

/** The event form. The type is fixed by the first save. */
export const ShopEventWrite = z.object({
	name: z.string().trim().min(1).max(120),
	title: Text.default({}),
	message: MessageText.default({}),
	startsAt: IsoDateTime.nullable().default(null),
	endsAt: IsoDateTime.nullable().default(null),
	linkHref: z
		.string()
		.trim()
		.max(500)
		.regex(/^\/[^\s]*$/, 'event_link_wrong')
		.nullable()
		.default(null),
	showCountdown: z.boolean().default(true),
	showPopup: z.boolean().default(true),
	popupAssetIds: PopupAssetIds,
	/** The version each popup picture shows, by photo id (R4-1; media step 4d). Empty: the shop's own pick. */
	imageVersions: z.record(z.string(), z.string()).default({}),
	popupImageSide: PopupImageSide.default('right'),
	nowLiveDays: z.number().int().min(0).max(60).default(3),
	launch: LaunchSetup.default({ categoryIds: [], tagIds: [], productIds: [], heldProductIds: [] }),
	sale: SaleSetup.default({ categories: [], tags: [], products: [], includeSets: false }),
});
export type ShopEventWrite = z.infer<typeof ShopEventWrite>;

export const ShopEventCreate = ShopEventWrite.extend({ type: ShopEventType });
export type ShopEventCreate = z.infer<typeof ShopEventCreate>;

/** Save on an event already made: the form, and the revision it was opened at. */
export const ShopEventUpdate = ShopEventWrite.extend({ revision: ShopEvent.shape.revision.unwrap() });
export type ShopEventUpdate = z.infer<typeof ShopEventUpdate>;

/** A running sale may move only its end time, through the form or End now. */
export const ShopEventEndWrite = z.object({ endsAt: IsoDateTime });
export type ShopEventEndWrite = z.infer<typeof ShopEventEndWrite>;

export const AdminShopEventListQuery = z.object({
	search: z.string().max(100).optional(),
	/** Only these events (a commission rule reading the names of the sale events it holds). */
	ids: ListIds.optional(),
	type: ShopEventType.optional(),
	status: ShopEventStatus.optional(),
	/** Only items the shop shows that still lack text in this language (Settings › Languages). */
	missing: LocaleCode.optional(),
	/** The All events table's sortable columns. Left out: newest start first. */
	sort: z.enum(['name', 'startsAt', 'endsAt']).optional(),
	direction: z.enum(['asc', 'desc']).default('desc'),
	page: z.coerce.number().int().positive().default(1),
	pageSize: z.coerce.number().int().positive().max(100).default(20),
});
export type AdminShopEventListQuery = z.infer<typeof AdminShopEventListQuery>;

export const AdminShopEventListResponse = z.object({
	items: z.array(ShopEvent),
	total: z.number().int().nonnegative(),
	page: z.number().int().positive(),
	pageSize: z.number().int().positive(),
});
export type AdminShopEventListResponse = z.infer<typeof AdminShopEventListResponse>;

/** Why an event can't be saved or published: one problem per line, in the admin's words. */
export const ShopEventProblem = z.object({
	code: z.enum([
		'missing_text',
		'missing_start',
		'missing_end',
		'start_passed',
		'end_passed',
		'end_before_start',
		/** Past the planning horizon (Settings › Date rules); `detail` holds the last day a plan may have. */
		'too_far_ahead',
		'no_items',
		'not_draft',
		'not_ready',
		'bad_rule',
		'overlap',
		'unknown_item',
	]),
	/** The field or item the problem belongs to: `title:bn`, a product id, a category id, a tag id. */
	target: z.string().default(''),
	locale: z.string().nullable().default(null),
	/** Go Live gaps for `not_ready`; the clashing sale's name for `overlap`. */
	gaps: z.array(GoLiveGap).default([]),
	detail: z.string().default(''),
});
export type ShopEventProblem = z.infer<typeof ShopEventProblem>;

export const ShopEventPublishResult = z.object({
	published: z.boolean(),
	problems: z.array(ShopEventProblem),
	event: ShopEvent.nullable(),
});
export type ShopEventPublishResult = z.infer<typeof ShopEventPublishResult>;

/** One item on the Items tab or the Review tab, with what the admin needs to see. */
export const ShopEventItemRow = z.object({
	productId: Id,
	sku: z.string(),
	title: z.string(),
	status: z.string(),
	/** Where the item came from: a picked category, a picked tag, or picked on its own (both null). */
	categoryId: Id.nullable(),
	tagId: Id.nullable(),
	held: z.boolean(),
	/** Launch: Go Live gaps; empty means ready. */
	gaps: z.array(GoLiveGap).default([]),
});
export type ShopEventItemRow = z.infer<typeof ShopEventItemRow>;

/** The Review tab of a sale: every SKU's final price and the rule it came from. */
export const ShopEventPriceRow = z.object({
	productId: Id,
	productTitle: z.string(),
	sku: z.string(),
	/** What the prices are for: one piece, or one metre of cloth. */
	soldBy: z.enum(['piece', 'metre']).default('piece'),
	normalINR: Rupees,
	saleINR: Rupees.nullable(),
	/** `product`, `exception`, `category`, `tag`, or `held`. */
	source: z.enum(['product', 'exception', 'category', 'tag', 'held']),
	/** The category or the tag the rule came from, when it came from one. */
	categoryId: Id.nullable(),
	tagId: Id.nullable(),
	/** More than 60% off: probably a typing slip. */
	warning: z.boolean(),
	/** The rule cannot apply to this price: ₹ 0 or less, above normal, or more off than the price. */
	refused: z.boolean(),
});
export type ShopEventPriceRow = z.infer<typeof ShopEventPriceRow>;

export const ShopEventReview = z.object({
	items: z.array(ShopEventItemRow),
	prices: z.array(ShopEventPriceRow),
	problems: z.array(ShopEventProblem),
	recipients: z.number().int().nonnegative(),
});
export type ShopEventReview = z.infer<typeof ShopEventReview>;

const ShopEventGroupProducts = z.array(
	z.object({
		productId: Id,
		sku: z.string(),
		title: z.string(),
		status: z.string(),
		skus: z.array(z.object({ sku: z.string(), normalINR: Rupees })),
	}),
);

/** The products in one category, for the launch item list and the sale exceptions modal. */
export const ShopEventCategoryProducts = z.object({ categoryId: Id, products: ShopEventGroupProducts });
export type ShopEventCategoryProducts = z.infer<typeof ShopEventCategoryProducts>;

/** The products with one tag, and how many: the sale's tag rule and its exceptions modal. */
export const ShopEventTagProducts = z.object({ tagId: Id, products: ShopEventGroupProducts });
export type ShopEventTagProducts = z.infer<typeof ShopEventTagProducts>;

// ── Public read ────────────────────────────────────────────────────────────────

/** One published event as the shop shows it, in one language. */
export const PublicShopEvent = z.object({
	id: Id,
	type: ShopEventType,
	title: z.string(),
	message: z.string(),
	/** `upcoming` before the start, `running` during a sale, `launched` after a launch's start. */
	phase: z.enum(['upcoming', 'running', 'launched']),
	startsAt: IsoDateTime,
	endsAt: IsoDateTime.nullable(),
	/** The moment the countdown runs to: the start, or a running sale's end. Null after a launch. */
	countdownTo: IsoDateTime.nullable(),
	/** When the popup stops for good: a sale's end, or 60 days after a launch's start. */
	popupUntil: IsoDateTime.nullable(),
	/** The top bar line stays until then. */
	stripUntil: IsoDateTime.nullable(),
	showCountdown: z.boolean(),
	linkHref: z.string().nullable(),
	/** The popup pictures that can be shown, in order. Empty when there are none or the popup is off. */
	popupImages: z.array(ResolvedImage),
	popupImageSide: PopupImageSide,
});
export type PublicShopEvent = z.infer<typeof PublicShopEvent>;

export const PublicShopEventsResponse = z.object({
	/** The server's clock, so a shopper's wrong clock can't change the countdown. */
	serverNow: IsoDateTime,
	items: z.array(PublicShopEvent),
});
export type PublicShopEventsResponse = z.infer<typeof PublicShopEventsResponse>;

/** The admin's popup preview link: a random token that works for 30 minutes. */
export const ShopEventPreviewLink = z.object({
	token: z.string(),
	expiresAt: IsoDateTime,
});
export type ShopEventPreviewLink = z.infer<typeof ShopEventPreviewLink>;

/** The shop reads one event's popup through its preview link, published or not. */
export const PublicShopEventPreviewQuery = z.object({
	token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
	locale: z
		.string()
		.regex(/^[a-z]{2}$/)
		.default('en'),
});
export type PublicShopEventPreviewQuery = z.infer<typeof PublicShopEventPreviewQuery>;

export const PublicShopEventsQuery = z.object({
	locale: z
		.string()
		.regex(/^[a-z]{2}$/)
		.default('en'),
});
export type PublicShopEventsQuery = z.infer<typeof PublicShopEventsQuery>;

/** Every media asset an event points at; the media garbage collector reads this list. */
export const shopEventAssetIds = (event: Pick<ShopEvent, 'popupAssetIds'>): string[] => [...event.popupAssetIds];
