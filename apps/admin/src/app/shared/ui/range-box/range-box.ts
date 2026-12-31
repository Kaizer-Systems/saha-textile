import { Component, computed, inject, input, model, type OnInit, output, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { asDays, type DateNeighbours, dateProblem } from '@saha-textile/core-domain/date-rules';
import { Select2, type Select2UpdateValue } from 'ng-select2-component';

import { dayValue } from '@shared/ui/date-box/date-box-i18n';
import { DateLimits, dayStruct } from '@shared/ui/date-box/date-limits';
import { type PeriodChoice, PeriodPicker, type RangeEnds } from '@shared/ui/period-picker/period-picker';

import type { Say } from '@core/date-rules/date-words';
import type { DateFieldId } from '@saha-textile/contracts';

type OwnLimits = Pick<DateNeighbours, 'first' | 'last'>;

/** The two ends of a range as a form holds them: "" for an end that isn't there. */
export interface RangeDays {
	from: string;
	to: string;
}

/**
 * One box for a from and an until that belong together (r3-range, "One box, as drawn"): the first click is the first day,
 * the second the last. `noEnd` adds the "No end" row. A cross empties the box; a `required` one has it only where the
 * saved first day can't be picked again, since emptying is then the one way to another. Where the two are moments, the
 * time lists stand beside it: until a time is picked, the range counts from its first day's first minute to the end of
 * its last day.
 *
 * Each end keeps its own rule (`DateLimits`, read when the calendar opens), so the calendar greys what can't be the first
 * day, and then what can't be the last. A saved day stays, also an end without a beginning. The form gets both ends at
 * once, as `DateBox` writes one: `changed`, or `[(from)]` and `[(to)]`. A form asks `invalid` before it is sent.
 *
 * No CSS class of its own: the period picker's calendar, the theme's dropdown and the form's own texts.
 */
@Component({
	selector: 'app-range-box',
	templateUrl: './range-box.html',
	imports: [TranslocoModule, PeriodPicker, Select2],
})
export class RangeBox implements OnInit {
	private readonly transloco = inject(TranslocoService);

	/** Which two dates they are, and of which record: what the limits are asked for. */
	readonly fromField = input.required<DateFieldId>();
	readonly toField = input.required<DateFieldId>();
	readonly record = input<string | null>();

	readonly from = model('');
	readonly to = model('');
	/** The two as saved: each may stay, whatever the limits say now. */
	readonly savedFrom = input<string | null>();
	readonly savedTo = input<string | null>();
	/** The form's own limits, each with its reason; the end's can hang on the first day (a season's longest length). */
	readonly fromLimits = input<OwnLimits>({});
	readonly toLimits = input<(from: string) => OwnLimits>(() => ({}));

	/** What the box is ("Valid"): above it, and for a screen reader. A page that says it elsewhere shows none here. */
	readonly label = input.required<string>();
	readonly labelled = input(true);
	readonly labelClass = input('form-label-title');
	readonly boxId = input('');
	readonly required = input(false);
	readonly disabled = input(false);
	/** The first day is as it was saved and can't change (a sale that is running): only the end is picked. */
	readonly fixedStart = input(false);
	/** The range may stay open: it runs until somebody ends it. */
	readonly noEnd = input(false);
	/** A new entry's box starts on the day its calendar opens on, and so does its end where it must have one. */
	readonly filled = input(false);

	/** Both ends at once: a pick never leaves the form with half a range. */
	readonly changed = output<RangeDays>();

	/** Its inputs are set. */
	private readonly placed = signal(false);
	private readonly words = toSignal(this.transloco.selectTranslation());
	private readonly say: Say = (key, params) => {
		this.words();
		return this.transloco.translate(key, params ?? {});
	};

	protected readonly first = new DateLimits(
		{
			field: this.fromField,
			record: this.record,
			value: this.from,
			saved: this.savedFrom,
			limits: this.fromLimits,
			end: this.to,
			filled: this.filled,
			off: this.disabled,
			plainTimes: true,
		},
		this.say,
		(value) => this.put({ from: value, to: this.to() }),
	);
	protected readonly last = new DateLimits(
		{
			field: this.toField,
			record: this.record,
			value: this.to,
			saved: this.savedTo,
			limits: () => this.toLimits()(this.from()),
			start: this.from,
			filled: () => this.filled() && !this.noEnd(),
			off: this.disabled,
			plainTimes: true,
		},
		this.say,
		(value) => this.put({ from: this.from(), to: value }),
	);
	/** They are moments: the time lists stand beside the box. */
	protected readonly timed = computed(() => this.first.kind() === 'moment');

	/* ------------------------------------------------------------ the box */

	/** The days of what is held, for the calendar; none while nothing is. */
	protected readonly days = computed((): RangeDays | null =>
		this.from() || this.to() ? { from: this.from().slice(0, 10), to: this.to().slice(0, 10) } : null,
	);
	/** The end that is refused says why; the first one, since the end is judged by it. */
	protected readonly refusal = computed(() => this.first.refusal() || this.last.refusal());
	protected readonly consequence = computed(() => this.first.consequence() || this.last.consequence());
	/** One of the two can't be used, so the form must not be sent. Nothing is judged before the box knows which they are. */
	readonly invalid = computed(() => this.placed() && !!this.refusal());
	protected readonly look = computed(
		() =>
			`form-control d-flex align-items-center justify-content-between gap-2${this.refusal() ? ' is-invalid' : ''}`,
	);
	protected readonly clearable = computed(
		() => !this.disabled() && !this.fixedStart() && !!this.days() && (!this.required() || this.startStays()),
	);

	/* ------------------------------------------------------------ what the calendar may offer */

	/** What may be the first day, whatever the last one is now: the next click picks that anew. */
	private readonly starts = computed(() => asDays(this.first.beside(this.fromLimits())));
	private readonly startStays = computed(() => {
		if (this.fixedStart()) return true;
		const saved = this.first.savedDay();
		return !!saved && this.from().slice(0, 10) === saved && dateProblem(saved, this.starts()) !== null;
	});
	/** What may be the last day of a range that starts on this one. */
	private endsAfter(from: string) {
		const start = this.timed() ? `${from}T00:00` : from;
		return asDays(this.last.beside({ start, ...this.toLimits()(start) }));
	}
	protected readonly ends = computed((): RangeEnds => {
		const [first, last, starts] = [this.first, this.last, this.starts()];
		const reach = { from: first.reachOf(starts).from, to: last.reachOf(asDays(last.beside({}))).to };
		const unread = first.unread() || last.unread();
		return {
			reading: first.reading() || last.reading(),
			first: (day) => first.reasonOf(day, starts),
			last: (from) => {
				const bounds = this.endsAfter(from);
				return (day) => last.reasonOf(day, bounds);
			},
			line: (from) => {
				const [end, bounds] = from ? [last, this.endsAfter(from)] : [first, starts];
				const instead = unread || end.noneOf(bounds);
				return instead ? { strong: '', rest: instead } : end.lineOf(bounds);
			},
			stays: this.startStays(),
			// Where no day works at all, the last limit lies before the first one.
			reach: dayValue(reach.to) < dayValue(reach.from) ? { ...reach, to: reach.from } : reach,
			opens: dayStruct(first.opensOn()),
		};
	});

	ngOnInit(): void {
		this.placed.set(true);
	}

	/** The calendar opens or shuts: both ends read their limits, and hear when they change. */
	protected turned(open: boolean): void {
		this.first.opened(open);
		this.last.opened(open);
	}

	/* ------------------------------------------------------------ choosing */

	/** Each day keeps the time it had where that still works; the end is judged by the start picked with it. */
	protected picked({ from = '', to = '' }: PeriodChoice): void {
		const start = this.first.withTime(from, this.first.beside(this.fromLimits()));
		const end = to && this.last.withTime(to, this.last.beside({ start, ...this.toLimits()(start) }));
		this.put({ from: start, to: end });
	}

	/** A time of our own list that isn't shut: what the page's list says is not asked. */
	protected pickTime(end: keyof RangeDays, time: Select2UpdateValue): void {
		const row = (end === 'from' ? this.first : this.last).times().find(({ value }) => value === time);
		if (!row || row.disabled) return;
		const held = { from: this.from(), to: this.to() };
		this.put({ ...held, [end]: `${held[end].slice(0, 10)}T${row.value}` });
	}

	protected clear(): void {
		this.put({ from: '', to: '' });
	}

	private put({ from, to }: RangeDays): void {
		if (from === this.from() && to === this.to()) return;
		this.from.set(from);
		this.to.set(to);
		this.changed.emit({ from, to });
		this.first.waitForTurn();
		this.last.waitForTurn();
	}
}
