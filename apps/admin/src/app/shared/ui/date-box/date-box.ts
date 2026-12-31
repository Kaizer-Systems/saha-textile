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
import { beside, type DateNeighbours, dateProblem, type DateThing } from '@saha-textile/core-domain/date-rules';
import { Select2, type Select2Option, type Select2UpdateValue } from 'ng-select2-component';

import { dateText, monthText, timeText, weekdayText } from '@core/date-rules/date-text';
import { rowNote, type Say, wordsOr } from '@core/date-rules/date-words';
import { utcToIstInput } from '@core/i18n/ist-time';

import { DateBoxI18n, dayValue } from './date-box-i18n';
import { DateLimits, dayStruct, two } from './date-limits';

import type { DateFieldId } from '@saha-textile/contracts';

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
/** Rows of a month or year list: at most, and where nothing limits how far back it goes. */
const MAX_ROWS = 120;
const OPEN_ROWS = 24;
/** Keys that open the calendar from the box, as they open a list. */
const OPENING_KEYS = new Set(['ArrowDown', 'Enter', ' ']);

const HOURS = Array.from({ length: 24 }, (_, hour) => two(hour));
const MINUTES = Array.from({ length: 60 }, (_, minute) => two(minute));
const minutesOf = (hour: string): string[] => MINUTES.map((minute) => `${hour}:${minute}`);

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
 * Which days work comes from the API, by India's day and never this computer's clock (`DateLimits`). The box is its own
 * validator with those limits, so a day that went stale keeps the form from being sent. A box nobody opened is a text and
 * a button and nothing more, so a table of two hundred saved lines asks nothing.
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
	readonly off = computed(() => this.disabled() || this.formOff());
	/** A shut day that was tapped: its reason, where a phone has no hover. */
	protected readonly told = signal<string | null>(null);

	private isOpen = false;
	/** Opened from the keyboard: it goes into the calendar, and again to the day the answer opens on. */
	private entering = false;
	/** Its inputs are set. */
	private readonly placed = signal(false);
	private resized: ResizeObserver | undefined;

	private readonly words = toSignal(this.transloco.selectTranslation());
	protected readonly say: Say = (key, params) => {
		this.words();
		return this.transloco.translate(key, params ?? {});
	};

	/** The limits the API gives for it, and what they say of the day it holds. */
	private readonly judge = new DateLimits(
		this,
		this.say,
		(value) => this.put(value),
		() => this.enter(),
	);
	protected readonly kind = this.judge.kind;
	protected readonly reading = this.judge.reading;
	/** What may be chosen right now, for a form that says more about it (the claim limit, a day that asks a reason). */
	readonly bounds = this.judge.bounds;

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
		if (kind === 'moment') return `${dayWords(value.slice(0, 10))} · ${timeText(this.judge.sent(value) as string)}`;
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
	protected readonly refusal = this.judge.refusal;
	/**
	 * For a form without Angular's own controls: the day can't be used, so the form must not be sent. A button drawn above
	 * the box asks before the box has been told which date it is; nothing is judged until then.
	 */
	readonly invalid = computed(() => this.placed() && !!this.refusal());
	/** Under the box: what follows from the day, when it isn't refused. */
	protected readonly consequence = this.judge.consequence;

	/* ------------------------------------------------------------ what the menu shows */

	protected readonly none = computed(() => this.judge.noneOf(this.bounds()));
	protected readonly line = computed(() => this.judge.lineOf(this.bounds()));
	/** What stands in the line's place: a tapped day's reason, or that the limits are on their way or could not be read. */
	protected readonly said = computed(() => this.told() || this.judge.unread());

	/** Today (or Now), and the day of the thing it follows (Q4: nothing else). A list of months or years needs none. */
	protected readonly quick = computed((): Row[] => {
		const view = this.judge.view();
		const kind = this.kind();
		if (!view || (kind !== 'day' && kind !== 'moment')) return [];
		const rows: Row[] = [];
		const now = utcToIstInput(view.asOf);
		if (kind === 'day' && !this.reason()(view.today))
			rows.push({ value: view.today, text: this.say('date_today'), note: weekdayText(view.today, false) });
		if (kind === 'moment' && !this.judge.rule().ends && !this.judge.problemOf(now))
			rows.push({
				value: now,
				text: this.say('date_now'),
				note: `${weekdayText(view.today, false)}, ${timeText(view.asOf)}`,
			});
		const { first } = this.judge.days();
		// A thing nobody would pick the day of (a birth, for a joining) has no words for a row.
		const followed = kind === 'day' && first?.event && wordsOr(this.say, `date_quick_${first.event}`, {}, () => '');
		if (first && followed && !this.reason()(first.on))
			rows.push({ value: first.on, text: followed, note: weekdayText(first.on, false) });
		return rows;
	});

	/** Why a day can't be chosen, in words; null for one that can. A new one whenever the limits are. */
	protected readonly reason = computed(() => {
		const days = this.judge.days();
		return (day: string): string | null => this.judge.reasonOf(day, days);
	});
	/** Every day waits while the limits are first read. */
	protected readonly isShut = computed(() => {
		const [reason, reading] = [this.reason(), this.reading()];
		return (date: NgbDateStruct): boolean => reading || reason(dayValue(date)) !== null;
	});
	/** The calendar turns from the first day that works to the last, so its year list holds just those years. */
	protected readonly reach = computed(() => this.judge.reachOf(this.judge.days()));
	protected readonly opens = computed(() => dayStruct(this.judge.opensOn()));
	protected readonly dayText = (date: NgbDateStruct) => this.reason()(dayValue(date));
	protected readonly isChosen = (date: NgbDateStruct) => dayValue(date) === this.value().slice(0, 10);

	/** The months or the years, newest first, each with why it can't be chosen or the screen's own note. */
	protected readonly periods = computed((): Row[] => {
		const grain = this.kind();
		// The running one is shown too: it says when it opens.
		const running = grain === 'month' ? this.judge.today().slice(0, 7) : this.judge.view()?.opensOn;
		if ((grain !== 'month' && grain !== 'year') || this.reading() || !running) return [];
		const { first, last } = this.bounds();
		const top = last ? (last.why === 'not_ended' ? beside(last.on, grain, 1) : last.on) : running;
		const rows: Row[] = [];
		for (let value = top; rows.length < (first ? MAX_ROWS : OPEN_ROWS); value = beside(value, grain, -1)) {
			if (first && value < first.on) break;
			const problem = this.judge.problemOf(value);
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
	protected readonly times = this.judge.times;
	/** A field kept to the real minute: its time is picked as an hour and a minute. */
	protected readonly exact = computed(() => !!this.judge.rule().exact);
	private readonly works = (time: string): boolean => this.judge.works(this.value().slice(0, 10), time);
	/** The day's hours ("10 am"), each open while one of its minutes is, and the minutes of the hour it holds. */
	protected readonly hours = computed((): Select2Option[] =>
		HOURS.map((hour) => ({
			value: hour,
			label: timeText(this.judge.sent(`${this.value().slice(0, 10)}T${hour}:00`) as string).replace(':00', ''),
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

	constructor() {
		// The calendar reads its days out with these; it asks again whenever `isShut` changes.
		inject(DateBoxI18n).reason = (day) => this.reason()(day);
		// The form is told when the limits, not the person, change whether the day stands; a day it judged itself is not
		// sent round again, so no form sees a change nobody made.
		effect(() => {
			if (this.invalid() !== this.judged) untracked(() => this.checkAgain());
		});
		inject(DestroyRef).onDestroy(() => this.resized?.disconnect());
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

	/* ------------------------------------------------------------ opening it */

	protected opened(open: boolean): void {
		this.told.set(null);
		this.isOpen = open;
		this.judge.opened(open);
		if (!open) {
			this.touched();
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
		const chosen = value.includes('T') ? value : this.judge.withTime(value);
		// A row or a day that is shut stays shut, whatever became of its button in the page.
		if (this.reading() || (chosen !== this.value() && this.judge.problemOf(chosen))) return;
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
		this.judge.waitForTurn();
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
