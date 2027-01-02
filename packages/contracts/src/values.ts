/**
 * Plain values the browser apps take from the contracts, as `@saha-textile/contracts/values`.
 *
 * The package's own entry is a CommonJS build with every contract and zod in it: a page that takes one number from it
 * carries all of them, and Vite's development server can't load it at all. This file and what it names import nothing,
 * so a page gets the value alone. A schema never belongs here.
 */
export { PERMISSION_CODES, PERMISSIONS_NOT_IN_USE } from './permission-codes';
export { normalisePhone } from './phone-text';
export {
	EXPORT_BODY_MAX_BYTES,
	EXPORT_PDF_CELLS_MAX,
	EXPORT_PDF_ROWS_MAX_BYTES,
	EXPORT_ROWS_MAX,
	exportParts,
	exportRoom,
	type ExportOrder,
	type ExportPart,
	type ExportRoom,
} from './export-parts';

/** The most records one list read is asked for by their ids. */
export const LIST_IDS_MAX = 50;

/**
 * The header with the reason for a late cash entry that doesn't fit the closed sheet (`CashSheetReason`), through
 * `encodeURIComponent`. It goes with the request itself, since any document that moves cash may need it.
 */
export const CASH_SHEET_REASON_HEADER = 'x-cash-sheet-reason';

/**
 * The header with the once-only key of a save that adds something (IETF draft "The Idempotency-Key HTTP Header Field"):
 * a UUID in double quotes, made when the form is opened and sent with every try of it. `once.ts` holds its shape.
 */
export const ONCE_KEY_HEADER = 'idempotency-key';

/**
 * What the API's answers say of its general request limit, which counts the calls of one address together: how many it
 * takes in its window, how many of them are left, in how many seconds the window ends, and, when it refused one (429),
 * after how many seconds to call again.
 */
export const REQUEST_LIMIT_HEADERS = {
	limit: 'x-ratelimit-limit',
	left: 'x-ratelimit-remaining',
	endsIn: 'x-ratelimit-reset',
	retryAfter: 'retry-after',
} as const;

/** The largest file a books import takes; `books-import.ts` says what follows from it. */
export const IMPORT_FILE_MAX_BYTES = 5 * 1024 * 1024;

/** How many marked rows of a file that is brought in, and how many parcels of a delivery partner's bill, stand on a page. */
export const FILE_IMPORT_PAGE = 50;
export const BILL_PARCELS_PAGE = 50;

/** How long one season of the insights settings can be: a year, with the day a leap year has more. */
export const INSIGHT_SEASON_MAX_DAYS = 366;

/** The most a shopper takes from one level of a set. */
export const BUNDLE_TAKE_MAX = 20;

/** The most products a level of a set offers when it is filled from a category. */
export const BUNDLE_CATEGORY_MAX = 50;

/** The most characters each box of the shop's Contact us form takes; the API checks a message against the same. */
export const CONTACT_MAX = { name: 80, email: 254, phone: 20, subject: 120, message: 2_000 } as const;

/** How often a message plan's count starts again: each day, each Monday or each month, by India's calendar. */
export const NOTIFICATION_PLAN_PERIODS = ['day', 'week', 'month'] as const;

/** When a message of Settings › Notifications was saved last: the newest of its channel rows; null when it has none. */
export const messageSavedAt = (rows: readonly ({ updatedAt?: string } | null)[]): string | null =>
	rows
		.map((row) => row?.updatedAt ?? '')
		.sort()
		.at(-1) || null;

/** A bank's own monthly invoice for its charges is kept under its account's ledger, in place of a payment method's row. */
const BANK_INVOICE = 'bank:';
export const bankInvoiceOf = (ledgerId: string): string => `${BANK_INVOICE}${ledgerId}`;
/** The ledger of the bank account a fee invoice is for; null when a payment method's provider sent it. */
export const bankOfFeeInvoice = (methodRowId: string): string | null =>
	methodRowId.startsWith(BANK_INVOICE) ? methodRowId.slice(BANK_INVOICE.length) : null;

/** The most colours one round swatch draws. A value with more of them takes a picture look. */
export const SWATCH_COLOURS_MAX = 4;
