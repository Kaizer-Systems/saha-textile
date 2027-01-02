import { COLLECTION_NAMES } from './collection-names';
import { ACCOUNT_STAFF_ID_KEY } from './models/admin-user.model';
import { BOOKS_IMPORT_KEY, PAYOUT_HOLD_KEY } from './models/bank.model';
import { COMMISSION_ENTRY_KEY } from './models/commission.model';
import { IS_TEXT } from './models/is-text';
import { MESSAGE_CHANNEL_KEY } from './models/governance.model';
import { IMPORT_UNDER_WAY_KEY } from './models/file-import.model';
import { HELD_OFFER_SMS_KEY } from './models/held-offer-sms.model';
import { ISSUED_NUMBER_KEY } from './models/issued-number.model';
import {
	CHECKOUT_ORDER_KEY,
	EMPLOYEE_LOGIN_KEY,
	INVOICED_LINE_KEY,
	OPEN_DISPUTE_KEY,
	ORDER_PARCEL_NUMBER_KEY,
	ORDER_REQUEST_NUMBER_KEY,
	SOLD_CARD_LINE_KEY,
	TDS_CHALLAN_KEY,
} from './models/guarded-indexes';
import { CONSENT_CUSTOMER_KEY, CONSENT_GUEST_KEY, CONSENT_REQUEST_KEY } from './models/marketing-consent.model';
import { ONCE_KEY_KEY } from './models/once-key.model';
import { WELCOME_COUPON_KEY } from './models/orders-build.model';
import { PAPER_BOOK_PREFIX_KEY, PAPER_LEAF_KEY } from './models/paper-book.model';
import { PARTY_OPENING_KEY } from './models/party-openings.model';
import { LIVE_EXTRA_KEY } from './models/rbac.model';
import { REFUND_VOUCHER_EVENT_KEY, REFUND_VOUCHER_NUMBER_KEY } from './models/returns.model';
import { SUPPLIER_BILL_KEY, SUPPLIER_RETURN_NOTE_KEY } from './models/purchasing.model';
import { PRODUCT_TAG_NAME_KEY } from './models/product-tag.model';
import { SEARCH_TERM_NAME_KEY } from './models/search-dictionary.model';
import { HAS_NUMBER, REGISTRATION_NUMBER_KEY } from './models/self-invoices.model';
import { OPEN_NOTE_KEY } from './models/stock-out-note.model';

/**
 * "Once per" rules (NCOPY-DESIGN §3.2): every rule of the form "one card per order line", "one coupon use per order",
 * "one draft per rent day" is a unique index, so two copies racing end with one row and a duplicate-key answer the code
 * treats as "already done". A claim or a lease can lapse while a slow holder still works; the index cannot.
 *
 * New "once per" code adds its line here. `test/once-per.unit.test.ts` checks each line against the schemas' declared
 * indexes (and the guarded ones), and `test/once-per-indexes.test.ts` against the indexes a test database really holds.
 * A rule keyed by `_id` (a job lease per job name, a change signal per topic) is unique by nature and needs no line.
 *
 * Turns (`cashTurns`, one row per name, keyed by `_id`) are for steps no unique key can keep apart, because they judge by
 * many rows. Each step writes the row in its own transaction, so of two at once one runs again on what the other saved:
 * - `ledger:<ledger>`: what a cash box should hold, for a payment out of it and an entry of an earlier day in it;
 * - `account:<business>`: what a business owes and is owed;
 * - `books-month:<month>`: whether a month of the books takes an entry. Every entry dated in it takes the turn, and so do
 *   its locks, a return that covers it marked filed and the close of its year. The month of the day before the books
 *   start holds what stood before them (opening balances, opening stock): the close of their first year takes that
 *   month's turn too;
 * - `ledger-role:<role>`: which ledger plays a role in the books: the role given to a ledger by a person or a chart
 *   template, and its ledger made at the first use;
 * - `gst-returns:<registration>`: a GST return being closed, and the papers issued under its GSTIN;
 * - `stockCount`: a stock count being posted, and goods counted before their bill was entered;
 * - `openingStock`, `broughtInBalances`: the day the books start, and the balances brought in from before it;
 * - `attendance:<month>`: a month of attendance being locked, and every mark, change, request or penalty of its days;
 * - `leave:<employee>`: the days of leave one person has left, for each request for their leave;
 * - `storeLocations`: which place in the list of stores is the last, for each new store;
 * - `companyKind`: the kind of business, for a save that changes it and the set-up of the books for it;
 * - `home-state`: the State of the shop's GSTIN, for the save that changes it and each supplier or business saved with a
 *   tax type worked out from it;
 * - `payee:<day>:<person>` and a buyer's day: the limits on cash to or from one person;
 * - `old-addresses`: where the shop's old addresses lead. Each is worked out from all the others, so without it two saves
 *   at once could point two addresses at each other. Written only when an address changes.
 */
export interface OncePerRule {
	/** The rule in words. */
	rule: string;
	collection: string;
	/** The unique key, in index order. */
	key: Readonly<Record<string, 1 | -1>>;
	/** Only the rows the rule is about, when not every row is (rows with a key, live cards). */
	partialFilterExpression?: Readonly<Record<string, unknown>>;
	/** Built by its own release step once the data allows it, never declared on the schema (`guarded-indexes.ts`). */
	guarded?: boolean;
}

const hasString = (field: string) => ({ [field]: IS_TEXT });

export const ONCE_PER: readonly OncePerRule[] = [
	{
		rule: 'one done save per person, route and once-only key: a form saved twice, or again after a lost answer, adds one record (31 Dec 2026)',
		collection: COLLECTION_NAMES.OnceKey,
		key: ONCE_KEY_KEY.key,
	},
	{
		rule: 'one file of a kind under way for a place: another one waits until the first has ended (1 Jan 2027)',
		collection: COLLECTION_NAMES.FileImport,
		key: IMPORT_UNDER_WAY_KEY.key,
		partialFilterExpression: IMPORT_UNDER_WAY_KEY.partialFilterExpression,
	},
	{
		rule: 'one live sold gift card per order line (MC-11, N-07)',
		collection: SOLD_CARD_LINE_KEY.collection,
		key: SOLD_CARD_LINE_KEY.key,
		partialFilterExpression: SOLD_CARD_LINE_KEY.partialFilterExpression,
		guarded: true,
	},
	{
		rule: 'one issued tax invoice per order line (OS-05, audit verdict 23 Dec 2026)',
		collection: INVOICED_LINE_KEY.collection,
		key: INVOICED_LINE_KEY.key,
		partialFilterExpression: INVOICED_LINE_KEY.partialFilterExpression,
		guarded: true,
	},
	{
		rule: 'one open stock-out note per order and place (Order to Invoice brief)',
		collection: COLLECTION_NAMES.StockOutNote,
		key: OPEN_NOTE_KEY.key,
		partialFilterExpression: OPEN_NOTE_KEY.partialFilterExpression,
	},
	{
		rule: 'one commission entry per sale line and step, salesman change, or credit note issued or undone and entry (Salesman and commission brief)',
		collection: COLLECTION_NAMES.CommissionEntry,
		key: COMMISSION_ENTRY_KEY.key,
	},
	{
		rule: 'one issued document number per series, scope, year and count (numbering review, 23 Dec 2026)',
		collection: COLLECTION_NAMES.IssuedNumber,
		key: ISSUED_NUMBER_KEY.key,
	},
	{
		rule: 'one paper invoice book per prefix, its slash or dash left out (date rules, version 2, 26 Dec 2026)',
		collection: COLLECTION_NAMES.PaperBook,
		key: PAPER_BOOK_PREFIX_KEY.key,
	},
	{
		rule: 'one line per leaf of a paper invoice book: entered or cancelled, once (date rules, version 2, 26 Dec 2026)',
		collection: COLLECTION_NAMES.PaperLeaf,
		key: PAPER_LEAF_KEY.key,
	},
	{
		rule: 'one parcel per order and parcel number (numbering review, 23 Dec 2026, N8)',
		collection: ORDER_PARCEL_NUMBER_KEY.collection,
		key: ORDER_PARCEL_NUMBER_KEY.key,
		partialFilterExpression: ORDER_PARCEL_NUMBER_KEY.partialFilterExpression,
		guarded: true,
	},
	{
		rule: 'one payment request per order and request number (numbering review, 23 Dec 2026, N8)',
		collection: ORDER_REQUEST_NUMBER_KEY.collection,
		key: ORDER_REQUEST_NUMBER_KEY.key,
		partialFilterExpression: ORDER_REQUEST_NUMBER_KEY.partialFilterExpression,
		guarded: true,
	},
	{
		rule: 'one document per supplier paper: a supplier, paper class, number and GST financial year, or a bill photo, is held by one purchase entry, expense bill, petty cash bill, note or claim (audit A-28, A-68, MC-03)',
		collection: COLLECTION_NAMES.SupplierBillKey,
		key: SUPPLIER_BILL_KEY.key,
	},
	{
		rule: 'one record per supplier credit note that settles purchase returns (supplier, number and GST financial year): several returns share it, and their shares never come to more than its total',
		collection: COLLECTION_NAMES.SupplierReturnNote,
		key: SUPPLIER_RETURN_NOTE_KEY.key,
	},
	{
		rule: 'one fixed asset per tag (FA-0001; numbering review, 23 Dec 2026, N8: the key was there, unlisted)',
		collection: COLLECTION_NAMES.FixedAsset,
		key: { tag: 1 },
	},
	{
		rule: 'one live extra permission per person and permission (Users and Roles, 23 Dec 2026)',
		collection: COLLECTION_NAMES.AdminUserExtraPermission,
		key: LIVE_EXTRA_KEY.key,
		partialFilterExpression: LIVE_EXTRA_KEY.partialFilterExpression,
	},
	{
		// The reservation that gives IDs out (`staffIdReservations`) is keyed by `_id`, unique by nature.
		rule: 'one account per staff ID (Users and Roles round 2)',
		collection: COLLECTION_NAMES.AdminUser,
		key: ACCOUNT_STAFF_ID_KEY.key,
		partialFilterExpression: ACCOUNT_STAFF_ID_KEY.partialFilterExpression,
	},
	{
		rule: 'one coupon use per coupon and order (MC-12, N-08)',
		collection: COLLECTION_NAMES.CouponUse,
		key: { couponId: 1, orderId: 1 },
	},
	{
		rule: 'one payment per gateway reference',
		collection: COLLECTION_NAMES.Payment,
		key: { gatewayKey: 1 },
		partialFilterExpression: hasString('gatewayKey'),
	},
	{
		rule: 'one stored Contact Us message per imported Gmail message (N-01)',
		collection: COLLECTION_NAMES.ContactMessage,
		key: { gmailMessageId: 1 },
		partialFilterExpression: hasString('gmailMessageId'),
	},
	{
		rule: 'one voucher draft per key, such as a recurring entry and its day (N-02)',
		collection: COLLECTION_NAMES.VoucherDraft,
		key: { key: 1 },
		partialFilterExpression: hasString('key'),
	},
	// The rule every document's own undo rests on (NB-01, A-31): a reversal carries a key of its own, so a double
	// click or two API copies make one. Among them `businessReceipt:<id>:undo` and `:bounced` (a receipt on account
	// entered wrongly, or bounced), `receipt:<paymentId>:undo` and `:bounced` (an order payment typed by hand), and
	// `<documentKey>:undo` for a challan, a return's postings, a credit note, a fee invoice, a payroll run.
	// A fixed asset's own vouchers: `fixedAsset:<id>` (its purchase; one added on the form has the id `fa_<form key>`, so
	// one opening of the form adds one asset and one entry), `fixedAssetDisposal:<id>:<run>` (sold or scrapped;
	// the run counts its disposals, so one undone can be made again), `fixedAssetCreditNote:<id>:<run>` (that sale taken
	// back with a credit note), `fixedAssetCorrection:<id>` (entered by mistake)
	// and `depreciation:<month>`, then `depreciation:<month>:<run>` (that month posted again after Undo this month).
	// `bankTransfer:btr_<form key>`: money moved between two banks, by the key the pop-up made when it opened (`FormKey`).
	// `paymentVoucher:pv_<form key>` and `prepaidUse:ppu_<form key>`: a supplier paid in advance, and "Used this month".
	{
		rule: 'one journal voucher per idempotency key',
		collection: COLLECTION_NAMES.JournalVoucher,
		key: { idempotencyKey: 1 },
		partialFilterExpression: hasString('idempotencyKey'),
	},
	{
		// Only waiting requests are kept (owner, 23 Dec 2026): the email removes one, so a later tap starts a new one.
		rule: 'one WAITING back-in-stock alert per customer and item',
		collection: COLLECTION_NAMES.StockAlert,
		key: { customerId: 1, variantId: 1 },
	},
	{
		rule: 'one message template per message and channel (templates brief question f, 23 Dec 2026)',
		collection: COLLECTION_NAMES.NotificationTemplate,
		key: MESSAGE_CHANNEL_KEY,
	},
	{
		rule: 'one search word for each English name (B-26, 24 Dec 2026)',
		collection: COLLECTION_NAMES.SearchTerm,
		key: SEARCH_TERM_NAME_KEY.key,
		partialFilterExpression: SEARCH_TERM_NAME_KEY.partialFilterExpression,
	},
	{
		rule: 'one product tag for each name, whatever its case and spaces (25 Dec 2026)',
		collection: COLLECTION_NAMES.ProductTag,
		key: PRODUCT_TAG_NAME_KEY,
	},
	{
		rule: 'one marketing consent record per customer (consent brief, 23 Dec 2026)',
		collection: COLLECTION_NAMES.MarketingConsent,
		key: CONSENT_CUSTOMER_KEY.key,
		partialFilterExpression: CONSENT_CUSTOMER_KEY.partialFilterExpression,
	},
	{
		rule: 'one marketing consent record per guest email',
		collection: COLLECTION_NAMES.MarketingConsent,
		key: CONSENT_GUEST_KEY.key,
		partialFilterExpression: CONSENT_GUEST_KEY.partialFilterExpression,
	},
	{
		rule: 'one consent history row per request (a double tap or a retry writes one)',
		collection: COLLECTION_NAMES.MarketingConsentEvent,
		key: CONSENT_REQUEST_KEY.key,
		partialFilterExpression: CONSENT_REQUEST_KEY.partialFilterExpression,
	},
	{ rule: 'one terms row per request', collection: COLLECTION_NAMES.TermsAcceptance, key: { requestKey: 1 } },
	{
		rule: 'at most one welcome coupon among coupons not deleted',
		collection: COLLECTION_NAMES.Coupon,
		key: WELCOME_COUPON_KEY.key,
		partialFilterExpression: WELCOME_COUPON_KEY.partialFilterExpression,
	},
	{
		rule: 'one message per idempotency key (MSG91 outbox)',
		collection: COLLECTION_NAMES.MessageOutbox,
		key: { idempotencyKey: 1 },
		partialFilterExpression: hasString('idempotencyKey'),
	},
	{
		rule: 'one held offer SMS per send key, so it is held once and sent at most once (owner, 23 Dec 2026)',
		collection: COLLECTION_NAMES.HeldOfferSms,
		key: HELD_OFFER_SMS_KEY,
	},
	{ rule: 'one wallet entry per key', collection: COLLECTION_NAMES.WalletEntry, key: { key: 1 } },
	{ rule: 'one gift card ledger entry per key', collection: COLLECTION_NAMES.GiftCardEntry, key: { key: 1 } },
	{
		rule: 'one refund voucher per payment and refund event (this cancel, this press of Cancel pieces, this held-money give-back, this gift card given back, this automatic refund); how much may be refunded on a payment is its own guarded cap (claimRefund)',
		collection: COLLECTION_NAMES.RefundVoucher,
		key: REFUND_VOUCHER_EVENT_KEY,
	},
	{
		rule: 'one refund voucher number per GST registration (numbering review N4; the register of issued numbers guards the series itself)',
		collection: COLLECTION_NAMES.RefundVoucher,
		key: REFUND_VOUCHER_NUMBER_KEY,
	},
	{
		rule: 'one payment voucher number per GST registration, and one supplier payment number in the company (numbering review N4)',
		collection: COLLECTION_NAMES.PaymentVoucher,
		key: REGISTRATION_NUMBER_KEY,
	},
	{
		rule: 'one self-invoice number per GST registration, once issued (numbering review N4)',
		collection: COLLECTION_NAMES.SelfInvoice,
		key: REGISTRATION_NUMBER_KEY,
		partialFilterExpression: HAS_NUMBER,
	},
	{
		rule: 'one opening bill or advance per party, side and number, while it stands',
		collection: COLLECTION_NAMES.PartyOpening,
		key: PARTY_OPENING_KEY.key,
		partialFilterExpression: PARTY_OPENING_KEY.partialFilterExpression,
	},
	{
		rule: 'one PayPal refund per PayPal transaction',
		collection: COLLECTION_NAMES.PaypalRefund,
		key: { transactionId: 1 },
	},
	{
		rule: 'one PayPal dispute draft per gateway case',
		collection: COLLECTION_NAMES.PaymentDispute,
		key: { gateway: 1, caseId: 1 },
	},
	{
		rule: 'one payment dispute still to be decided per payment (audit A-44)',
		collection: OPEN_DISPUTE_KEY.collection,
		key: OPEN_DISPUTE_KEY.key,
		partialFilterExpression: OPEN_DISPUTE_KEY.partialFilterExpression,
		guarded: true,
	},
	{
		rule: 'one cash sheet line per voucher and cash box',
		collection: COLLECTION_NAMES.CashSheetLine,
		key: { voucherId: 1, boxId: 1 },
	},
	{
		rule: 'one TDS deduction per source document',
		collection: COLLECTION_NAMES.TdsDeduction,
		key: { 'source.type': 1, 'source.id': 1 },
	},
	{
		rule: 'one standing TDS challan per month, section, line, payees and CIN (undone ones no longer count)',
		collection: TDS_CHALLAN_KEY.collection,
		key: TDS_CHALLAN_KEY.key,
		partialFilterExpression: TDS_CHALLAN_KEY.partialFilterExpression,
		guarded: true,
	},
	{
		rule: 'one standing books import per set of opening balances, start day and location (undone ones no longer count)',
		collection: COLLECTION_NAMES.BooksImport,
		key: BOOKS_IMPORT_KEY.key,
		partialFilterExpression: BOOKS_IMPORT_KEY.partialFilterExpression,
	},
	{
		// Two references per payout, each held once: at its bank account, and from its gateway or provider's row (core
		// `payoutHolds`). A provider's name is in neither, so another spelling or a renamed row is still the same payout.
		rule: 'one payout per reference at a bank account, and per reference of a gateway or provider’s row',
		collection: COLLECTION_NAMES.Settlement,
		key: PAYOUT_HOLD_KEY.key,
		partialFilterExpression: PAYOUT_HOLD_KEY.partialFilterExpression,
	},
	{ rule: 'one payroll run per month', collection: COLLECTION_NAMES.PayrollRun, key: { month: 1 } },
	{
		rule: 'one login linked to at most one employee',
		collection: EMPLOYEE_LOGIN_KEY.collection,
		key: EMPLOYEE_LOGIN_KEY.key,
		partialFilterExpression: EMPLOYEE_LOGIN_KEY.partialFilterExpression,
		guarded: true,
	},
	{
		rule: 'one active e-invoice or e-way bill per document',
		collection: COLLECTION_NAMES.EDocument,
		key: { kind: 1, documentId: 1 },
		partialFilterExpression: { status: 'active' },
	},
	{ rule: 'one order per order number', collection: COLLECTION_NAMES.Order, key: { orderNumber: 1 } },
	{
		// `counter:<form key>`: the key the counter made for the bill. An exchange's own record sits on the first bill
		// (`counterExchanges`), written over that bill's revision in the exchange's transaction.
		rule: 'one order per order key: Create order, and a counter bill or the new bill of an exchange, pressed twice',
		collection: COLLECTION_NAMES.Order,
		key: { idempotencyKey: 1 },
		partialFilterExpression: hasString('idempotencyKey'),
	},
	{
		rule: 'one shop order per checkout, whatever its amount, until that order is cancelled (audit B-09)',
		collection: CHECKOUT_ORDER_KEY.collection,
		key: CHECKOUT_ORDER_KEY.key,
		partialFilterExpression: CHECKOUT_ORDER_KEY.partialFilterExpression,
		guarded: true,
	},
	{ rule: 'one opening stock sheet per request', collection: COLLECTION_NAMES.OpeningStock, key: { requestKey: 1 } },
	{
		rule: 'one stock change per request key: a repeated press of Adjust, a stock count sent for approval, and the one reversal of a posted count (`count-reversal:<count>`)',
		collection: COLLECTION_NAMES.StockAdjustment,
		key: { requestKey: 1 },
		partialFilterExpression: hasString('requestKey'),
	},
	{
		rule: 'one bank statement line per account and line key',
		collection: COLLECTION_NAMES.BankLine,
		key: { bankAccountId: 1, key: 1 },
	},
];

/** One index as MongoDB lists it (`collection.indexes()`) or a schema declares it. */
export interface IndexShape {
	key: Readonly<Record<string, unknown>>;
	unique?: boolean;
	partialFilterExpression?: Readonly<Record<string, unknown>>;
}

/** JSON with object keys sorted, so two filters written in a different order compare equal. */
function canonical(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
	if (value && typeof value === 'object') {
		const entries = Object.entries(value).sort(([a], [b]) => a.localeCompare(b));
		return `{${entries.map(([name, inner]) => `${JSON.stringify(name)}:${canonical(inner)}`).join(',')}}`;
	}
	return JSON.stringify(value);
}

/** Whether an index enforces a rule: unique, the same key in the same order, and the same partial filter. */
export function enforces(index: IndexShape, rule: OncePerRule): boolean {
	return (
		index.unique === true &&
		JSON.stringify(Object.entries(index.key)) === JSON.stringify(Object.entries(rule.key)) &&
		canonical(index.partialFilterExpression ?? null) === canonical(rule.partialFilterExpression ?? null)
	);
}

/** The rules no index of their collection enforces. */
export function missingOncePer(
	rules: readonly OncePerRule[],
	indexesOf: (collection: string) => readonly IndexShape[],
): OncePerRule[] {
	return rules.filter((rule) => !indexesOf(rule.collection).some((index) => enforces(index, rule)));
}

/** A model as far as its declared indexes go: Mongoose's `Model` fits. */
export interface ModelIndexes {
	collection: { collectionName: string };
	schema: { indexes(): ReadonlyArray<readonly [Record<string, unknown>, Record<string, unknown>?]> };
}

/** The indexes the schemas declare, by collection, plus the guarded ones their release steps build. */
export function declaredIndexes(
	models: readonly ModelIndexes[],
	guarded: readonly {
		collection: string;
		key: Readonly<Record<string, unknown>>;
		partialFilterExpression: Readonly<Record<string, unknown>>;
	}[] = [],
): (collection: string) => IndexShape[] {
	const byCollection = new Map<string, IndexShape[]>();
	const add = (collection: string, index: IndexShape) =>
		byCollection.set(collection, [...(byCollection.get(collection) ?? []), index]);
	for (const model of models) {
		for (const [key, options] of model.schema.indexes()) {
			add(model.collection.collectionName, {
				key,
				unique: options?.['unique'] === true,
				partialFilterExpression: options?.['partialFilterExpression'] as IndexShape['partialFilterExpression'],
			});
		}
	}
	for (const index of guarded) {
		add(index.collection, { key: index.key, unique: true, partialFilterExpression: index.partialFilterExpression });
	}
	return (collection) => byCollection.get(collection) ?? [];
}
