import { Component, computed, inject, input, output, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import {
	NgbDate,
	NgbDateParserFormatter,
	NgbDatepicker,
	type NgbDateStruct,
	NgbDropdown,
	NgbDropdownAnchor,
	NgbDropdownMenu,
} from '@ng-bootstrap/ng-bootstrap';
import { dateProblem, rangeProblem } from '@saha-textile/core-domain/date-rules';

import { problemText } from '@core/date-rules/date-refusal';
import { DateRulesGateway } from '@core/date-rules/date-rules.gateway';
import { dateText } from '@core/date-rules/date-text';
import { limitReason, limitsLine, reasonText, type Say } from '@core/date-rules/date-words';
import { dayMonth, seasonText } from '@core/gift-cards/season-words';
import { dayValue } from '@shared/ui/date-box/date-box-i18n';

import type { DateBoundsView, GiftCardSeason } from '@saha-textile/contracts';

/**
 * "First in the shop" (gift card designs brief, picture gd-season, approved 7 Dec 2026; the season belongs to the
 * occasion): the theme's own range calendar, as the period picker draws it (its `custom-dt-picker`, `custom-dp-dropdown`
 * and `custom-day` classes), without the report presets, and the new "Every year" switch: on, the same dates come back
 * every year; off, only that year's dates, which lie no further ahead than plans go (date rules, Part 9): the days
 * outside are grey, and Done waits for two that work. Clear removes the window; Done keeps it.
 */
@Component({
	selector: 'app-season-picker',
	templateUrl: './season-picker.html',
	imports: [TranslocoModule, NgbDropdown, NgbDropdownAnchor, NgbDropdownMenu, NgbDatepicker],
})
export class SeasonPicker {
	readonly formatter = inject(NgbDateParserFormatter);
	private readonly transloco = inject(TranslocoService);
	private readonly rules = inject(DateRulesGateway);

	readonly value = input<GiftCardSeason | null>(null);
	readonly changed = output<GiftCardSeason | null>();

	readonly fromDate = signal<NgbDate | null>(null);
	readonly toDate = signal<NgbDate | null>(null);
	readonly hoveredDate = signal<NgbDate | null>(null);
	readonly everyYear = signal(true);

	/** What a season of one year lies between, read each time the menu opens; unread, the API judges it alone. */
	private readonly limits = signal<DateBoundsView | null>(null);
	private readonly unread = signal(false);
	private readonly words = toSignal(this.transloco.selectTranslation());
	private readonly say: Say = (key, params) => {
		this.words();
		return this.transloco.translate(key, params ?? {});
	};
	/** One that comes back every year is made of days and months, so nothing limits it. */
	private readonly oneYear = computed(() => (this.everyYear() ? null : this.limits()));

	/** Why a day can't be picked, on hover. */
	protected readonly why = computed(() => {
		const limits = this.oneYear();
		return (day: string): string | null => {
			const problem = limits && dateProblem(day, limits);
			if (!problem) return null;
			// A calendar holds only real days, so what stops one has a boundary.
			return reasonText(limitReason({ why: problem.why, on: problem.boundary as string }, limits, day), this.say);
		};
	});
	protected readonly shut = computed(() => {
		const why = this.why();
		return (date: NgbDateStruct): boolean => why(dayValue(date)) !== null;
	});
	protected readonly dayOf = dayValue;

	/** "Up to 26 Dec 2027: the limit is your planning horizon", or that the limits are on their way or could not be read. */
	protected readonly line = computed(() => {
		if (this.everyYear()) return null;
		const limits = this.limits();
		if (limits) return limitsLine(limits, limits, this.say);
		return { strong: '', rest: this.say(this.unread() ? 'date_line_unread' : 'date_line_reading') };
	});

	/** The two days picked for one year that can't be saved: picked while Every year was still on, say. */
	protected readonly refusal = computed(() => {
		const limits = this.oneYear();
		const [from, to] = [this.fromDate(), this.toDate()].map((date) => (date ? dayValue(date) : null));
		if (!limits || !from || !to) return '';
		const season = this.value();
		const found = rangeProblem(
			{ from, to },
			{ from: limits, to: limits },
			{ saved: season && !season.everyYear ? season : undefined },
		);
		return found ? problemText(`occasionSeason.${found.end}`, found.problem, limits.today, this.say) : '';
	});
	/** Whether Done takes what is picked: never a season of one year whose limits are still on their way. */
	readonly ready = computed(() => (this.everyYear() || !!this.limits() || this.unread()) && !this.refusal());

	readonly label = computed(() => {
		const season = this.value();
		return season ? seasonText(season, (key, params) => this.transloco.translate(key, params)) : '';
	});

	/** The menu opens on the window kept, else empty with Every year on. */
	opened(open: boolean): void {
		if (!open) return;
		this.unread.set(false);
		this.rules.bounds({ field: 'occasionSeason.from' }).subscribe({
			next: (limits) => this.limits.set(limits),
			error: () => this.unread.set(true),
		});
		const season = this.value();
		this.hoveredDate.set(null);
		this.everyYear.set(season?.everyYear ?? true);
		this.fromDate.set(season ? NgbDate.from(this.formatter.parse(season.from)) : null);
		this.toDate.set(season ? NgbDate.from(this.formatter.parse(season.to)) : null);
	}

	/** What the box reads, in words: the window, or its first day with the last to come. */
	picking(): string {
		const from = this.formatter.format(this.fromDate());
		const to = this.formatter.format(this.toDate());
		return from ? `${dateText(from)} → ${to ? dateText(to) : '…'}` : '';
	}

	/** The help under Every year, with the dates picked ("Each year it shows first from 15 Sep to 25 Oct…"). */
	help(): string {
		const from = this.formatter.format(this.fromDate());
		const to = this.formatter.format(this.toDate());
		if (!from || !to) return this.transloco.translate('gd_season_help_empty');
		return this.transloco.translate('gd_season_help', {
			from: dayMonth(from),
			to: dayMonth(to),
			range: `${dayMonth(from)} – ${dayMonth(to, true)}`,
		});
	}

	onDateSelection(date: NgbDate): void {
		if (this.shut()(date)) return;
		const from = this.fromDate();
		if (from && !this.toDate() && !date.before(from)) {
			this.toDate.set(date);
			return;
		}
		this.fromDate.set(date);
		this.toDate.set(null);
	}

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

	clear(dropdown: NgbDropdown): void {
		this.fromDate.set(null);
		this.toDate.set(null);
		this.changed.emit(null);
		dropdown.close();
	}

	/** Done keeps a whole window; half of one changes nothing, and one that can't be saved isn't taken. */
	done(dropdown: NgbDropdown): void {
		if (!this.ready()) return;
		const from = this.formatter.format(this.fromDate());
		const to = this.formatter.format(this.toDate());
		if (from && to) this.changed.emit({ from, to, everyYear: this.everyYear() });
		dropdown.close();
	}
}
