import type { BookPart, DateFieldId, DateGrain, DateMeaning, DateWhy } from '@saha-textile/contracts';

/**
 * Where a field's first day comes from, apart from the record itself. `books`: the day the books start. `books_eve`:
 * the day before it, where the opening balances stand (or the oldest record, when that is older). `now`: a plan starts
 * from now. `records`: as far back as books and records are kept (law data).
 */
export type DateFloor = 'books' | 'books_eve' | 'now' | 'records';
/** `now`: nothing after today in India. `horizon`: the company's furthest plan. `ended`: a month or year that is over. */
export type DateCeiling = 'now' | 'horizon' | 'ended';

export interface DateMeaningRule {
	floor: DateFloor | null;
	ceiling: DateCeiling | null;
	/** Whether somebody below the accountant may date it back only so many days (QF). */
	roleLimit: boolean;
	/**
	 * What a shut month does to it. `refuses`: the day can't be chosen (the company's own vouchers, whose date is their
	 * posting day). `posts`: it can, since it is true, and the books take it on the first open day. Null: nothing.
	 */
	shut: 'refuses' | 'posts' | null;
}

/** The nine kinds of date and what each may be. None of them counts a window back from today but the role's limit. */
export const DATE_MEANING_RULES: Readonly<Record<DateMeaning, DateMeaningRule>> = {
	event: { floor: 'books', ceiling: 'now', roleLimit: true, shut: 'posts' },
	ourdoc: { floor: 'books', ceiling: 'now', roleLimit: true, shut: 'refuses' },
	theirdoc: { floor: 'records', ceiling: 'now', roleLimit: false, shut: 'posts' },
	plan: { floor: 'now', ceiling: 'horizon', roleLimit: false, shut: null },
	period: { floor: 'books', ceiling: 'ended', roleLimit: false, shut: null },
	identity: { floor: null, ceiling: null, roleLimit: false, shut: null },
	validity: { floor: null, ceiling: null, roleLimit: false, shut: null },
	view: { floor: 'books_eve', ceiling: 'now', roleLimit: false, shut: null },
	ruledata: { floor: null, ceiling: null, roleLimit: false, shut: null },
};

/** A field: its meaning, how finely it keeps time, and only what differs from its meaning's rule. */
export interface DateField extends Partial<DateMeaningRule> {
	meaning: DateMeaning;
	grain: DateGrain;
	/** A claim: no older than the company's own policy for the person claiming (Q10). */
	claim?: true;
	/** A plan's end: it must still lie ahead at the check, where a start of "now" may be a few minutes old by then. */
	ends?: true;
	/** The part of the books whose month locks count, for a field that always posts to the same one. */
	part?: BookPart;
	/** Refusals that keep the name they had before the date rules, so a screen or a script that knows it still does. */
	codes?: Partial<Record<DateWhy, string>>;
}

/** Orders: the parcel's own days. Dispatch makes no invoice and moves no books, so no month lock touches them. */
const ORDER_FIELDS = {
	'order.shippedOn': {
		meaning: 'event',
		grain: 'day',
		shut: null,
		codes: { before_event: 'shipped_on_before_order', after_today: 'shipped_on_after_today' },
	},
	'order.deliveredOn': {
		meaning: 'event',
		grain: 'day',
		shut: null,
		codes: { before_event: 'delivered_before_shipped' },
	},
} as const satisfies Partial<Record<DateFieldId, DateField>>;

/** Sale events: a start from now (one already past and not changed may stay) and an end within the horizon (Q16). */
const SALE_EVENT_FIELDS = {
	'saleEvent.startsAt': { meaning: 'plan', grain: 'moment' },
	'saleEvent.endsAt': { meaning: 'plan', grain: 'moment', ends: true },
} as const satisfies Partial<Record<DateFieldId, DateField>>;

/** Every date field and its rule. A field id with no rule here does not compile. */
export const DATE_FIELDS = { ...ORDER_FIELDS, ...SALE_EVENT_FIELDS } as const satisfies Record<DateFieldId, DateField>;

type FieldCodes = (typeof DATE_FIELDS)[DateFieldId] extends infer F
	? F extends { codes: infer C }
		? C[keyof C]
		: never
	: never;
/** The name a refusal goes by: the field's older one, or `date_` and the reason. */
export type DateRefusalCode = `date_${DateWhy}` | FieldCodes;

export function dateRefusalCode(id: DateFieldId, why: DateWhy): DateRefusalCode {
	const codes: Partial<Record<DateWhy, string>> = (DATE_FIELDS[id] as DateField).codes ?? {};
	return (codes[why] ?? `date_${why}`) as DateRefusalCode;
}
