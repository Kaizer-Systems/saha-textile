import { z } from 'zod';

import { toLatinDigits } from './phone-text';
import { LIST_IDS_MAX } from './values';

/**
 * The locked primary/fallback locale. English is the primary locale and every
 * `I18nString` must carry it (owner lock: i18n section).
 */
export const PRIMARY_LOCALE = 'en';

/**
 * A locale code: BCP-47 primary subtag plus an optional region (`en`, `bn`, `en-IN`).
 *
 * Deliberately NOT an enum. Which locales a deployment actually serves is
 * CONFIGURATION, not a contract constant — the active set has already moved twice
 * (en+bn → en+fr → en+bn, Bengali replacing French on 2026-11-08). Keeping the
 * set in `ActiveLocaleConfig` means adding, swapping, or retiring a locale is a config
 * change, never a contracts/API change.
 */
export const LocaleCode = z
	.string()
	.regex(/^[a-z]{2,3}(?:-[A-Z]{2})?$/, 'must be a locale code such as `en`, `bn`, or `en-IN`');
export type LocaleCode = z.infer<typeof LocaleCode>;

/**
 * Which locales this deployment serves, and which one is the default. Validated
 * wherever locale configuration enters the system (API env/config, admin settings).
 */
export const ActiveLocaleConfig = z
	.object({
		default: LocaleCode.default(PRIMARY_LOCALE),
		/** The languages the shop shows. */
		active: z.array(LocaleCode).min(1),
		/** The languages staff may turn the admin into (Settings › Languages, Admin switch). */
		admin: z.array(LocaleCode).optional(),
		/**
		 * Languages the shop showed once and no longer shows: their `/xx/…` addresses answer 301
		 * to the same page in English.
		 */
		redirect: z.array(LocaleCode).optional(),
	})
	.refine((config) => config.active.includes(config.default), {
		message: '`active` must contain the `default` locale',
		path: ['active'],
	})
	.refine((config) => config.active.includes(PRIMARY_LOCALE), {
		message: 'the primary locale `en` must stay active (I18nString requires it)',
		path: ['active'],
	});
export type ActiveLocaleConfig = z.infer<typeof ActiveLocaleConfig>;

/**
 * Localized string. Requires `en` (the fallback locale) and allows any other
 * locale key (e.g. `bn`). Mirrors the i18n objects stored in the DB.
 */
export const I18nString = z.object({ en: z.string() }).catchall(z.string());
export type I18nString = z.infer<typeof I18nString>;

/** Loose localized map (may be empty / partial) — used for optional SEO fields. */
export const LocalizedText = z.record(z.string(), z.string());
export type LocalizedText = z.infer<typeof LocalizedText>;

export { toLatinDigits };

/**
 * Text as it is stored: one Unicode form, trimmed, repeated spaces collapsed, and invisible
 * characters removed apart from the two joiners Bengali needs (U+200C, U+200D).
 */
export const cleanText = (value: string): string =>
	value
		.normalize('NFC')
		.replace(/[\u200B\u2060\uFEFF\u00AD]/g, '')
		.replace(/\s+/g, ' ')
		.trim();

/** The message code a form shows as "Please use English letters" in every language. */
export const ENGLISH_LETTERS_ONLY = 'english_letters_only';

/**
 * A person's name in English letters (BN-12): every stored name, profile, recipient and billing,
 * is what couriers, invoices and staff searches read, so it is never in Bengali script.
 */
export const EnglishName = z
	.string()
	.transform(cleanText)
	.pipe(
		z
			.string()
			.min(1)
			.max(120)
			.regex(/^[A-Za-z][A-Za-z .'-]*$/, ENGLISH_LETTERS_ONLY),
	);

/** A delivery detail in English letters and digits (BN-12), Bengali digits converted first. */
export const EnglishDeliveryText = z
	.string()
	.transform((value) => toLatinDigits(cleanText(value)))
	.pipe(z.string().regex(/^[A-Za-z0-9 .,'’\-/#&()]*$/, ENGLISH_LETTERS_ONLY));

/** Digits only after conversion: PIN codes and phone numbers. */
export const LatinDigits = z.string().transform((value) => toLatinDigits(cleanText(value)));

/** Domain identifier (string ids such as `cat_pure_silk`, `prod_5557`). */
export const Id = z.string().min(1);
export type Id = z.infer<typeof Id>;

/** A list read's `ids=a,b,c`: only these records, each once, `LIST_IDS_MAX` at the most. */
export const ListIds = z.preprocess(
	(value) => (typeof value === 'string' ? [...new Set(value.split(',').filter(Boolean))] : value),
	z.array(Id).min(1).max(LIST_IDS_MAX),
);

/** Lowercase, hyphen-separated URL slug. */
export const Slug = z
	.string()
	.min(1)
	.regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'web_address_shape');
export type Slug = z.infer<typeof Slug>;

/**
 * Canonical price, always in INR (rupees). Per the architecture, all other
 * currencies are derived at request time in the backend — never stored.
 */
export const PriceINR = z.number().finite().nonnegative();
export type PriceINR = z.infer<typeof PriceINR>;

/**
 * True when an amount carries no more than two decimals. Read on the number's shortest decimal text, so a typed 1499.99
 * passes and 1499.999 does not, at any size.
 */
export function hasAtMostTwoDecimals(amount: number): boolean {
	if (!Number.isFinite(amount)) return false;
	const text = String(Math.abs(amount));
	// Exponent text appears only for amounts under a millionth (never two decimals unless zero) or from 1e21 (whole).
	if (text.includes('e')) return Number.isInteger(amount);
	return (text.split('.')[1] ?? '').length <= 2;
}

/**
 * A rupee amount typed from a document someone else issued (a supplier's bill, an expense bill): kept exactly as
 * entered, with at most two decimals, and never rounded up or down (owner's money rule, 19 Dec 2026).
 */
export const EnteredINR = PriceINR.refine(hasAtMostTwoDecimals, { message: 'two_decimals' });

/**
 * B-06: the largest amount the books hold on one voucher line, in paise (₹1,000 crore). A technical ceiling of the
 * ledger, not a law value: every document that posts is checked against it when it is saved, so a size the books
 * cannot hold is refused at the field it was typed in, never first at posting.
 */
export const BOOKS_PAISE_MAX = 1_000_000_000_000;
/** The books' ceiling in rupees. */
export const BOOKS_INR_MAX = BOOKS_PAISE_MAX / 100;
/**
 * B-06: the factors of a line are bounded too, so quantity × price stays exact in a JavaScript number (below 2^53
 * paise) before any total is checked: at most a million stock units on one line (pieces, or tenths of a metre) and at
 * most ₹1 crore a unit. Technical ceilings, not law values.
 */
export const LINE_UNITS_MAX = 1_000_000;
export const UNIT_PRICE_INR_MAX = 10_000_000;

/**
 * A typed rupee amount that may go below nought (an overdrawn bank's opening balance): at most two decimals, either
 * sign (owner, 23 Dec 2026, B11-ED3T: every amount typed on an accounts document takes two decimals at most).
 */
export const SignedEnteredINR = z.number().finite().refine(hasAtMostTwoDecimals, { message: 'two_decimals' });

/**
 * A catalog price in whole rupees. Paise are not a saree price. Foreign
 * currencies may still show decimals; that conversion is never written back here.
 */
export const CatalogRupee = PriceINR.refine(Number.isInteger, { message: 'price_whole_rupees' });
export type CatalogRupee = z.infer<typeof CatalogRupee>;

/** ISO 4217 currency code (uppercase alpha-3), e.g. `INR`, `USD`. */
export const CurrencyCode = z.string().regex(/^[A-Z]{3}$/, 'must be an ISO 4217 alpha-3 code');
export type CurrencyCode = z.infer<typeof CurrencyCode>;

/**
 * A money amount in a specific currency — the TRANSPORT shape for an amount that has
 * already been computed server-side (a converted display price, a quoted shipping
 * charge, an order total).
 *
 * It is never an input to money math: canonical storage stays `PriceINR`, and every
 * conversion/gross-up/tax computation runs server-side behind a strategy that reads
 * config. A client must never send a `Money` and expect it to be trusted.
 */
export const Money = z.object({
	currency: CurrencyCode,
	amount: z.number().finite(),
});
export type Money = z.infer<typeof Money>;

/** True when `YYYY-MM-DD` at the start of the text names a day the calendar has (no 30 February, no month 13). */
export function isCalendarDate(text: string): boolean {
	const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
	if (!match) return false;
	const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
	const date = new Date(Date.UTC(year, month - 1, day));
	return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/**
 * ISO-8601 datetime string (transport representation of dates): a real calendar day, `T`, hours and minutes, optional
 * seconds and fraction, and `Z` or an offset, as `Date.prototype.toISOString` and other systems write it.
 */
export const IsoDateTime = z
	.string()
	.regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/, 'must be an ISO 8601 datetime')
	.refine((text) => isCalendarDate(text) && !Number.isNaN(Date.parse(text)), 'must be an ISO 8601 datetime')
	.describe('ISO 8601 datetime string');
export type IsoDateTime = z.infer<typeof IsoDateTime>;

/** A calendar date with no time, `YYYY-MM-DD` (bill dates, due dates, books-closed date). */
export const IsoDate = z
	.string()
	.regex(/^\d{4}-\d{2}-\d{2}$/, { message: 'date_shape' })
	.refine(isCalendarDate, { message: 'date_shape' });
export type IsoDate = z.infer<typeof IsoDate>;

/**
 * What a save over a record names: `updatedAt` of the copy its form was filled from, null when nobody had saved one yet.
 * The API refuses an older copy, so nobody writes over what somebody else has saved meanwhile.
 */
export const filledFrom = { expectedUpdatedAt: IsoDateTime.nullable() };

/** SEO metadata block (localized title/description, optional). */
export const SeoMeta = z.object({
	title: LocalizedText.optional(),
	description: LocalizedText.optional(),
});
export type SeoMeta = z.infer<typeof SeoMeta>;

/**
 * Default and maximum page size for paginated list endpoints. Transport defaults,
 * not business policy — a surface may narrow them, and no endpoint may exceed
 * `MAX_PAGE_SIZE` (unbounded reads are how list endpoints become an availability risk).
 */
export const DEFAULT_PAGE_SIZE = 24;
export const MAX_PAGE_SIZE = 200;

/** Standard page/pageSize query for every paginated list endpoint. */
export const PageQuery = z.object({
	page: z.number().int().positive().default(1),
	pageSize: z.number().int().positive().max(MAX_PAGE_SIZE).default(DEFAULT_PAGE_SIZE),
});
export type PageQuery = z.infer<typeof PageQuery>;

/** Pagination metadata returned alongside a page of items. */
export const PageMeta = z.object({
	page: z.number().int().positive(),
	pageSize: z.number().int().positive(),
	total: z.number().int().nonnegative(),
	totalPages: z.number().int().nonnegative(),
	hasNext: z.boolean(),
	hasPrev: z.boolean(),
});
export type PageMeta = z.infer<typeof PageMeta>;

/**
 * Builds the standard `{ items, meta }` page envelope for an item schema, so every
 * list response has the same shape:
 *
 *     export const ProductListResponse = paginated(Product);
 */
export const paginated = <TItem extends z.ZodType>(item: TItem) =>
	z.object({
		items: z.array(item),
		meta: PageMeta,
	});

/** Typed view of a page envelope (mirrors `paginated()` output). */
export type Paginated<TItem> = { items: TItem[]; meta: PageMeta };

/**
 * Stable, machine-readable API error codes. Kept deliberately small and transport-shaped
 * (HTTP-status-aligned); domain-specific detail belongs in `issues`, not in new codes.
 */
export const ApiErrorCode = z.enum([
	'bad_request',
	'validation_failed',
	'unauthorized',
	'forbidden',
	'not_found',
	'conflict',
	'rate_limited',
	'payload_too_large',
	'unsupported_media_type',
	'internal',
]);
export type ApiErrorCode = z.infer<typeof ApiErrorCode>;

/**
 * Why a SESSION-BOUND request was refused, for clients that must react differently to
 * different refusals — chiefly "rotate the access cookie" versus "sign out and stop asking".
 *
 * Every value here describes the CALLER'S OWN session, which they proved by presenting their
 * own cookie. That is the property that makes the sub-code safe to publish, and it is the
 * reason there is deliberately no value for a refused credential.
 *
 * A pre-authentication refusal — wrong password, wrong PIN, locked PIN, unknown account —
 * MUST stay the bare `unauthorized` envelope with no reason attached. Distinguishing "wrong
 * PIN" from "PIN locked" before the caller has proven who they are is an account-enumeration
 * oracle: five wrong PINs against a guessed identifier would answer "locked" for a real
 * administrator and "invalid" for a stranger, confirming the account exists. The lock state
 * is safe to surface only AFTER the operator authenticates some other way, which is a
 * session-bound surface and therefore belongs to the PIN-management work, not to login.
 */
export const AuthRefusalReason = z.enum([
	/** No session cookie was presented, or it was for a different audience. */
	'session_missing',
	/** The access cookie is present but expired or unverifiable — rotation may recover it. */
	'session_expired',
	/** The session was revoked: logout, refresh-family reuse, or a bumped token version. */
	'session_revoked',
	/** The grant list changed underneath a live session; re-authentication is required. */
	'permissions_changed',
	/** The account itself is no longer active, so no session can be re-established. */
	'account_inactive',
	/** The CSRF token was missing or stale (403). Fetch a new one and retry once. */
	'csrf_rejected',
	/**
	 * Admin only: the session is behind the 15-minute lock. Not recoverable by rotation, and not
	 * a sign-out: the operator proves presence with the PIN or password, then the request can run.
	 */
	'session_locked',
]);
export type AuthRefusalReason = z.infer<typeof AuthRefusalReason>;

/**
 * A key a form that moves money makes once, when it opens, and sends with every press of its button: a double press, or
 * a retry after an answer that never came, is then booked once and answered with what the first one booked. It is
 * always made by the form: a key the server makes for each call guards nothing.
 */
export const FormKey = z.string().regex(/^[\w-]{8,80}$/, { message: 'form_key_shape' });
export type FormKey = z.infer<typeof FormKey>;

/** One field-level validation problem (Zod issue, flattened for transport). */
export const FieldIssue = z.object({
	path: z.array(z.union([z.string(), z.number()])).default([]),
	message: z.string().min(1),
	code: z.string().optional(),
	/**
	 * Plain values a coded refusal hands the screen for its own words, set only by server code that
	 * chose them (a stale save's `changedBy` name and `changedAt` time). Never a raw error payload.
	 */
	params: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
});
export type FieldIssue = z.infer<typeof FieldIssue>;

/**
 * The single error shape every endpoint returns on failure.
 *
 * Fail closed and never leak internals (AGENTS §6): `message` is safe for a client to
 * display, and stack traces, driver/provider payloads, SQL/Mongo detail, and internal
 * identifiers never appear here. `requestId` is what support correlates against the logs.
 */
export const ApiError = z.object({
	code: ApiErrorCode,
	message: z.string().min(1),
	issues: z.array(FieldIssue).default([]),
	requestId: z.string().nullable().default(null),
	/**
	 * Present only on session-bound refusals. Absent is the norm and carries meaning of its
	 * own: the server declined to say more, so a client must not infer anything from silence.
	 */
	reason: AuthRefusalReason.optional(),
});
export type ApiError = z.infer<typeof ApiError>;

/** Error response envelope: `{ "error": { ... } }`. */
export const ApiErrorResponse = z.object({ error: ApiError });
export type ApiErrorResponse = z.infer<typeof ApiErrorResponse>;
