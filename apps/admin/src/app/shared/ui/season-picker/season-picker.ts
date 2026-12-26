import { Component, computed, inject, input, output, signal } from '@angular/core';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import {
	NgbDate,
	NgbDateParserFormatter,
	NgbDatepicker,
	NgbDropdown,
	NgbDropdownAnchor,
	NgbDropdownMenu,
} from '@ng-bootstrap/ng-bootstrap';

import { dateText } from '@core/date-rules/date-text';
import { dayMonth, seasonText } from '@core/gift-cards/season-words';

import type { GiftCardSeason } from '@saha-textile/contracts';

/**
 * "First in the shop" (gift card designs brief, picture gd-season, approved 7 Dec 2026; the season belongs to the
 * occasion): the theme's own range calendar, as the period picker draws it (its `custom-dt-picker`, `custom-dp-dropdown`
 * and `custom-day` classes), without the report presets, and the new "Every year" switch: on, the same dates come back
 * every year; off, only that year's dates. Clear removes the window; Done keeps it.
 */
@Component({
	selector: 'app-season-picker',
	templateUrl: './season-picker.html',
	imports: [TranslocoModule, NgbDropdown, NgbDropdownAnchor, NgbDropdownMenu, NgbDatepicker],
})
export class SeasonPicker {
	readonly formatter = inject(NgbDateParserFormatter);
	private readonly transloco = inject(TranslocoService);

	readonly value = input<GiftCardSeason | null>(null);
	readonly changed = output<GiftCardSeason | null>();

	readonly fromDate = signal<NgbDate | null>(null);
	readonly toDate = signal<NgbDate | null>(null);
	readonly hoveredDate = signal<NgbDate | null>(null);
	readonly everyYear = signal(true);

	readonly label = computed(() => {
		const season = this.value();
		return season ? seasonText(season, (key, params) => this.transloco.translate(key, params)) : '';
	});

	/** The menu opens on the window kept, else empty with Every year on. */
	opened(open: boolean): void {
		if (!open) return;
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

	/** Done keeps a whole window; half of one changes nothing. */
	done(dropdown: NgbDropdown): void {
		const from = this.formatter.format(this.fromDate());
		const to = this.formatter.format(this.toDate());
		if (from && to) this.changed.emit({ from, to, everyYear: this.everyYear() });
		dropdown.close();
	}
}
