import { purchaseWords } from '@core/purchasing/purchase-refusal';
import { placedRecordKey, placeRefusalKey } from '@shared/util/place-refusal';
import { saidRefusal } from '@shared/util/said-refusals';

import { type RefusalWords, apiSentence, refusalWords } from './books-refusal';

import type { TranslocoService } from '@jsverse/transloco';

/** Refusals of businesses, price zones, coupons and order settings whose words are not under `setup_problem_<code>`. */
export const SETUP_NAMED: Readonly<Record<string, string>> = {
	country_not_offered: 'country_not_offered',
	offers_not_for_businesses: 'cpn_problem_offers_not_for_businesses',
	product_missing: 'ord_problem_product_missing',
	product_tag_missing: 'prod_problem_product_tag_missing',
	setoff_switched_off: 'biz_setoff_switched_off',
	stale_revision: 'ship_err_stale_revision',
	supplier_side_unavailable: 'pur_problem_part_not_set_up',
	welcome_coupon_taken: 'cpn_problem_welcome_coupon_taken',
};

/** Refusals of the paper invoice books whose words are not under `pbk_problem_<code>`. */
export const PAPER_BOOKS_NAMED: Readonly<Record<string, string>> = {
	paper_book_not_found: 'location_problem_not_found',
	stale_revision: 'ship_err_stale_revision',
};

/** Refusals of the Insights pages whose words are not under `ins_problem_<code>`. */
export const INSIGHTS_NAMED: Readonly<Record<string, string>> = {
	stale_revision: 'ship_err_stale_revision',
};

/** Refusals of the locations' pages and of the header's location pill whose words are not under `location_problem_<code>`. */
export const LOCATIONS_NAMED: Readonly<Record<string, string>> = {
	// The bank accounts ticked on the form are saved after the location itself.
	bank_account_not_found: 'bank_problem_bank_account_not_found',
	location_not_found: 'location_problem_not_found',
	location_switch_refused: 'ur_refused_location_switch_refused',
	location_unknown: 'bank_problem_location_unknown',
	stale_revision: 'ship_err_stale_revision',
};

/** Refusals of Page Builder whose words are not under `pb_refused_<code>`: Go Live's own, said beside its checks. */
export const PAGE_BUILDER_NAMED: Readonly<Record<string, string>> = {
	ends_before_start: 'pb_go_live_ends_before_start',
	hand_back_refused: 'pb_go_live_hand_back',
	stale_revision: 'ship_err_stale_revision',
	starts_in_past: 'pb_go_live_starts_in_past',
};

/** Refusals of the reports whose words are not under `report_problem_<code>`. */
export const REPORTS_NAMED: Readonly<Record<string, string>> = {
	export_too_large: 'import_problem_export_too_large',
};

/** Refusals of the document formats and their signatures whose words are not under `docf_problem_<code>`. */
export const DOCUMENT_FORMATS_NAMED: Readonly<Record<string, string>> = {
	document_format_changed: 'docf_changed',
	document_format_not_found: 'docf_not_found',
	document_format_only_format: 'docf_only_format',
	document_format_switch_another: 'docf_switch_another',
	document_signature_no_place: 'docf_sig_no_place',
	document_signature_super_admin_only: 'docf_sig_super_admin_only',
};

/** Refusals of the Gmail mailboxes and the Inbox whose words are not under `mbx_problem_<code>`. */
export const MAILBOXES_NAMED: Readonly<Record<string, string>> = {
	action_needed: 'inbox_filter_need',
	already_sending: 'inbox_already_sending',
	already_sent: 'inbox_undo_too_late',
	conversation_gone: 'inbox_thread_gone',
	criteria_needed: 'inbox_filter_need',
	draft_changed: 'inbox_changed_elsewhere',
	draft_gone: 'inbox_draft_gone',
	end_before_start: 'inbox_vacation_end_before_start',
	filter_gone: 'inbox_filter_gone',
	forwarding_filter: 'inbox_filter_forwarding',
	from_not_allowed: 'inbox_from_rejected',
	gmail_not_answering: 'inbox_gmail_unavailable',
	gmail_not_set_up: 'mailbox_not_set_up',
	mailbox_access_changed: 'mailbox_access_changed',
	mailbox_needs_reconnect: 'inbox_needs_reconnect',
	mailbox_reconnect_for_feature: 'inbox_reconnect_needed_for',
	mailbox_reconnect_for_settings: 'inbox_settings_reconnect',
	mailbox_right_missing_settings: 'inbox_settings_no_right',
	message_needed: 'inbox_vacation_need_message',
	signature_has_pictures: 'inbox_signature_pictures',
	stale_revision: 'ship_err_stale_revision',
	too_many_saved_replies: 'inbox_reply_too_many',
};

/** Refusals of the Media pages whose words are not under `media_refused_<code>`. */
export const MEDIA_NAMED: Readonly<Record<string, string>> = {
	rename_waits: 'file_name_rename_waits',
	zip_empty: 'fm_zip_empty',
	zip_not_ready: 'fm_zip_link_gone',
};

type Words = Pick<TranslocoService, 'translate'>;

/** One group of pages and how a step refused there is said. */
export interface RefusingPages {
	/** A code's word key is this and the code. */
	prefix: string;
	/** The codes whose key is another. */
	named: Readonly<Record<string, string>>;
	/** The addresses its services answer. */
	calls: RegExp;
	/** Said when nothing else is known. */
	failed: string;
	/** Asked last, for a step that another group's services check too. */
	also?: (error: unknown, transloco: Words) => string | null;
}

/**
 * Businesses, price zones, coupons and order settings (a business's own orders, receipts and addresses are an order's).
 * A business that also sells to us is checked as a supplier is (its GSTIN, its papers), in the purchases' words.
 */
export const SETUP_PAGES: RefusingPages = {
	prefix: 'setup_problem_',
	named: SETUP_NAMED,
	calls: /\/admin\/((coupons|zones|order-settings)(\/|\?|$)|businesses(\/[^/?]+(\/(standing|zone|ledger|documents\/.+|set-off-setting|balances))?)?(\?|$))/,
	failed: 'ord_action_failed',
	also: purchaseWords,
};

/** Settings › Document numbering › Paper invoice books, and a book's leaves. */
export const PAPER_BOOK_PAGES: RefusingPages = {
	prefix: 'pbk_problem_',
	named: PAPER_BOOKS_NAMED,
	calls: /\/admin\/paper-books(\/|\?|$)/,
	failed: 'ord_action_failed',
};

export const INSIGHTS_PAGES: RefusingPages = {
	prefix: 'ins_problem_',
	named: INSIGHTS_NAMED,
	calls: /\/admin\/insights(\/|\?|$)/,
	failed: 'ins_save_failed',
};

/** Settings › Locations, a location's own page and the header's pill; a location's bank accounts are ticked on its form. */
export const LOCATIONS_PAGES: RefusingPages = {
	prefix: 'location_problem_',
	named: LOCATIONS_NAMED,
	calls: /\/admin\/(locations|me\/location)(\/|\?|$)/,
	failed: 'location_save_failed',
};

/** Store Front › Page Builder: its pages, layouts, saved blocks and Go Live. */
export const PAGE_BUILDER_PAGES: RefusingPages = {
	prefix: 'pb_refused_',
	named: PAGE_BUILDER_NAMED,
	calls: /\/admin\/page-builder(\/|\?|$)/,
	failed: 'pb_action_failed',
};

/** Accounts › Reports: the statements, the ageing, the report builder, and the books exported for Tally or the CA. */
export const REPORTS_PAGES: RefusingPages = {
	prefix: 'report_problem_',
	named: REPORTS_NAMED,
	calls: /\/admin\/accounts\/(reports|trial-balance|export)(\/|\?|$)/,
	failed: 'report_problem_failed',
};

/** Settings › Document formats, the format builder and its signatures. */
export const DOCUMENT_FORMATS_PAGES: RefusingPages = {
	prefix: 'docf_problem_',
	named: DOCUMENT_FORMATS_NAMED,
	calls: /\/admin\/document-formats(\/|\?|$)/,
	failed: 'docf_not_saved',
};

/** Settings › Mailboxes and the Inbox: reading, writing and sending mail, a mailbox's Gmail settings and saved replies. */
export const MAILBOXES_PAGES: RefusingPages = {
	prefix: 'mbx_problem_',
	named: MAILBOXES_NAMED,
	calls: /\/admin\/(mailboxes|inbox)(\/|\?|$)/,
	failed: 'inbox_gmail_unavailable',
};

/** Settings › Image profiles. */
export const IMAGE_PROFILE_PAGES: RefusingPages = {
	prefix: 'profile_error_',
	named: {},
	calls: /\/admin\/media\/profiles(\/|\?|$)/,
	failed: 'profile_error_unknown',
};

/** The Media page and every upload, a swatch cut from a photo, the home page's banners and the shop's YouTube videos. */
export const MEDIA_PAGES: RefusingPages = {
	prefix: 'media_refused_',
	named: MEDIA_NAMED,
	calls: /\/admin\/(media|content-blocks|youtube)(\/|\?|$)/,
	failed: 'fm_action_failed',
};

/** Every group, for a call's address (`pageCallWords`); the first that fits is used. */
const PAGES: readonly RefusingPages[] = [
	SETUP_PAGES,
	PAPER_BOOK_PAGES,
	INSIGHTS_PAGES,
	LOCATIONS_PAGES,
	PAGE_BUILDER_PAGES,
	REPORTS_PAGES,
	DOCUMENT_FORMATS_PAGES,
	MAILBOXES_PAGES,
	IMAGE_PROFILE_PAGES,
	MEDIA_PAGES,
];

/**
 * Why a step on one of these pages was refused, in the reader's language, or null when the answer has no words here:
 * the place guard's, the pages' own, then the books' (a locked month, cash that is not there). `pnpm check:refusal-words`
 * keeps the words of every code their services send.
 */
export function pageWords(error: unknown, transloco: Words, pages: RefusingPages): string | null {
	const say = (key: string, params?: Record<string, string>): string => transloco.translate(key, params);
	const place = placeRefusalKey(error);
	if (place) return say(place);
	const { key, params } = refusalWords(error, pages.prefix, say, { named: pages.named, failed: '' });
	if (key) return say(key, params);
	const also = pages.also?.(error, transloco);
	const placed = placedRecordKey(error);
	return also ?? (placed ? say(placed) : null);
}

/**
 * `pageWords`, else the words every page has for the code, else the API's own sentence for a code this admin doesn't know,
 * else that the step `failed`.
 */
export function pageProblem(error: unknown, transloco: Words, pages: RefusingPages, failed = pages.failed): string {
	const said = pageWords(error, transloco, pages) ?? saidRefusal(error, transloco);
	return said ?? apiSentence(error, transloco.translate(failed));
}

/** Why a step or a read was refused, as a word key and its values, for a page that keeps it on screen; else `failed`. */
export function pageRefusal(
	error: unknown,
	transloco: Words,
	pages: RefusingPages,
	failed = pages.failed,
): RefusalWords {
	const say = (key: string, params?: Record<string, string>): string => transloco.translate(key, params);
	return refusalWords(error, pages.prefix, say, { named: pages.named, failed });
}

/** `pageWords` for the admin's one toast (`ErrorService`), by the address that refused; null for any other call. */
export function pageCallWords(error: unknown, transloco: Words): string | null {
	const { url } = (error ?? {}) as { url?: unknown };
	const pages = PAGES.find(({ calls }) => calls.test(String(url)));
	return pages ? pageWords(error, transloco, pages) : null;
}
