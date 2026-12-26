import { Component, type OnInit, computed, effect, inject, input, output, signal } from '@angular/core';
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

import { type LimitsLine, limitReason, limitsLine, reasonText, type Say } from '@core/date-rules/date-words';
import { DateBoxI18n, dayValue } from '@shared/ui/date-box/date-box-i18n';

import type { DashboardPeriodQuery, DateBoundsView } from '@saha-textile/contracts';

type DashboardPreset = DashboardPeriodQuery['period'];

/** Every period the picker can offer: the dashboard's six, and the accounts lists' five more (accounts brief A). */
export type PeriodPreset = DashboardPreset | 'today' | 'last_7_days' | 'this_month' | 'this_fy' | 'last_fy';

/** A complete choice: a preset, or a custom range of India days. */
export interface PeriodChoice {
	period: PeriodPreset;
	from?: string;
	to?: string;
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
	/** Payfix: the range (or the day, from = to) the field shows and opens on, `YYYY-MM-DD`; it follows the page's. */
	readonly range = input<{ from: string; to: string } | null>(null);
	/** Payfix: how a range reads on the anchor, in the admin's dates; the two days as kept by default. */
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

	readonly selected = signal<PeriodPreset>(DEFAULT_PRESET);
	readonly fromDate = signal<NgbDate | null>(null);
	readonly toDate = signal<NgbDate | null>(null);
	readonly hoveredDate = signal<NgbDate | null>(null);

	/** Today in India, asked again each time the menu opens: a page left open overnight has a new one. */
	private readonly todayRead = signal(istDay(new Date()));
	private readonly todayIs = computed(() => this.limits()?.today ?? this.todayRead());
	readonly today = computed(() => this.dateOf(this.todayIs()));

	private readonly words = toSignal(this.transloco.selectTranslation());
	private readonly say: Say = (key, params) => {
		this.words();
		return this.transloco.translate(key, params ?? {});
	};

	/** The last day the range may reach from its start, while its end is still to be picked: the API's own limit. */
	private readonly farthest = computed(() => {
		const from = this.fromDate();
		return from && !this.toDate() ? addMonths(dayValue(from), CUSTOM_RANGE_MAX_MONTHS) : null;
	});

	/** Whether a day can't be picked: outside the limits, else after today; or too far from the start. */
	protected readonly shut = computed(() => {
		const [limits, farthest, today, future] = [this.limits(), this.farthest(), this.todayIs(), this.future()];
		return (date: NgbDateStruct): boolean => {
			const day = dayValue(date);
			if (limits ? dateProblem(day, limits) : !future && day > today) return true;
			return farthest !== null && day > farthest;
		};
	});
	readonly isDateDisabled = (date: NgbDateStruct): boolean => this.shut()(date);
	/** Why a day can't be picked, on hover and read out; none where the page gave no limits. */
	readonly why = (day: string): string | null => {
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

	/** "31 Mar 2025 – 8 May 2026: from the books start's eve to today. Up to 24 months at a time." */
	protected readonly line = computed((): LimitsLine | null => {
		const limits = this.limits();
		const line = limits && limitsLine(limits, limits, this.say);
		if (!line || this.single()) return line;
		const most = this.say('date_line_at_a_time', { months: String(CUSTOM_RANGE_MAX_MONTHS) });
		return { ...line, rest: `${line.rest} ${most}` };
	});

	/** The page's own range, as text: what it follows is the days, not a new object of the same days. */
	private readonly held = computed(() => {
		const range = this.range();
		return range ? `${range.from} ${range.to}` : '';
	});

	constructor() {
		inject(DateBoxI18n).reason = (day) => this.why(day);
		effect(() => {
			const [from = '', to = ''] = this.held().split(' ');
			this.fromDate.set(this.dateOf(from));
			this.toDate.set(this.dateOf(to));
		});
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
		if (!a || !b) return '';
		const display = this.display();
		return display ? display(a, b) : `${a} – ${b}`;
	}

	/** What the custom box reads: the day, the range, or its start with the end to come. */
	picking(): string {
		const from = this.formatter.format(this.fromDate());
		const to = this.formatter.format(this.toDate());
		if (!from || this.single()) return from;
		return `${from} → ${to || '…'}`;
	}

	/** A menu that opens shades nothing the pointer left behind on its last visit, and asks what day it is. */
	opened(open: boolean): void {
		if (!open) return;
		this.hoveredDate.set(null);
		this.todayRead.set(istDay(new Date()));
	}

	choose(preset: PeriodPreset, dropdown: NgbDropdown): void {
		this.selected.set(preset);
		if (preset === 'custom') return;
		this.fromDate.set(null);
		this.toDate.set(null);
		this.emit({ period: preset });
		dropdown.close();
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
		const from = this.fromDate();
		if (from && !this.toDate() && !date.before(from)) {
			this.toDate.set(date);
			this.emit({
				period: 'custom',
				from: this.formatter.format(from),
				to: this.formatter.format(date),
			});
			dropdown.close();
			return;
		}
		this.fromDate.set(date);
		this.toDate.set(null);
	}

	/** After the start, the days up to and including the one under the pointer (RC A's picture shades it too). */
	isHovered(date: NgbDate): boolean {
		const from = this.fromDate();
		const hovered = this.hoveredDate();
		return Boolean(from && !this.toDate() && hovered && date.after(from) && !date.after(hovered));
	}

	isInside(date: NgbDate): boolean {
		const from = this.fromDate();
		const to = this.toDate();
		return Boolean(from && to && date.after(from) && date.before(to));
	}

	isRange(date: NgbDate): boolean {
		return (
			date.equals(this.fromDate()) || date.equals(this.toDate()) || this.isInside(date) || this.isHovered(date)
		);
	}
}
