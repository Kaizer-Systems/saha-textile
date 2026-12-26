import { type DateProblem, dateRefusalCode, dayOf } from '@saha-textile/core-domain/date-rules';

import { orderRefusal } from '@core/orders/order-refusal';

import { dateText, grainOf, monthText, yearText } from './date-text';
import { noDayText, reasonText, wordsOr, type Say } from './date-words';

import type { DateEvent, DateFieldId, DateWhy } from '@saha-textile/contracts';

/**
 * A date refusal in the brief's words, for every field alike: the calendar's own check and the API's refusal are said by
 * the same function, so a person reads one sentence wherever the day was stopped.
 */

/** Refusals the API names by the field's older code, and the sentence each is said with. */
export const DATE_NAMED: Readonly<Record<string, string>> = {
	shipped_on_before_order: 'date_refused_before_event',
	shipped_on_after_today: 'date_refused_after_today',
	delivered_before_shipped: 'date_refused_delivered',
	revision_not_after_last: 'date_refused_before_event',
	revision_after_leaving: 'date_refused_after_event',
	gift_card_expiry_past: 'date_refused_before_now',
	paid_in_future: 'date_refused_after_today',
	depreciation_before_books: 'date_refused_before_books',
	statutory_paid_before_period: 'date_refused_before_event',
	gift_card_send_time_past: 'date_refused_before_now',
	expense_bill_paid_before_bill: 'date_refused_before_event',
	expense_bill_note_before_bill: 'date_refused_before_event',
	'voucher_problem:reverse_on_before_date': 'date_refused_before_event',
	paid_before_received: 'date_refused_before_supply',
	received_in_future: 'date_refused_after_today',
	expected_in_past: 'date_refused_before_now',
	settled_before_sent: 'date_refused_before_event',
	settled_in_future: 'date_refused_after_today',
	note_date_in_future: 'date_refused_after_today',
	gc_period_running: 'date_refused_gc_period_running',
	gc_order_in_future: 'date_refused_after_today',
	gc_appeal_before_order: 'date_refused_before_event',
	gc_appeal_in_future: 'date_refused_after_today',
	gc_paid_in_future: 'date_refused_after_today',
	gc_decided_before_appeal: 'date_refused_before_event',
	gc_decided_in_future: 'date_refused_after_today',
	fixed_asset_disposed_before_use: 'date_refused_before_event',
	asset_correction_before_use: 'date_refused_before_event',
	asset_note_before_sale: 'date_refused_before_event',
	asset_disposal_in_future: 'date_refused_after_today',
	asset_disposal_before_books: 'date_refused_before_books',
	asset_first_month_past: 'date_refused_before_now',
	opening_due_before_bill: 'date_refused_before_event',
	gst_filed_before_period_end: 'date_refused_before_event',
	gst_filed_in_future: 'date_refused_after_today',
	finalised_day_inside_year: 'date_refused_before_event',
	finalised_day_in_future: 'date_refused_after_today',
	advance_before_bill: 'date_refused_before_event',
	setoff_on_after_today: 'date_refused_after_today',
	bounce_before_receipt: 'date_refused_before_event',
	bounce_in_future: 'date_refused_after_today',
	report_day_in_future: 'date_refused_after_today',
	payroll_rules_before_approved: 'date_refused_before_event',
};
const DELIVERED = DATE_NAMED['delivered_before_shipped'];

/** What a refusal carries, as the API sends it and as the browser's own check fills it. */
export interface DateRefused {
	code: string;
	why: string;
	field: string;
	sent: string;
	boundary?: string;
	event?: string;
	leaves?: boolean;
	/** Who may enter an older day, when the person's own limit refused it. */
	ask?: string;
	first?: string;
	last?: string;
	today?: string;
	none?: string;
	noneOn?: string;
	noneEvent?: string;
}

/** The days that would work, or why none does. */
function instead(refused: DateRefused, say: Say): string {
	const { first, last, today, none, noneOn } = refused;
	if (none && noneOn)
		return noDayText({ why: none as DateWhy, on: noneOn, event: refused.noneEvent as DateEvent }, say);
	if (first && first === last) return say('date_instead_only', { first: dateText(first) });
	const known = first ?? last;
	if (!known) return '';
	return say(`date_instead_${first && last ? 'between' : first ? 'from' : 'up_to'}`, {
		what: say(`date_what_${grainOf(known)}`),
		first: first ? dateText(first) : '',
		last: !last ? '' : dayOf(last) === today ? say('date_today_on', { day: dateText(last) }) : dateText(last),
	});
}

/**
 * The sentence a reason is said with. A moment later than now may still be today. A start that is something that happened
 * is named: a day may be that same day, a moment has to come after it.
 */
function saidAs(why: string, moment: boolean, event?: string): string {
	if (why === 'after_today' && moment) return 'after_now';
	if (why === 'before_start' && event) return moment ? 'not_after_event' : 'before_event';
	return why;
}

/** The whole sentence of a refused day. */
export function refusedText(refused: DateRefused, say: Say): string {
	const { why, sent, boundary, event } = refused;
	const on = boundary ?? sent;
	if (refused.leaves)
		return say('date_refused_leaves', {
			sent: dateText(sent),
			reason: reasonText({ why: why as DateWhy, on, about: sent }, say),
		});
	const params = {
		field: say(`date_field_${refused.field.replace('.', '_')}`),
		sent: dateText(sent),
		day: dateText(on),
		month: monthText(sent),
		year: yearText(sent, on),
		happened: event ? say(`date_happened_${event}`) : '',
		who: refused.ask || say('date_administrator'),
	};
	// The drawn sentence for "Delivered on" is about the parcel's own shipped day.
	const named = DATE_NAMED[refused.code];
	const key = named === DELIVERED && event !== 'shipped' ? 'date_refused_before_event' : named;
	const words = key ?? `date_refused_${saidAs(why, grainOf(sent) === 'moment', event)}`;
	const said = wordsOr(say, words, params, () => say('date_refused_other', params));
	// These two say what works in the same breath.
	return words === DELIVERED || why === 'past_role_limit' ? said : `${said} ${instead(refused, say)}`.trim();
}

/** A date refusal of the API in words; null when the error is anything else, for the screen's own words. */
export function dateRefusal(error: unknown, say: Say): string | null {
	const { code, params } = orderRefusal(error);
	const text = (key: string) => (params[key] === undefined ? undefined : String(params[key]));
	const [field, sent, why] = [text('field'), text('sent'), text('why') ?? /^date_(.+)$/.exec(code)?.[1]];
	if (!field || !sent || !why) return null;
	return refusedText(
		{
			code,
			field,
			sent,
			why,
			boundary: text('boundary'),
			event: text('event'),
			leaves: !!params['leaves'],
			ask: text('ask'),
			first: text('first'),
			last: text('last'),
			today: text('today'),
			none: text('none'),
			noneOn: text('noneOn'),
			noneEvent: text('noneEvent'),
		},
		say,
	);
}

/** The same sentence as a word key and its value, for a page that keeps what it says as those. */
export function dateSaid(error: unknown, say: Say): { key: string; params: Record<string, string> } | null {
	const why = dateRefusal(error, say);
	return why === null ? null : { key: 'date_refused_said', params: { why } };
}

/** A problem the browser found by itself, in the same words. */
export const problemText = (field: DateFieldId, problem: DateProblem, today: string, say: Say): string =>
	refusedText(
		{
			code: dateRefusalCode(field, problem.why),
			field,
			sent: problem.sent,
			why: problem.why,
			boundary: problem.boundary ?? undefined,
			event: problem.event,
			leaves: problem.leaves,
			first: problem.works?.first ?? undefined,
			last: problem.works?.last ?? undefined,
			today,
			none: problem.none?.why,
			noneOn: problem.none?.on,
			noneEvent: problem.none?.event,
		},
		say,
	);
