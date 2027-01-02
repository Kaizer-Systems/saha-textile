import {
	afterNextRender,
	Component,
	computed,
	effect,
	type ElementRef,
	inject,
	Injector,
	input,
	type OnInit,
	output,
	signal,
	untracked,
	viewChild,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import {
	NgbDate,
	NgbDateParserFormatter,
	NgbDatepicker,
	NgbDatepickerI18n,
	type NgbDateStruct,
	NgbDropdown,
	NgbDropdownAnchor,
	NgbDropdownItem,
	NgbDropdownMenu,
	type PlacementArray,
} from '@ng-bootstrap/ng-bootstrap';
import { dateProblem } from '@saha-textile/core-domain/date-rules';
import { addMonths, istDay } from '@saha-textile/core-domain/days';

import { dateText, spanText } from '@core/date-rules/date-text';
import { type LimitsLine, limitReason, limitsLine, reasonText, type Say } from '@core/date-rules/date-words';
import { DateBoxI18n, dayValue } from '@shared/ui/date-box/date-box-i18n';

import type { DashboardPeriodQuery, DateBoundsView } from '@saha-textile/contracts';

type DashboardPreset = DashboardPeriodQuery['period'];

/** Every period the picker can offer: the dashboard's six, and the accounts lists' five more (accounts brief A). */
export type PeriodPreset = DashboardPreset | 'today' | 'last_7_days' | 'this_month' | 'this_fy' | 'last_fy';

/** A complete choice: a preset, or a custom range of India days; without `to` where the page allows no end. */
export interface PeriodChoice {
	period: PeriodPreset;
	from?: string;
	to?: string;
}

/**
 * A range whose two ends each have a rule of their own (`RangeBox`): what may be its first day, and its last after a
 * first. It takes the place of `limits`, which are one field's.
 */
export interface RangeEnds {
	/** The limits are on their way: no day can be taken yet. */
	reading: boolean;
	/** Why a day can't be the first, or can't be the last of a range that starts on `from`; null for one that can. */
	first: (day: string) => string | null;
	last: (from: string) => (day: string) => string | null;
	/** What stands over the calendar while the first day is to be picked, and while the last is. */
	line: (from: string | null) => LimitsLine | null;
	/** The saved first day can't be picked again: it stays, and the next click is the end. */
	stays: boolean;
	/** The days the calendar turns between, and the one it opens on. */
	reach: { from: NgbDateStruct; to: NgbDateStruct };
	opens: NgbDateStruct;
}

const PRESETS: readonly DashboardPreset[] = [
	'last_12_months',
	'last_30_days',
	'last_month',
	'last_quarter',
	'current_quarter',
	'custom',
];

const DEFAULT_PRESET: PeriodPreset = 'last_12_months';
const DASHBOARD_PRESETS = new Set<PeriodPreset>(PRESETS);

/** The accounts lists' choices, in the order A1 draws them (the financial year runs 1 April to 31 March). */
export const ACCOUNTS_PRESETS: readonly PeriodPreset[] = [
	'today',
	'last_7_days',
	'last_30_days',
	'this_month',
	'last_month',
	'current_quarter',
	'last_quarter',
	'this_fy',
	'last_fy',
	'last_12_months',
	'custom',
];

/**
 * `DASHBOARD_CUSTOM_RANGE_MAX_MONTHS` from the contracts. Repeated here because this app takes
 * only types from that package; the spec fails if the two ever differ. The API enforces it.
 */
export const CUSTOM_RANGE_MAX_MONTHS = 24;

/**
 * The period choice on a home page tile (`DEC-ADMIN-HOME-WIDGETS`).
 *
 * Assembled from what the admin already has: `ngbDropdown` from the language switch, and the
 * date-range picker from `shared/ui/table`, whose `custom-day`, `custom-dt-picker` and `custom-dp-dropdown`
 * classes it reuses. There is no CSS of its own. Custom range shows one box and one calendar in the menu
 * (RC A, owner 5 Dec): the first click is the start, the second the end. Nothing is typed: the box only shows the days,
 * and a day the calendar greys is refused whatever became of its button in the page.
 */
@Component({
	selector: 'app-period-picker',
	templateUrl: './period-picker.html',
	imports: [TranslocoModule, NgbDropdown, NgbDropdownAnchor, NgbDropdownItem, NgbDropdownMenu, NgbDatepicker],
	providers: [DateBoxI18n, { provide: NgbDatepickerI18n, useExisting: DateBoxI18n }],
})
export class PeriodPicker implements OnInit {
	readonly formatter = inject(NgbDateParserFormatter);
	private readonly transloco = inject(TranslocoService);
	private readonly injector = inject(Injector);
	private readonly anchor = viewChild.required<ElementRef<HTMLElement>>('anchor');
	private readonly calendar = viewChild(NgbDatepicker);

	/** The choices offered (the dashboard's six unless a page passes its own) and the one picked at first. */
	readonly choices = input<readonly PeriodPreset[]>(PRESETS);
	readonly start = input<PeriodPreset>(DEFAULT_PRESET);
	/** Put before each choice's name to find its words ("period_" on the accounts lists). */
	readonly labelPrefix = input('');
	/** The days a choice covers, shown beside it in the menu ("24 Oct – 23 Nov 2026"); none by default. */
	readonly hint = input<(preset: PeriodPreset) => string | null>(() => null);

	/** Payfix (REQUEST-24): days after today may be picked (leave asked ahead, holidays to come). */
	readonly future = input(false);
	/** Payfix: one click picks a single day (a holiday, the day pay left the bank). */
	readonly single = input(false);
	/**
	 * Date rules (Part 9, Q4): the first and last day this list or report can show, from `GET /admin/date-rules/bounds`.
	 * The menu says them in one line and the days outside are grey with their reason. Without them, up to today.
	 */
	readonly limits = input<DateBoundsView | null>(null);
	/**
	 * One box for a from and an until of a form (r3-range): each end has its own rule. The menu then lies on the page
	 * itself, so that no table or pop-up cuts it, and a first day picked without a last is forgotten when it shuts.
	 */
	readonly ends = input<RangeEnds | null>(null);
	readonly disabled = input(false);
	/** The box's own id, and what it is, for a screen reader ("Valid: 8 Jan – 14 Jan 2027"). */
	readonly boxId = input('');
	readonly name = input('');
	/**
	 * Date rules (Part 9): the range may stay open, for a rule, an offer or a banner that runs until somebody ends it. A
	 * row under the box picks it once the first day is there; the choice then has no `to`, and `range` says it with an
	 * empty one. The closed field reads "From 1 Jan 2027, no end".
	 */
	readonly noEnd = input(false);
	/** Payfix: the range (or the day, from = to) the field shows and opens on, `YYYY-MM-DD`; it follows the page's. */
	readonly range = input<{ from: string; to: string } | null>(null);
	/** Payfix: how a range reads on the anchor, where a page has its own way; by default "4 May – 8 May 2026". */
	readonly display = input<((from: string, to: string) => string) | null>(null);
	/**
	 * RC2 A (owner, 5 Dec): false keeps "Custom range…" on the anchor once dates are picked, for a page that shows
	 * the dates itself (the order globe's chip). The range is on the anchor by default.
	 */
	readonly rangeOnAnchor = input(true);
	/** Payfix: the anchor's look: a small link by default, a form box (`form-select`) in a form or a toolbar. */
	readonly anchorClass = input('txt-primary d-inline-block small mt-2');
	/** Payfix: a month to pick (`YYYY-MM`) in place of a period: the choices, the one shown and its name. */
	readonly months = input<readonly string[]>([]);
	readonly monthValue = input('');
	readonly monthName = input<(month: string) => string>((month) => month);
	/** K2 A: the month's short name ("Nov 2026"), shown when a tool row is short of room; none by default. */
	readonly monthShortName = input<((month: string) => string) | null>(null);
	/** K A: months the custom range's calendar shows side by side (the calendars' Custom shows two). */
	readonly displayMonths = input(1);
	/** K A: where the menu opens (the calendars' Custom opens under its button's right end). */
	readonly placement = input<PlacementArray>(['bottom-start', 'bottom-end', 'top-start', 'top-end']);
	readonly month = output<string>();
	/** The periods offered: none while months are offered instead. */
	readonly presets = computed(() => (this.months().length ? [] : this.choices()));

	/** Emits only a complete dashboard choice, so a tile never asks for half a custom range. */
	readonly changed = output<DashboardPeriodQuery>();
	/** Every complete choice, whatever the list of choices. */
	readonly picked = output<PeriodChoice>();
	/** The menu opened (true) or shut. */
	readonly turned = output<boolean>();

	readonly selected = signal<PeriodPreset>(DEFAULT_PRESET);
	readonly fromDate = signal<NgbDate | null>(null);
	readonly toDate = signal<NgbDate | null>(null);
	readonly hoveredDate = signal<NgbDate | null>(null);
	/** The range that is held has a first day and no end: a choice of its own, not one still being picked. */
	readonly endless = signal(false);

	/** Today in India, asked again each time the menu opens: a page left open overnight has a new one. */
	private readonly todayRead = signal(istDay(new Date()));
	private readonly todayIs = computed(() => this.limits()?.today ?? this.todayRead());
	readonly today = computed(() => this.dateOf(this.todayIs()));

	private readonly words = toSignal(this.transloco.selectTranslation());
	private readonly say: Say = (key, params) => {
		this.words();
		return this.transloco.translate(key, params ?? {});
	};

	/** A list or a report covers so many months at a time; what a rule or an offer runs for has no such length. */
	private readonly toLookAt = computed(
		() => !this.ends() && !this.noEnd() && (this.limits()?.meaning ?? 'view') === 'view',
	);
	/** The last day the range may reach from its start, while its end is still to be picked: the API's own limit. */
	private readonly farthest = computed(() => {
		const from = this.fromDate();
		return from && !this.toDate() && this.toLookAt() ? addMonths(dayValue(from), CUSTOM_RANGE_MAX_MONTHS) : null;
	});
	/**
	 * The page's own first day, when it can't be picked again (a rule in force since last year): it stays, and the next
	 * click is the end. A list's first day never stays so, since a list can always be asked for other days.
	 */
	private readonly startStays = computed(() => {
		const [limits, from, ends] = [this.limits(), this.fromDate(), this.ends()];
		if (!from || this.range()?.from !== dayValue(from)) return false;
		if (ends) return ends.stays;
		return !!limits && !this.toLookAt() && dateProblem(dayValue(from), limits) !== null;
	});
	/** The first day of the range whose end the next click is; null while that click is a first day. */
	private readonly ending = computed((): string | null => {
		const from = this.fromDate();
		const isEnding = this.startStays() || (!this.toDate() && !this.endless());
		return from && isEnding ? dayValue(from) : null;
	});
	/** With a rule for each end: why a day can't be picked now. One before the first day is a first day itself. */
	private readonly endsReason = computed(() => {
		const [ends, from, stays] = [this.ends(), this.ending(), this.startStays()];
		if (!ends) return null;
		const last = from ? ends.last(from) : null;
		return (day: string) => (last && (stays || day >= (from as string)) ? last(day) : ends.first(day));
	});

	/** Whether a day can't be picked: outside the limits, else after today; or too far from the start. */
	protected readonly shut = computed(() => {
		const [limits, farthest, today, future] = [this.limits(), this.farthest(), this.todayIs(), this.future()];
		const [reason, reading] = [this.endsReason(), this.ends()?.reading];
		return (date: NgbDateStruct): boolean => {
			const day = dayValue(date);
			if (reason) return reading || reason(day) !== null;
			if (limits ? dateProblem(day, limits) : !future && day > today) return true;
			return farthest !== null && day > farthest;
		};
	});
	readonly isDateDisabled = (date: NgbDateStruct): boolean => this.shut()(date);
	/** Why a day can't be picked, on hover and read out; none where the page gave no limits. */
	readonly why = (day: string): string | null => {
		const reason = this.endsReason();
		if (reason) return reason(day);
		const limits = this.limits();
		if (!limits) return null;
		const problem = dateProblem(day, limits);
		// A calendar holds only real days, so what stops one has a boundary.
		if (problem)
			return reasonText(limitReason({ why: problem.why, on: problem.boundary as string }, limits, day), this.say);
		const farthest = this.farthest();
		return farthest && day > farthest ? reasonText({ why: 'too_long', on: farthest, about: day }, this.say) : null;
	};
	protected readonly dayOf = dayValue;
	/** A shut day that was tapped: its reason, where a phone has no hover. */
	protected readonly told = signal<string | null>(null);

	/** "31 Mar 2025 – 8 May 2026: from the books start's eve to today. Up to 24 months at a time." */
	protected readonly line = computed((): LimitsLine | null => {
		const [told, ends] = [this.told(), this.ends()];
		if (told) return { strong: '', rest: told };
		if (ends) return ends.line(this.ending());
		const limits = this.limits();
		const line = limits && limitsLine(limits, limits, this.say);
		if (!line || this.single() || !this.toLookAt()) return line;
		const most = this.say('date_line_at_a_time', { months: String(CUSTOM_RANGE_MAX_MONTHS) });
		return { ...line, rest: `${line.rest} ${most}` };
	});

	/** The days the calendar turns between, where each end has its rule; else none, which its type has no word for. */
	protected readonly reach = computed(() => this.ends()?.reach ?? ({} as RangeEnds['reach']));

	/** The page's own range, as text: what it follows is the days, not a new object of the same days. */
	private readonly held = computed(() => {
		const range = this.range();
		return range ? `${range.from} ${range.to}` : '';
	});

	/** The first day somebody has clicked, until they click the last one. */
	private begun: string | null = null;
	private isOpen = false;
	/** The page's own range changed after that click: it is shown if the menu shuts without a last day. */
	private isLate = false;

	constructor() {
		inject(DateBoxI18n).reason = (day) => this.why(day);
		effect(() => {
			this.held();
			this.noEnd();
			if (untracked(() => this.keepsFirst())) this.isLate = true;
			else this.takeHeld();
		});
	}

	/** In the open menu a clicked first day stays when the page's own range changes, if the limits still allow it. */
	private keepsFirst(): boolean {
		if (!this.isOpen || !this.begun) return false;
		const limits = this.limits();
		return !limits || dateProblem(this.begun, limits) === null;
	}

	/** No first day is left without its last, and no range of the page waits for one. */
	private settle(): void {
		this.begun = null;
		this.isLate = false;
	}

	/** The days of the page's own range, in place of what was picked here. */
	private takeHeld(): void {
		this.settle();
		const [from = '', to = ''] = this.held().split(' ');
		this.fromDate.set(this.dateOf(from));
		this.toDate.set(this.dateOf(to));
		this.endless.set(this.noEnd() && !!from && !to);
	}

	ngOnInit(): void {
		this.selected.set(this.start());
	}

	private dateOf(day: string): NgbDate | null {
		return NgbDate.from(this.formatter.parse(day));
	}

	/** Payfix: a month picked from the list. */
	chooseMonth(month: string, dropdown: NgbDropdown): void {
		this.month.emit(month);
		dropdown.close();
	}

	/** The choice goes out to every listener that can take it: the dashboard only knows its own six. */
	private emit(choice: PeriodChoice): void {
		this.picked.emit(choice);
		if (DASHBOARD_PRESETS.has(choice.period)) this.changed.emit(choice as DashboardPeriodQuery);
	}

	label(): string {
		if (this.months().length) return this.monthName()(this.monthValue());
		const from = this.fromDate();
		const to = this.toDate();
		if (this.selected() !== 'custom' || !this.rangeOnAnchor()) return '';
		// A field shows the range its page holds; otherwise the one picked here.
		const range = this.range();
		const [a, b] = range ? [range.from, range.to] : [this.formatter.format(from), this.formatter.format(to)];
		if (a && !b && this.noEnd() && (range || this.endless()))
			return this.say('date_range_no_end', { day: dateText(a) });
		if (this.ends() && b && !a) return this.say('date_range_no_start', { day: dateText(b) });
		if (this.ends() && a && !b) return `${dateText(a)} → …`;
		if (!a || !b) return '';
		const display = this.display();
		if (display) return display(a, b);
		return a === b ? dateText(a) : spanText(a, b);
	}

	/** "Start Date → End Date", for a range nobody has picked yet. */
	protected readonly hintOfDays = computed(() => `${this.say('start_date')} → ${this.say('end_date')}`);

	/** What the custom box reads, in words: the day, the range, or its start with no end or the end to come. */
	picking(): string {
		const [from, to] = [this.fromDate(), this.toDate()].map((day) => day && dateText(dayValue(day)));
		if (!from || this.single()) return from ?? '';
		return `${from} → ${to || (this.endless() ? this.say('date_no_end') : '…')}`;
	}

	/** A menu that opens shades nothing the pointer left behind on its last visit, and asks what day it is. */
	opened(open: boolean): void {
		this.told.set(null);
		this.turned.emit(open);
		this.isOpen = open;
		if (this.ends() || this.isLate) this.takeHeld();
		if (!open) return;
		this.hoveredDate.set(null);
		this.todayRead.set(istDay(new Date()));
	}

	/** Opens or shuts it; from the keyboard it goes into the calendar, where the menu lies elsewhere on the page. */
	protected toggle(dropdown: NgbDropdown, byKey = false): void {
		if (this.disabled()) return;
		dropdown.toggle();
		if (!byKey || !this.ends() || !dropdown.isOpen()) return;
		afterNextRender(() => this.calendar()?.focus(), { injector: this.injector });
	}

	/** In a pop-up or a menu, a press or an Esc in this menu is this menu's alone. */
	protected own(event: Event): void {
		if (this.ends()) event.stopPropagation();
	}
	protected escape(event: Event, dropdown: NgbDropdown): void {
		if (!this.ends() || !dropdown.isOpen()) return;
		event.stopPropagation();
		this.shutIt(dropdown);
	}
	private shutIt(dropdown: NgbDropdown): void {
		dropdown.close();
		if (this.ends()) this.anchor().nativeElement.focus();
	}

	choose(preset: PeriodPreset, dropdown: NgbDropdown): void {
		this.selected.set(preset);
		if (preset === 'custom') return;
		this.settle();
		this.fromDate.set(null);
		this.toDate.set(null);
		this.emit({ period: preset });
		dropdown.close();
	}

	/** What the "No end" row says beside its name: the day it runs from, or that this day comes first. */
	protected readonly endlessNote = computed(() => {
		const from = this.fromDate();
		return from ? this.say('date_from_day', { day: dateText(dayValue(from)) }) : this.say('date_first_day_first');
	});

	/** From the day that is picked, with no end. */
	chooseNoEnd(dropdown: NgbDropdown): void {
		const from = this.fromDate();
		if (!from) return;
		this.settle();
		this.toDate.set(null);
		this.endless.set(true);
		this.picked.emit({ period: 'custom', from: dayValue(from) });
		this.shutIt(dropdown);
	}

	onDateSelection(date: NgbDate, dropdown: NgbDropdown): void {
		if (this.isDateDisabled(date)) return;
		if (this.single()) {
			this.fromDate.set(date);
			this.toDate.set(date);
			const day = this.formatter.format(date);
			this.emit({ period: 'custom', from: day, to: day });
			dropdown.close();
			return;
		}
		this.told.set(null);
		const from = this.fromDate();
		if (from && this.ending() && !date.before(from)) {
			this.settle();
			this.toDate.set(date);
			this.endless.set(false);
			this.emit({
				period: 'custom',
				from: this.formatter.format(from),
				to: this.formatter.format(date),
			});
			this.shutIt(dropdown);
			return;
		}
		this.begun = dayValue(date);
		this.fromDate.set(date);
		this.toDate.set(null);
		this.endless.set(false);
	}

	/** After the start, the days up to and including the one under the pointer (RC A's picture shades it too). */
	isHovered(date: NgbDate): boolean {
		const from = this.fromDate();
		const hovered = this.hoveredDate();
		return Boolean(
			from && !this.toDate() && !this.endless() && hovered && date.after(from) && !date.after(hovered),
		);
	}

	isInside(date: NgbDate): boolean {
		const from = this.fromDate();
		const to = this.toDate();
		return Boolean(from && date.after(from) && (to ? date.before(to) : this.endless()));
	}

	isRange(date: NgbDate): boolean {
		return (
			date.equals(this.fromDate()) || date.equals(this.toDate()) || this.isInside(date) || this.isHovered(date)
		);
	}
}
