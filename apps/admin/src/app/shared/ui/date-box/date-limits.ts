import { computed, DestroyRef, effect, inject, signal, untracked } from '@angular/core';

import {
	asDays,
	DATE_STEP_MINUTES,
	dateFieldOf,
	type DateNeighbours,
	type DateProblem,
	dateProblem,
	type DateThing,
	noDayWhy,
	NOW_STAYS_GOOD_MINUTES,
	withForm,
} from '@saha-textile/core-domain/date-rules';
import { addMonths, firstMomentAfter, istDay } from '@saha-textile/core-domain/days';

import { problemText } from '@core/date-rules/date-refusal';
import { DateRulesGateway } from '@core/date-rules/date-rules.gateway';
import { timeText } from '@core/date-rules/date-text';
import {
	type LimitsLine,
	limitReason,
	limitsLine,
	noDayText,
	postingText,
	reasonText,
	type Say,
} from '@core/date-rules/date-words';
import { istInputToUtc } from '@core/i18n/ist-time';

import type { NgbDateStruct } from '@ng-bootstrap/ng-bootstrap';
import type { DateBounds, DateBoundsQuery, DateBoundsView, DateFieldId, DateGrain } from '@saha-textile/contracts';
import type { Select2Option } from 'ng-select2-component';

/** One date of a form as its box holds it: which one it is, of which record, and what stands beside it. */
export interface HeldDate {
	readonly field: () => DateFieldId;
	readonly record?: () => string | null | undefined;
	readonly row?: () => string | null | undefined;
	readonly location?: () => string | null | undefined;
	readonly about?: () => string | null | undefined;
	readonly value: () => string;
	readonly saved: () => string | null | undefined;
	readonly follows?: () => readonly DateThing[];
	readonly precedes?: () => readonly DateThing[];
	readonly limits: () => Pick<DateNeighbours, 'first' | 'last'>;
	/** The other end of its own range. */
	readonly start?: () => string | null | undefined;
	readonly end?: () => string | null | undefined;
	/** A new entry's box takes the day its calendar opens on. */
	readonly filled: () => boolean;
	/** The box is locked: nothing is asked for it. */
	readonly off: () => boolean;
	/** Its times stand in a narrow list beside the box, so the day's last minute is a time like the others there. */
	readonly plainTimes?: true;
}

/** The last minute of a day, which as an end means the whole of it. */
const LAST_MINUTE = '23:59';
/** How far the lists reach where nothing limits the field: a deed of long ago, a plan with no horizon. */
const OPEN_BACK_MONTHS = 1200;
const OPEN_AHEAD_MONTHS = 240;

export const dayStruct = (day: string): NgbDateStruct => ({
	year: Number(day.slice(0, 4)),
	month: Number(day.slice(5, 7)),
	day: Number(day.slice(8, 10)),
});
export const two = (value: number): string => String(value).padStart(2, '0');
/** Every quarter hour of a day: "00:00" to "23:45". */
const QUARTERS = Array.from(
	{ length: (24 * 60) / DATE_STEP_MINUTES },
	(_, step) => `${two(Math.floor((step * DATE_STEP_MINUTES) / 60))}:${two((step * DATE_STEP_MINUTES) % 60)}`,
);
const EVERY_MINUTE = Array.from({ length: 24 * 60 }, (_, at) => `${two(Math.floor(at / 60))}:${two(at % 60)}`);

/**
 * What the date rules say about one date of a form: the limits its box reads from the API, the judging by them, and the
 * words for both. `DateBox` holds one; `RangeBox` holds two, one for each end. Built where Angular can inject.
 *
 * Read when the calendar opens, and at once for a day the form put there itself. Asked again when the answer can have
 * changed (India's midnight; a start of "now" after its hour). A read that fails takes nothing away: the API judges
 * every day again when it is saved.
 */
export class DateLimits {
	private readonly gateway = inject(DateRulesGateway);

	/** A day, a day and time, a month or a year; and whether it ends something, which is a day's last minute then. */
	readonly rule = computed(() => dateFieldOf(this.held.field()));
	readonly kind = computed((): DateGrain => this.rule().grain);

	private readonly answer = signal<{ about: string; view: DateBoundsView; at: number } | null>(null);
	/** The question that waits for its answer, and the one that got none. */
	private readonly asking = signal<string | null>(null);
	private readonly unanswered = signal<string | null>(null);
	private turn = 0;
	private timer: ReturnType<typeof setTimeout> | undefined;
	private wasFilled = false;
	private isOpen = false;

	private readonly query = computed((): DateBoundsQuery => ({
		field: this.held.field(),
		record: this.held.record?.() ?? undefined,
		row: this.held.row?.() ?? undefined,
		location: this.held.location?.() ?? undefined,
		about: this.held.about?.() ?? undefined,
	}));
	private readonly question = computed(() => JSON.stringify(this.query()));
	/** The limits read for this very record; those of another one are nothing to go by. */
	readonly view = computed(() => {
		const answer = this.answer();
		return answer?.about === this.question() ? answer.view : null;
	});
	/** No limits yet, and they are on their way: until then nothing can be taken. */
	readonly reading = computed(() => !this.view() && this.asking() === this.question());
	private readonly failed = computed(() => !this.view() && this.unanswered() === this.question());
	readonly today = computed(() => this.view()?.today ?? istDay(new Date()));

	/** What may be chosen right now, beside what the form holds. */
	readonly bounds = computed(() =>
		this.beside({ start: this.held.start?.(), end: this.held.end?.(), ...this.held.limits() }),
	);
	/** The same limits as days, for the calendar of a day and time. */
	readonly days = computed(() => asDays(this.bounds()));
	readonly savedDay = computed(() =>
		this.kind() === 'moment' ? this.held.saved()?.slice(0, 10) : this.held.saved(),
	);

	/** Under the box: a refusal. */
	readonly refusal = computed(() => {
		const problem = this.problemOf(this.held.value());
		return problem ? problemText(this.held.field(), problem, this.today(), this.say) : '';
	});
	/** Under the box: what follows from the day, when it isn't refused. */
	readonly consequence = computed(() => {
		const sent = this.sent(this.held.value());
		if (!sent || this.refusal()) return '';
		if (dateProblem(sent, this.bounds())) return this.say('date_saved_kept');
		const row = this.bounds().posts.find(({ from, to }) => from <= sent && sent <= to);
		return row ? postingText(row, sent, this.say) : '';
	});

	/** The chosen day's times: every quarter hour, its last minute, and the times it holds that fall on neither. */
	readonly times = computed((): Select2Option[] => {
		const day = this.held.value().slice(0, 10);
		if (this.kind() !== 'moment' || !day) return [];
		const held = this.held.value().slice(11);
		const saved = this.savedDay() === day ? [(this.held.saved() as string).slice(11)] : [];
		const offered = this.offered(this.bounds());
		return [...new Set([...QUARTERS, LAST_MINUTE, held, ...saved])].sort().map((time) => {
			const text = timeText(this.sent(`${day}T${time}`) as string);
			// The time it holds is judged as the form judges it: a start of now is good for its hour.
			const problem = this.problemOf(`${day}T${time}`, time === held ? this.bounds() : offered);
			const label =
				time === LAST_MINUTE && !this.held.plainTimes ? this.say('date_end_of_day', { time: text }) : text;
			return { value: time, label: problem ? this.shutTime(label, problem) : label, disabled: !!problem };
		});
	});

	/**
	 * `answered` hears of every answer that counts: the limits, or null for a read that failed. `put` takes a new entry's
	 * own first day.
	 */
	constructor(
		private readonly held: HeldDate,
		private readonly say: Say,
		private readonly put: (value: string) => void,
		private readonly answered: () => void = () => undefined,
	) {
		// A day the form put here itself is checked at once, and so is a new entry's day; a saved one waits for the calendar.
		effect(() => {
			const known = held.value() ? held.value() === held.saved() : !held.filled() || this.wasFilled;
			this.question();
			if (!known && !held.off()) untracked(() => this.view() || this.reading() || this.read());
		});
		inject(DestroyRef).onDestroy(() => clearTimeout(this.timer));
	}

	/* ------------------------------------------------------------ judging */

	/** The limits with these days beside it, which the server hasn't seen yet, in place of those the form holds. */
	beside(near: Pick<DateNeighbours, 'start' | 'end' | 'first' | 'last'>): DateBounds {
		const read = this.view() ?? {
			meaning: 'validity',
			grain: this.kind(),
			first: null,
			last: null,
			shut: [],
			posts: [],
		};
		const things = (list: readonly DateThing[] = []) =>
			list.map(({ event, on }) => ({ event, on: on && this.sent(on) }));
		return withForm(read, {
			follows: things(this.held.follows?.()),
			precedes: things(this.held.precedes?.()),
			startIs: this.rule().startIs,
			...near,
			start: this.sent(near.start ?? ''),
			end: this.sent(near.end ?? ''),
		});
	}
	/** What is offered: the hour in which a start of "now" stays good is no time to choose. */
	private offered(bounds: DateBounds): DateBounds {
		return bounds.first ? { ...bounds, first: { ...bounds.first, stillFrom: undefined } } : bounds;
	}

	/** A box's own text as the rules compare it: a time in India becomes its moment. */
	sent(value: string): string | null {
		return this.kind() === 'moment' && value ? istInputToUtc(value) : value || null;
	}
	problemOf(value: string, bounds = this.bounds()): DateProblem | null {
		const sent = this.sent(value);
		return sent ? dateProblem(sent, bounds, this.sent(this.held.saved() ?? '')) : null;
	}
	/** Whether a time of this day can be chosen. */
	works(day: string, time: string, bounds = this.bounds()): boolean {
		return !this.problemOf(`${day}T${time}`, this.offered(bounds));
	}

	/** Why a day can't be chosen, in words; null for one that can. */
	reasonOf(day: string, bounds = this.days()): string | null {
		const problem = dateProblem(day, bounds, this.savedDay());
		if (!problem) return null;
		const { why, boundary, event, leaves, sent } = problem;
		// Only text that is no day has no boundary, and a calendar holds none.
		const limit = { why, on: boundary as string, ...(event ? { event } : {}) };
		return reasonText(limitReason(limit, bounds, leaves ? sent : day), this.say);
	}

	/** A day with its time: the one the box had, else an end's last minute, else the first that is still to come. */
	withTime(day: string, bounds = this.bounds()): string {
		if (this.kind() !== 'moment') return day;
		const works = (time: string) => this.works(day, time, bounds);
		const wanted = [this.held.value().slice(11), this.rule().ends ? LAST_MINUTE : ''].filter(
			(time) => time && works(time),
		);
		return `${day}T${wanted[0] ?? (this.rule().exact ? EVERY_MINUTE : QUARTERS).find(works) ?? LAST_MINUTE}`;
	}

	/** "10:15 am · before now". */
	private shutTime(time: string, { why }: DateProblem): string {
		const said = ['before_now', 'before_start', 'after_end'].includes(why);
		return said ? `${time} · ${this.say(`date_time_${why}`)}` : time;
	}

	/* ------------------------------------------------------------ what the calendar says and shows */

	/** Why no day works at all, or nothing. */
	noneOf(bounds: DateBounds): string {
		const why = noDayWhy(bounds);
		return why ? noDayText(limitReason(why, bounds, why.on), this.say) : '';
	}
	/** The one line of limits over the calendar. */
	lineOf(bounds: DateBounds): LimitsLine | null {
		const view = this.view();
		return view ? limitsLine(bounds, view, this.say) : null;
	}
	/** What stands in that line's place: that the limits are on their way, or could not be read. */
	readonly unread = computed(() =>
		this.reading() ? this.say('date_line_reading') : this.failed() ? this.say('date_line_unread') : '',
	);

	/** The calendar turns from the first day that works to the last, so its year list holds just those years. */
	reachOf({ first, last }: DateBounds): { from: NgbDateStruct; to: NgbDateStruct } {
		const held = [this.savedDay(), this.held.value().slice(0, 10)].filter((day) => !!day) as string[];
		const from = first?.on ?? addMonths(this.today(), -OPEN_BACK_MONTHS);
		const to = last?.on ?? addMonths(this.today(), OPEN_AHEAD_MONTHS);
		return {
			from: dayStruct([from, ...held].reduce((a, b) => (a < b ? a : b))),
			to: dayStruct([to, ...held].reduce((a, b) => (a > b ? a : b))),
		};
	}
	/** The day the calendar opens on: the one held, else the one the rules open on, else today. */
	readonly opensOn = computed(() => {
		const opensOn = this.view()?.opensOn;
		const day = opensOn && (this.kind() === 'moment' ? istDay(opensOn) : opensOn);
		return this.held.value().slice(0, 10) || day || this.today();
	});

	/* ------------------------------------------------------------ reading the limits */

	/** The calendar opens or shuts: an open one reads its limits, and hears when they change. */
	opened(open: boolean): void {
		this.isOpen = open;
		if (open) this.read();
		else this.waitForTurn();
	}

	/** Asks for the limits as they are now. What was read last stays on screen until the answer, so nothing jumps. */
	private read(): void {
		const turn = ++this.turn;
		const about = this.question();
		this.asking.set(about);
		this.gateway.bounds(this.query()).subscribe({
			next: (view) => {
				if (turn !== this.turn) return;
				this.answer.set({ about, view, at: Date.now() });
				this.unanswered.set(null);
				this.asking.set(null);
				this.fill(view);
				this.waitForTurn();
				this.answered();
			},
			error: () => {
				if (turn !== this.turn) return;
				this.answer.set(null);
				this.unanswered.set(about);
				this.asking.set(null);
				this.answered();
			},
		});
	}

	/** A new entry's own first day; once, so a day cleared by hand stays cleared. */
	private fill({ opensOn }: DateBoundsView): void {
		if (!this.held.filled() || this.wasFilled || this.held.value()) return;
		this.wasFilled = true;
		const value = this.withTime(this.kind() === 'moment' ? istDay(opensOn) : opensOn);
		if (!this.problemOf(value)) this.put(value);
	}

	/**
	 * Asks again when the answer can have changed: as India's day turns, and when a start of "now" has had its hour; for an
	 * open calendar and for a day the form still holds. Counted from the API's clock, whatever this computer's says.
	 */
	waitForTurn(): void {
		clearTimeout(this.timer);
		const answer = this.answer();
		const value = this.held.value();
		if (!answer || !(this.isOpen || (value && value !== this.held.saved()))) return;
		const now = Date.parse(answer.view.asOf) + Date.now() - answer.at;
		const held = this.kind() === 'moment' && value ? Date.parse(this.sent(value) as string) : 0;
		const turns = [Date.parse(firstMomentAfter(answer.view.today)), held + NOW_STAYS_GOOD_MINUTES * 60_000];
		const next = Math.min(...turns.filter((turn) => turn > now));
		this.timer = setTimeout(() => this.read(), Math.max(next - now, 0) + 1000);
	}
}
