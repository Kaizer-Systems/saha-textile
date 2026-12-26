import {
	afterNextRender,
	afterRenderEffect,
	ChangeDetectorRef,
	Component,
	computed,
	DestroyRef,
	effect,
	ElementRef,
	forwardRef,
	inject,
	Injector,
	input,
	model,
	type OnInit,
	signal,
	untracked,
	viewChild,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import {
	type ControlValueAccessor,
	NG_VALIDATORS,
	NG_VALUE_ACCESSOR,
	type ValidationErrors,
	type Validator,
} from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import {
	NgbDatepicker,
	NgbDatepickerI18n,
	type NgbDateStruct,
	NgbDropdown,
	NgbDropdownAnchor,
	NgbDropdownItem,
	NgbDropdownMenu,
	type PlacementArray,
} from '@ng-bootstrap/ng-bootstrap';
import {
	asDays,
	beside,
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
import { Select2, type Select2Option, type Select2UpdateValue } from 'ng-select2-component';

import { problemText } from '@core/date-rules/date-refusal';
import { DateRulesGateway } from '@core/date-rules/date-rules.gateway';
import { dateText, monthText, timeText, weekdayText } from '@core/date-rules/date-text';
import {
	limitReason,
	limitsLine,
	noDayText,
	postingText,
	reasonText,
	rowNote,
	type Say,
	wordsOr,
} from '@core/date-rules/date-words';
import { istInputToUtc, utcToIstInput } from '@core/i18n/ist-time';

import { DateBoxI18n, dayValue } from './date-box-i18n';

import type { DateBounds, DateBoundsQuery, DateBoundsView, DateFieldId, DateGrain } from '@saha-textile/contracts';

/** A month's or a year's own note in its list ("ready to post"), given by the screen. */
export interface DateRowNote {
	text: string;
	/** Drawn in the theme's green: this one is waiting to be chosen. */
	good?: boolean;
}

/** One line of a list: a day of its own, a month or a year. */
interface Row {
	value: string;
	text: string;
	note: string;
	good?: boolean;
	shut?: boolean;
}

/** Below the box where there is room, else above it: never under the page's footer on a tablet or a phone. */
const PLACEMENTS: PlacementArray = ['bottom-start', 'bottom-end', 'top-start', 'top-end'];
/** The last minute of a day, which as an end means the whole of it. */
const LAST_MINUTE = '23:59';
/** How far the lists reach where nothing limits the field: a deed of long ago, a plan with no horizon. */
const OPEN_BACK_MONTHS = 1200;
const OPEN_AHEAD_MONTHS = 240;
/** Rows of a month or year list: at most, and where nothing limits how far back it goes. */
const MAX_ROWS = 120;
const OPEN_ROWS = 24;
/** Keys that open the calendar from the box, as they open a list. */
const OPENING_KEYS = new Set(['ArrowDown', 'Enter', ' ']);

const struct = (day: string): NgbDateStruct => ({
	year: Number(day.slice(0, 4)),
	month: Number(day.slice(5, 7)),
	day: Number(day.slice(8, 10)),
});
const two = (value: number): string => String(value).padStart(2, '0');
/** Every quarter hour of a day: "00:00" to "23:45". */
const QUARTERS = Array.from(
	{ length: (24 * 60) / DATE_STEP_MINUTES },
	(_, step) => `${two(Math.floor((step * DATE_STEP_MINUTES) / 60))}:${two((step * DATE_STEP_MINUTES) % 60)}`,
);
const HOURS = Array.from({ length: 24 }, (_, hour) => two(hour));
const MINUTES = Array.from({ length: 60 }, (_, minute) => two(minute));
const minutesOf = (hour: string): string[] => MINUTES.map((minute) => `${hour}:${minute}`);
const EVERY_MINUTE = HOURS.flatMap(minutesOf);

/**
 * One date in a form, on the theme's calendar (date rules, Part 9; Q1 c, Q2 a, Q4 a, Q5 a and ruling 30): a day, a day
 * and time (India's), a month or a financial year. The form gets what the browser's own box gave it (`2026-05-08`,
 * `2026-05-08T11:00`, `2026-05`, empty text for none), so the form around it does not change, with `[(value)]`,
 * `ngModel` and reactive forms. A plan's time is one list of quarter hours; a field kept to the real minute (`exact`: an
 * e-way bill's end) has an hour and a minute, a list each.
 *
 * **Nothing is typed.** The field and the line above the calendar only show the day; a pick alone sets it. The value
 * lives here and in the form's control and is never read back from the page, so changing the page's HTML (`value`,
 * `readonly`, a list row's `disabled`) changes nothing that is sent. A far-off day is reached by the calendar's month and
 * year lists; a keyboard opens the calendar with Down, Enter or Space and moves in it with the arrows.
 *
 * Which days work comes from the API, by India's day and never this computer's clock: when the calendar opens, and at
 * once for a day the form put here itself. The box is its own validator with those limits and asks again when they can
 * have passed (India's midnight; a start of "now" after its hour), so a day that went stale keeps the form from being
 * sent. A read that fails takes nothing away: the API judges every day again when it is saved. A box nobody opened is a
 * text and a button and nothing more, so a table of two hundred saved lines asks nothing.
 *
 * Its text is always whole: in a box too narrow for all of it the weekday goes and stands in the hover text, never the
 * day, the year or the time.
 *
 * No CSS class of its own: the period picker's calendar, the dropdown's rows and the form's own texts.
 */
@Component({
	selector: 'app-date-box',
	templateUrl: './date-box.html',
	imports: [
		TranslocoModule,
		Select2,
		NgbDropdown,
		NgbDropdownAnchor,
		NgbDropdownItem,
		NgbDropdownMenu,
		NgbDatepicker,
	],
	providers: [
		DateBoxI18n,
		{ provide: NgbDatepickerI18n, useExisting: DateBoxI18n },
		{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => DateBox), multi: true },
		{ provide: NG_VALIDATORS, useExisting: forwardRef(() => DateBox), multi: true },
	],
})
export class DateBox implements ControlValueAccessor, OnInit, Validator {
	private readonly gateway = inject(DateRulesGateway);
	private readonly transloco = inject(TranslocoService);
	private readonly injector = inject(Injector);
	private readonly drawing = inject(ChangeDetectorRef);

	/** Which date it is, and of which record: what the limits are asked for. */
	readonly field = input.required<DateFieldId>();
	readonly record = input<string | null>();
	readonly row = input<string | null>();
	readonly location = input<string | null>();
	readonly about = input<string | null>();

	readonly value = model('');
	/** The value as saved: it may stay, whatever the limits say now. */
	readonly saved = input<string | null>();
	/** Days in the other boxes of the same form, as those boxes hold them; the server hasn't seen them yet. */
	readonly follows = input<readonly DateThing[]>([]);
	readonly precedes = input<readonly DateThing[]>([]);
	/** The form's own limits, each with its reason, where they hang on another box (the youngest age on a joining day). */
	readonly limits = input<Pick<DateNeighbours, 'first' | 'last'>>({});
	/** The other end of its own range. */
	readonly start = input<string | null>();
	readonly end = input<string | null>();

	readonly boxId = input('');
	/** Read out for a box with no label of its own (a table's row). */
	readonly label = input('');
	readonly required = input(false);
	readonly disabled = input(false);
	/** The API refused this very day and the form says why beside it: the box is marked, as the form's other boxes are. */
	readonly refused = input(false);
	/** A new entry's box starts on the day its calendar opens on: India's today by the API's clock, or the day that fits. */
	readonly filled = input(false);
	readonly notes = input<(value: string) => DateRowNote | null>(() => null);

	protected readonly placements = PLACEMENTS;
	protected readonly dayOf = dayValue;
	private readonly calendar = viewChild(NgbDatepicker);
	private readonly shown = viewChild.required<ElementRef<HTMLInputElement>>('shown');
	private readonly opener = viewChild.required<ElementRef<HTMLButtonElement>>('opener');
	private readonly menuBody = viewChild<ElementRef<HTMLElement>>('menuBody');

	private readonly formOff = signal(false);
	protected readonly off = computed(() => this.disabled() || this.formOff());
	/** A shut day that was tapped: its reason, where a phone has no hover. */
	protected readonly told = signal<string | null>(null);

	/** A day, a day and time, a month or a year; and whether it ends something, which is a day's last minute then. */
	private readonly rule = computed(() => dateFieldOf(this.field()));
	protected readonly kind = computed((): DateGrain => this.rule().grain);

	private readonly answer = signal<{ about: string; view: DateBoundsView; at: number } | null>(null);
	/** The question that waits for its answer, and the one that got none. */
	private readonly asking = signal<string | null>(null);
	private readonly unanswered = signal<string | null>(null);
	private turn = 0;
	private isOpen = false;
	/** Opened from the keyboard: it goes into the calendar, and again to the day the answer opens on. */
	private entering = false;
	private wasFilled = false;
	/** Its inputs are set. */
	private readonly placed = signal(false);
	private timer: ReturnType<typeof setTimeout> | undefined;
	private resized: ResizeObserver | undefined;

	private readonly words = toSignal(this.transloco.selectTranslation());
	protected readonly say: Say = (key, params) => {
		this.words();
		return this.transloco.translate(key, params ?? {});
	};

	private readonly query = computed((): DateBoundsQuery => ({
		field: this.field(),
		record: this.record() ?? undefined,
		row: this.row() ?? undefined,
		location: this.location() ?? undefined,
		about: this.about() ?? undefined,
	}));
	private readonly question = computed(() => JSON.stringify(this.query()));
	/** The limits read for this very record; those of another one are nothing to go by. */
	private readonly view = computed(() => {
		const answer = this.answer();
		return answer?.about === this.question() ? answer.view : null;
	});
	/** No limits yet, and they are on their way: until then nothing can be taken. */
	protected readonly reading = computed(() => !this.view() && this.asking() === this.question());
	private readonly failed = computed(() => !this.view() && this.unanswered() === this.question());
	private readonly today = computed(() => this.view()?.today ?? istDay(new Date()));

	/** What may be chosen right now, for a form that says more about it (the claim limit, a day that asks a reason). */
	readonly bounds = computed((): DateBounds => {
		const read = this.view() ?? {
			meaning: 'validity',
			grain: this.kind(),
			first: null,
			last: null,
			shut: [],
			posts: [],
		};
		const things = (list: readonly DateThing[]) =>
			list.map(({ event, on }) => ({ event, on: on && this.sent(on) }));
		return withForm(read, {
			follows: things(this.follows()),
			precedes: things(this.precedes()),
			start: this.sent(this.start() ?? ''),
			startIs: this.rule().startIs,
			end: this.sent(this.end() ?? ''),
			...this.limits(),
		});
	});
	/** The same limits as days, for the calendar of a day and time. */
	private readonly days = computed(() => asDays(this.bounds()));
	/** What is offered: the hour in which a start of "now" stays good is no time to choose. */
	private readonly offered = computed((): DateBounds => {
		const bounds = this.bounds();
		return bounds.first ? { ...bounds, first: { ...bounds.first, stillFrom: undefined } } : bounds;
	});
	private readonly savedDay = computed(() => (this.kind() === 'moment' ? this.saved()?.slice(0, 10) : this.saved()));

	/** A box's own text as the rules compare it: a time in India becomes its moment. */
	private sent(value: string): string | null {
		return this.kind() === 'moment' && value ? istInputToUtc(value) : value || null;
	}
	private problemOf(value: string, bounds = this.bounds()): DateProblem | null {
		const sent = this.sent(value);
		return sent ? dateProblem(sent, bounds, this.sent(this.saved() ?? '')) : null;
	}

	/* ------------------------------------------------------------ what the box shows */

	/** The box is narrower than its text with the weekday. */
	private readonly narrow = signal(false);
	/** And than its day alone, beside the cross: the calendar's button is left out, a click on the box opens it too. */
	protected readonly crowded = signal(false);
	protected readonly clearable = computed(() => !this.required() && !this.off() && !!this.value());
	/** The day in words, its month never a number: "Fri, 8 May 2026 · 11:00 am". */
	protected readonly whole = computed(() => this.inWords(weekdayText));
	protected readonly text = computed(() => (this.narrow() ? this.inWords(dateText) : this.whole()));
	private inWords(dayWords: (day: string) => string): string {
		this.words();
		const value = this.value();
		if (!value) return '';
		const kind = this.kind();
		if (kind === 'moment') return `${dayWords(value.slice(0, 10))} · ${timeText(this.sent(value) as string)}`;
		return kind === 'day' ? dayWords(value) : monthText(value);
	}
	/** Measures the texts in the box itself, before the browser paints: nobody sees one cut, or jump. */
	private fit(): void {
		const [box, opener] = [this.shown().nativeElement, this.opener().nativeElement];
		const isCut = (words: string) => {
			box.value = words;
			return box.scrollWidth > box.clientWidth;
		};
		const wasHeld = document.activeElement === opener;
		// Always from the same start, so that what is left out never makes the room that brings it back.
		opener.hidden = false;
		this.narrow.set(isCut(this.whole()));
		this.crowded.set(this.clearable() && isCut(this.text()));
		box.value = this.text();
		opener.hidden = this.crowded();
		if (wasHeld && this.crowded()) box.focus();
	}
	/** The same day above the calendar, without its weekday or time. */
	protected readonly dayChosen = computed(() => {
		this.words();
		return this.value() && dateText(this.value().slice(0, 10));
	});
	protected readonly hint = computed(() => this.say(`date_pick_${this.kind()}`));

	/** Under the box: a refusal. */
	protected readonly refusal = computed(() => {
		const problem = this.problemOf(this.value());
		return problem ? problemText(this.field(), problem, this.today(), this.say) : '';
	});
	/**
	 * For a form without Angular's own controls: the day can't be used, so the form must not be sent. A button drawn above
	 * the box asks before the box has been told which date it is; nothing is judged until then.
	 */
	readonly invalid = computed(() => this.placed() && !!this.refusal());
	/** Under the box: what follows from the day, when it isn't refused. */
	protected readonly consequence = computed(() => {
		const sent = this.sent(this.value());
		if (!sent || this.refusal()) return '';
		if (dateProblem(sent, this.bounds())) return this.say('date_saved_kept');
		const row = this.bounds().posts.find(({ from, to }) => from <= sent && sent <= to);
		return row ? postingText(row, sent, this.say) : '';
	});

	/* ------------------------------------------------------------ what the menu shows */

	protected readonly none = computed(() => {
		const why = noDayWhy(this.bounds());
		return why ? noDayText(limitReason(why, this.bounds(), why.on), this.say) : '';
	});
	protected readonly line = computed(() => {
		const view = this.view();
		return view ? limitsLine(this.bounds(), view, this.say) : null;
	});

	/** What stands in the line's place: a tapped day's reason, or that the limits are on their way or could not be read. */
	protected readonly said = computed(() => {
		const told = this.told();
		if (told) return told;
		return this.reading() ? this.say('date_line_reading') : this.failed() ? this.say('date_line_unread') : '';
	});

	/** Today (or Now), and the day of the thing it follows (Q4: nothing else). A list of months or years needs none. */
	protected readonly quick = computed((): Row[] => {
		const view = this.view();
		const kind = this.kind();
		if (!view || (kind !== 'day' && kind !== 'moment')) return [];
		const rows: Row[] = [];
		const now = utcToIstInput(view.asOf);
		if (kind === 'day' && !this.reason()(view.today))
			rows.push({ value: view.today, text: this.say('date_today'), note: weekdayText(view.today, false) });
		if (kind === 'moment' && !this.rule().ends && !this.problemOf(now))
			rows.push({
				value: now,
				text: this.say('date_now'),
				note: `${weekdayText(view.today, false)}, ${timeText(view.asOf)}`,
			});
		const { first } = this.days();
		// A thing nobody would pick the day of (a birth, for a joining) has no words for a row.
		const followed = kind === 'day' && first?.event && wordsOr(this.say, `date_quick_${first.event}`, {}, () => '');
		if (first && followed && !this.reason()(first.on))
			rows.push({ value: first.on, text: followed, note: weekdayText(first.on, false) });
		return rows;
	});

	/** Why a day can't be chosen, in words; null for one that can. */
	protected readonly reason = computed(() => {
		const days = this.days();
		const saved = this.savedDay();
		return (day: string): string | null => {
			const problem = dateProblem(day, days, saved);
			if (!problem) return null;
			const { why, boundary, event, leaves, sent } = problem;
			// Only text that is no day has no boundary, and a calendar holds none.
			const limit = { why, on: boundary as string, ...(event ? { event } : {}) };
			return reasonText(limitReason(limit, days, leaves ? sent : day), this.say);
		};
	});
	/** Every day waits while the limits are first read. */
	protected readonly isShut = computed(() => {
		const [reason, reading] = [this.reason(), this.reading()];
		return (date: NgbDateStruct): boolean => reading || reason(dayValue(date)) !== null;
	});
	/** The calendar turns from the first day that works to the last, so its year list holds just those years. */
	protected readonly reach = computed(() => {
		const { first, last } = this.days();
		const held = [this.savedDay(), this.value().slice(0, 10)].filter((day) => !!day) as string[];
		const from = first?.on ?? addMonths(this.today(), -OPEN_BACK_MONTHS);
		const to = last?.on ?? addMonths(this.today(), OPEN_AHEAD_MONTHS);
		return {
			from: struct([from, ...held].reduce((a, b) => (a < b ? a : b))),
			to: struct([to, ...held].reduce((a, b) => (a > b ? a : b))),
		};
	});
	protected readonly opens = computed(() => {
		const opensOn = this.view()?.opensOn;
		const day = opensOn && (this.kind() === 'moment' ? istDay(opensOn) : opensOn);
		return struct(this.value().slice(0, 10) || day || this.today());
	});
	protected readonly dayText = (date: NgbDateStruct) => this.reason()(dayValue(date));
	protected readonly isChosen = (date: NgbDateStruct) => dayValue(date) === this.value().slice(0, 10);

	/** The months or the years, newest first, each with why it can't be chosen or the screen's own note. */
	protected readonly periods = computed((): Row[] => {
		const grain = this.kind();
		// The running one is shown too: it says when it opens.
		const running = grain === 'month' ? this.today().slice(0, 7) : this.view()?.opensOn;
		if ((grain !== 'month' && grain !== 'year') || this.reading() || !running) return [];
		const { first, last } = this.bounds();
		const top = last ? (last.why === 'not_ended' ? beside(last.on, grain, 1) : last.on) : running;
		const rows: Row[] = [];
		for (let value = top; rows.length < (first ? MAX_ROWS : OPEN_ROWS); value = beside(value, grain, -1)) {
			if (first && value < first.on) break;
			const problem = this.problemOf(value);
			const own = problem ? null : this.notes()(value);
			rows.push({
				value,
				text: monthText(value),
				note: problem
					? rowNote({ why: problem.why, on: problem.boundary as string, about: value }, last, this.say)
					: (own?.text ?? ''),
				good: own?.good,
				shut: !!problem,
			});
		}
		return rows;
	});

	/** The chosen day's times: every quarter hour, its last minute, and the times it holds that fall on neither. */
	protected readonly times = computed((): Select2Option[] => {
		const day = this.value().slice(0, 10);
		if (this.kind() !== 'moment' || !day) return [];
		const held = this.value().slice(11);
		const saved = this.savedDay() === day ? [(this.saved() as string).slice(11)] : [];
		return [...new Set([...QUARTERS, LAST_MINUTE, held, ...saved])].sort().map((time) => {
			const text = timeText(this.sent(`${day}T${time}`) as string);
			// The time it holds is judged as the form judges it: a start of now is good for its hour.
			const problem = this.problemOf(`${day}T${time}`, time === held ? this.bounds() : this.offered());
			const label = time === LAST_MINUTE ? this.say('date_end_of_day', { time: text }) : text;
			return { value: time, label: problem ? this.shutTime(label, problem) : label, disabled: !!problem };
		});
	});
	/** A field kept to the real minute: its time is picked as an hour and a minute. */
	protected readonly exact = computed(() => !!this.rule().exact);
	private readonly works = (time: string, day = this.value().slice(0, 10)): boolean =>
		!this.problemOf(`${day}T${time}`, this.offered());
	/** The day's hours ("10 am"), each open while one of its minutes is, and the minutes of the hour it holds. */
	protected readonly hours = computed((): Select2Option[] =>
		HOURS.map((hour) => ({
			value: hour,
			label: timeText(this.sent(`${this.value().slice(0, 10)}T${hour}:00`) as string).replace(':00', ''),
			disabled: !minutesOf(hour).some((time) => this.works(time)),
		})),
	);
	protected readonly minutes = computed((): Select2Option[] =>
		MINUTES.map((minute) => ({
			value: minute,
			label: minute,
			disabled: !this.works(`${this.value().slice(11, 13)}:${minute}`),
		})),
	);
	/** "10:15 am · before now". */
	private shutTime(time: string, { why }: DateProblem): string {
		const said = ['before_now', 'before_start', 'after_end'].includes(why);
		return said ? `${time} · ${this.say(`date_time_${why}`)}` : time;
	}

	constructor() {
		// The calendar reads its days out with these; it asks again whenever `isShut` changes.
		inject(DateBoxI18n).reason = (day) => this.reason()(day);
		// A day the form put here itself is checked at once, and so is a new entry's day; a saved one waits for the calendar.
		effect(() => {
			const known = this.value() ? this.value() === this.saved() : !this.filled() || this.wasFilled;
			this.question();
			if (!known && !this.off()) untracked(() => this.view() || this.reading() || this.readLimits());
		});
		// The form is told when the limits, not the person, change whether the day stands; a day it judged itself is not
		// sent round again, so no form sees a change nobody made.
		effect(() => {
			if (this.invalid() !== this.judged) untracked(() => this.checkAgain());
		});
		inject(DestroyRef).onDestroy(() => {
			clearTimeout(this.timer);
			this.resized?.disconnect();
		});
		// Another day, another language: the box is measured again, and so it is when its width changes.
		afterRenderEffect(() => {
			this.whole();
			this.clearable();
			untracked(() => this.fit());
		});
		afterNextRender(() => {
			if (typeof ResizeObserver !== 'undefined') this.resized = new ResizeObserver(() => this.fit());
			this.resized?.observe(this.shown().nativeElement);
			// The admin's own font can arrive after the first fit; its words are wider or narrower.
			void document.fonts?.ready.then(() => this.fit());
		});
	}

	ngOnInit(): void {
		this.placed.set(true);
	}

	/* ------------------------------------------------------------ reading the limits */

	/** Asks for the limits as they are now. What was read last stays on screen until the answer, so nothing jumps. */
	private readLimits(): void {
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
				this.enter();
			},
			error: () => {
				if (turn !== this.turn) return;
				this.answer.set(null);
				this.unanswered.set(about);
				this.asking.set(null);
				this.enter();
			},
		});
	}

	/** A new entry's own first day; once, so a day cleared by hand stays cleared. */
	private fill({ opensOn }: DateBoundsView): void {
		if (!this.filled() || this.wasFilled || this.value()) return;
		this.wasFilled = true;
		const value = this.kind() === 'moment' ? this.withTime(istDay(opensOn)) : opensOn;
		if (!this.problemOf(value)) this.put(value);
	}

	/**
	 * Asks again when the answer can have changed: as India's day turns, and when a start of "now" has had its hour; for an
	 * open calendar and for a day the form still holds. Counted from the API's clock, whatever this computer's says.
	 */
	private waitForTurn(): void {
		clearTimeout(this.timer);
		const answer = this.answer();
		const value = this.value();
		if (!answer || !(this.isOpen || (value && value !== this.saved()))) return;
		const now = Date.parse(answer.view.asOf) + Date.now() - answer.at;
		const held = this.kind() === 'moment' && value ? Date.parse(this.sent(value) as string) : 0;
		const turns = [Date.parse(firstMomentAfter(answer.view.today)), held + NOW_STAYS_GOOD_MINUTES * 60_000];
		const next = Math.min(...turns.filter((turn) => turn > now));
		this.timer = setTimeout(() => this.readLimits(), Math.max(next - now, 0) + 1000);
	}

	protected opened(open: boolean): void {
		this.told.set(null);
		this.isOpen = open;
		if (open) this.readLimits();
		else {
			this.touched();
			this.waitForTurn();
			// Out of the page at once, not at the next drawing: a quick second Tab would land on a row about to go, and be lost.
			this.drawing.detectChanges();
		}
	}

	/** Down, Enter or Space opens the calendar and goes into it; Tab leaves the box and shuts it. */
	protected keyed(event: KeyboardEvent, menu: NgbDropdown): void {
		if (event.key === 'Tab') menu.close();
		// Esc shuts the calendar alone: what the box stands in, a pop-up or a menu, hears of the next one.
		if (event.key === 'Escape' && menu.isOpen()) {
			event.stopPropagation();
			menu.close();
		}
		if (!OPENING_KEYS.has(event.key)) return;
		event.preventDefault();
		this.open(menu, true);
	}

	protected open(menu: NgbDropdown, byKey = false): void {
		if (this.off()) return;
		menu.open();
		this.entering = byKey;
		this.enter();
	}

	protected toggle(menu: NgbDropdown, { detail }: MouseEvent): void {
		// A button pressed from the keyboard has no click count.
		if (menu.isOpen()) menu.close();
		else this.open(menu, detail === 0);
	}

	/** Into the calendar, or onto the chosen row, else the first that can be; once drawn. */
	private enter(): void {
		if (!this.entering || !this.isOpen) return;
		this.entering = this.reading();
		const go = () => {
			const calendar = this.calendar();
			calendar?.focusDate(this.opens());
			calendar?.focus();
			const row = '.dropdown-item.active, .dropdown-item:not(.disabled)';
			if (!calendar) this.menuBody()?.nativeElement.querySelector<HTMLElement>(row)?.focus();
		};
		afterNextRender(go, { injector: this.injector });
	}

	/* ------------------------------------------------------------ choosing */

	protected pick(value: string, menu: NgbDropdown): void {
		const chosen = this.kind() === 'moment' && !value.includes('T') ? this.withTime(value) : value;
		// A row or a day that is shut stays shut, whatever became of its button in the page.
		if (this.reading() || (chosen !== this.value() && this.problemOf(chosen))) return;
		this.put(chosen);
		// A day and time stays open for its time.
		if (chosen !== value) return;
		menu.close();
		this.comeBack();
	}

	/** A time of our own list that isn't shut: what the page's list says is not asked. */
	protected pickTime(time: Select2UpdateValue): void {
		const row = this.times().find(({ value }) => value === time);
		if (row && !row.disabled) this.put(`${this.value().slice(0, 10)}T${row.value}`);
	}

	/** An hour of our own list that isn't shut, with the minute the box had, else the hour's first that works. */
	protected pickHour(picked: Select2UpdateValue): void {
		const row = this.hours().find(({ value }) => value === picked);
		if (!row || row.disabled) return;
		const hour = row.value as string;
		const times = [`${hour}:${this.value().slice(14, 16)}`, ...minutesOf(hour)];
		this.put(`${this.value().slice(0, 11)}${times.find((time) => this.works(time)) as string}`);
	}
	protected pickMinute(picked: Select2UpdateValue): void {
		const row = this.minutes().find(({ value }) => value === picked);
		if (row && !row.disabled) this.put(`${this.value().slice(0, 14)}${row.value}`);
	}

	/** A day with its time: the one the box had, else an end's last minute, else the first that is still to come. */
	private withTime(day: string): string {
		const works = (time: string) => this.works(time, day);
		const wanted = [this.value().slice(11), this.rule().ends ? LAST_MINUTE : ''].filter(
			(time) => time && works(time),
		);
		return `${day}T${wanted[0] ?? (this.exact() ? EVERY_MINUTE : QUARTERS).find(works) ?? LAST_MINUTE}`;
	}

	/** The keyboard's place once a day is picked or cleared: the calendar's button, or the box where that is left out. */
	private comeBack(): void {
		(this.crowded() ? this.shown() : this.opener()).nativeElement.focus();
	}
	protected clear(): void {
		this.put('');
		this.comeBack();
	}

	private put(value: string): void {
		if (value === this.value()) return;
		this.value.set(value);
		this.changed(value);
		this.waitForTurn();
	}

	/* ------------------------------------------------------------ Angular forms */

	private changed: (value: string) => void = () => undefined;
	protected touched: () => void = () => undefined;
	private checkAgain: () => void = () => undefined;
	/** What the form was last told: whether the day is refused. */
	private judged = false;

	writeValue(value: string | null): void {
		this.value.set(value ?? '');
	}
	registerOnChange(changed: (value: string) => void): void {
		this.changed = changed;
	}
	registerOnTouched(touched: () => void): void {
		this.touched = touched;
	}
	setDisabledState(off: boolean): void {
		this.formOff.set(off);
	}
	validate(): ValidationErrors | null {
		this.judged = this.invalid();
		return this.judged ? { date: true } : null;
	}
	registerOnValidatorChange(check: () => void): void {
		this.checkAgain = check;
	}
}
