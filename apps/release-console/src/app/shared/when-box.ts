import { NgTemplateOutlet } from '@angular/common';
import {
	ChangeDetectionStrategy,
	Component,
	computed,
	DestroyRef,
	effect,
	ElementRef,
	inject,
	input,
	output,
	signal,
	viewChild,
} from '@angular/core';

import { type Picked, pickedParts, pickedRefused, pickedWords } from '@saha-textile/release-console-contracts';

import { type FloatingPlace, floatingPlace } from './branch-picker';
import { Calendar } from './calendar';
import { DAY_END, TimeList } from './time-list';
import { KitDialog } from '../kit/dialog';
import { KitIconDirective } from '../kit/ic';
import { Viewport } from '../kit/viewport';

/** What a field takes: one day, a first and a last day, or a start and an end with their times. */
export type WhenKind = 'day' | 'days' | 'times';

/** The panel's size on a desktop. */
const SIZE: Record<WhenKind, { width: number; height: number }> = {
	day: { width: 312, height: 396 },
	days: { width: 590, height: 420 },
	times: { width: 590, height: 452 },
};
const OPENING_KEYS = new Set(['ArrowDown', 'Enter', ' ']);
const DAY_START = '00:00';

/**
 * The console's field for a day, for a first and a last day, and for a start and an end with their times (the developer,
 * 26 Dec 2026): a kit field that opens the console's own calendar, with the time lists beside it where times are wanted.
 *
 * Nothing is typed: the field only shows what was picked. The value lives in the page that holds the field and is never
 * read back from the HTML, so changing the page by hand changes nothing that is sent. The first and the last day that
 * can be picked come from the console's API, by India's day; until they are read nothing can be picked. The page asks
 * `pickedRefused` before it sends, and the API asks it again.
 *
 * On a desktop the panel floats at the field in the browser's top layer, as the branch picker's list does; on a phone and
 * a tablet it is the kit's bottom sheet.
 */
@Component({
	selector: 'rc-when-box',
	imports: [Calendar, KitDialog, KitIconDirective, NgTemplateOutlet, TimeList],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: {
		'[style.flex]': "vp.phone() ? '1 1 100%' : null",
		'(keydown.escape)': 'escaped($event)',
		'(document:pointerdown)': 'outside($event)',
	},
	template: `
		<div class="fld">
			<label [attr.for]="boxId()">{{ label() }}</label>
			<div
				class="row"
				style="gap: 8px"
			>
				<!-- A text area only so that a range can stand on two lines on a phone; nothing is ever typed into it. -->
				<textarea
					#box
					class="in"
					readonly
					aria-haspopup="dialog"
					style="flex: 1; min-width: 0; min-height: 0; cursor: pointer; resize: none; overflow: hidden"
					[style.min-width.px]="vp.phone() ? 0 : fieldWidth()"
					[id]="boxId()"
					[class.e]="!!refused()"
					[class.f]="open()"
					[attr.aria-expanded]="open()"
					[attr.aria-invalid]="refused() ? true : null"
					[placeholder]="placeholder()"
					[rows]="lines()"
					[value]="text()"
					(click)="show()"
					(keydown)="key($event)"
				></textarea>
				@if (picks().length && !required()) {
					<button
						type="button"
						class="btn"
						data-tip="Clear"
						[attr.aria-label]="'Clear ' + label()"
						(click)="picked.emit([])"
					>
						<i
							class="ic s"
							rcIc="tabler/x"
						></i>
					</button>
				}
				<button
					type="button"
					class="btn"
					data-tip="Open the calendar"
					[attr.aria-label]="'Open the calendar: ' + label()"
					(click)="open() ? close() : show()"
				>
					<i
						class="ic s"
						rcIc="tabler/calendar"
					></i>
				</button>
			</div>
			@if (refused(); as why) {
				<span class="err">{{ why }}</span>
			}
		</div>
		<ng-template #parts>
			<div
				aria-live="polite"
				[class]="told() ? 't ta' : 't m'"
				style="font-size: 12px; min-height: 18px"
			>
				{{ told() || line() }}
			</div>
			@if (today(); as now) {
				<div class="rc-when">
					<rc-calendar
						#calendar
						[days]="chosen()"
						[limits]="{ first: first(), last: last() }"
						[months]="kind() === 'days' && !vp.phone() ? 2 : 1"
						[today]="now"
						(picked)="pick($event)"
						(told)="told.set($event)"
					/>
					@if (kind() === 'times') {
						<rc-time-list
							label="From"
							[id]="boxId() + '-from'"
							[value]="fromTime()"
							(picked)="fromTime.set($event)"
						/>
						<rc-time-list
							label="To"
							[ends]="true"
							[id]="boxId() + '-to'"
							[value]="toTime()"
							(picked)="toTime.set($event)"
						/>
					}
				</div>
				@if (kind() === 'times') {
					<div
						class="row"
						style="justify-content: flex-end; gap: 10px"
					>
						<span
							style="font-size: 12px; flex: 1"
							[class]="draftRefused() && draft().length === 2 ? 't tr' : 't m'"
						>
							{{ draftWords() }}
						</span>
						<button
							type="button"
							class="btn p"
							[disabled]="!!draftRefused()"
							(click)="take(draft())"
						>
							Set
						</button>
					</div>
				}
			}
		</ng-template>
		@if (open()) {
			@if (vp.phone()) {
				<rc-k-dialog
					[title]="label()"
					(closed)="close()"
				>
					<ng-container [ngTemplateOutlet]="parts" />
				</rc-k-dialog>
			} @else {
				<div
					#panel
					popover="manual"
					class="xpal"
					role="dialog"
					style="position: fixed; inset: auto; margin: 0; padding: 14px 16px; color: inherit; overflow-y: auto"
					[attr.aria-label]="label()"
					[style.top]="side(place().top)"
					[style.bottom]="side(place().bottom)"
					[style.left.px]="place().left"
					[style.width.px]="place().width"
					[style.max-height.px]="place().maxHeight"
				>
					<ng-container [ngTemplateOutlet]="parts" />
				</div>
			}
		}
	`,
})
export class WhenBox {
	protected readonly vp = inject(Viewport);
	private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
	readonly boxId = input.required<string>();
	readonly label = input.required<string>();
	readonly placeholder = input('pick a day');
	readonly kind = input<WhenKind>('day');
	/** What was picked: a day, or a first and a last; empty for nothing. A range left open at its end holds its start alone. */
	readonly picks = input<readonly Picked[]>([]);
	/** A range of days may hold its first day alone ("from 2 Dec 2026"). */
	readonly openEnd = input(false);
	readonly required = input(false);
	/** Today in India by the console's API; null until it is read, and nothing can be picked before. */
	readonly today = input.required<string | null>();
	readonly first = input<string | null>(null);
	readonly last = input<string | null>(null);
	/** One day, a first and a last, or nothing when the field was cleared. */
	readonly picked = output<Picked[]>();

	protected readonly open = signal(false);
	/** The days pressed since the panel opened; null while they are still the field's own. */
	private readonly pressed = signal<readonly string[] | null>(null);
	protected readonly fromTime = signal(DAY_START);
	protected readonly toTime = signal(DAY_END);
	/** Why a grey day can't be chosen, once it was pressed. */
	protected readonly told = signal('');
	private readonly box = viewChild.required<ElementRef<HTMLTextAreaElement>>('box');
	private readonly panel = viewChild<ElementRef<HTMLElement>>('panel');
	private readonly calendar = viewChild<Calendar>('calendar');
	/** Opened from the keyboard: it goes into the calendar once that is drawn. */
	private entering = false;

	protected readonly fieldWidth = computed(() => ({ day: 170, days: 290, times: 330 })[this.kind()]);
	protected readonly chosen = computed(() => this.pressed() ?? this.picks().map((one) => pickedParts(one).day));
	protected readonly text = computed(() => {
		const [from, to] = this.picks();
		if (!from) return '';
		if (this.kind() === 'day') return pickedWords(from);
		const between = this.lines() > 1 ? '\n' : ' ';
		return to ? `${pickedWords(from)}${between}to ${pickedWords(to)}` : `from ${pickedWords(from)}`;
	});
	/** A whole range takes two lines on a phone, so that nothing of it is cut off. */
	protected readonly lines = computed(() => (this.vp.phone() && this.picks().length > 1 ? 2 : 1));
	private readonly limits = computed(() => ({ first: this.first(), last: this.last() }));
	/** Why what the field holds can't be sent, by the same limits as the calendar's; null when it can. */
	readonly refused = computed(() => {
		const picks = this.picks();
		if (this.kind() !== 'day' && picks.length === 1 && !this.openEnd()) return 'Pick the last day too.';
		return pickedRefused(picks, this.limits());
	});
	/** Above the calendar: what to pick, and which days there are. */
	protected readonly line = computed(() => {
		if (!this.today()) return 'Reading today’s date from the console…';
		const [from, to] = this.pressed() ?? [];
		const what =
			this.kind() === 'day'
				? 'Pick a day'
				: from && !to
					? `From ${pickedWords(from)}: now the last day${this.openEnd() ? ', or close to leave it open' : ''}`
					: 'Pick the first day, then the last';
		const { first, last } = this.limits();
		const limits = [first ? `from ${pickedWords(first)}` : '', last ? `up to ${pickedWords(last)}` : ''];
		return [what, limits.filter(Boolean).join(' ')].filter(Boolean).join(' · ');
	});
	/** With times: the start and the end as they stand in the panel. */
	protected readonly draft = computed((): Picked[] => {
		const [from, to] = this.chosen();
		return from && to ? [`${from}T${this.fromTime()}`, `${to}T${this.toTime()}`] : [];
	});
	protected readonly draftRefused = computed(() =>
		this.draft().length ? pickedRefused(this.draft(), this.limits()) : 'Pick the first and the last day.',
	);
	protected readonly draftWords = computed(() => {
		const [from, to] = this.draft();
		return this.draftRefused() ?? `${pickedWords(from as string)} to ${pickedWords(to as string)}, India time`;
	});

	/** Where the panel floats on a desktop: under the field, or above it when there is no room below. */
	protected readonly place = signal<FloatingPlace>({ top: null, bottom: null, left: 0, width: 320, maxHeight: 400 });

	constructor() {
		let frame = 0;
		effect(() => {
			const el = this.panel()?.nativeElement;
			if (!el) return;
			el.showPopover();
			const tick = () => {
				if (!this.open()) return;
				this.measure();
				frame = requestAnimationFrame(tick);
			};
			frame = requestAnimationFrame(tick);
		});
		effect(() => {
			const calendar = this.calendar();
			if (!calendar || !this.entering) return;
			this.entering = false;
			queueMicrotask(() => calendar.focus());
		});
		inject(DestroyRef).onDestroy(() => cancelAnimationFrame(frame));
	}

	/** `auto` where the panel hangs from its other side: the browser's own style for a popover would say 0 there. */
	protected side(px: number | null): string {
		return px === null ? 'auto' : `${px}px`;
	}

	private measure(): void {
		const rect = this.box().nativeElement.getBoundingClientRect();
		this.place.set(floatingPlace(rect, window.innerWidth, window.innerHeight, SIZE[this.kind()]));
	}

	protected show(): void {
		const [from, to] = this.picks().map((one) => pickedParts(one).time);
		this.fromTime.set(from || DAY_START);
		this.toTime.set(to || DAY_END);
		this.pressed.set(null);
		this.told.set('');
		this.measure();
		this.open.set(true);
	}

	/** Closing with only the first day of a range pressed keeps it where a range may stay open, and drops it elsewhere. */
	protected close(): void {
		const pressed = this.pressed();
		this.open.set(false);
		if (this.openEnd() && pressed?.length === 1) this.picked.emit([...pressed]);
	}

	protected take(picks: readonly Picked[]): void {
		this.open.set(false);
		this.picked.emit([...picks]);
		this.box().nativeElement.focus();
	}

	/** A day pressed: the only one, a range's first, or its last. An earlier day than the first starts the range again. */
	protected pick(day: string): void {
		this.told.set('');
		const before = this.pressed();
		const from = before?.length === 1 ? (before[0] as string) : null;
		if (this.kind() === 'day') this.take([day]);
		else if (!from || day < from) this.pressed.set([day]);
		else if (this.kind() === 'days') this.take([from, day]);
		else this.pressed.set([from, day]);
	}

	protected key(e: KeyboardEvent): void {
		if (!OPENING_KEYS.has(e.key)) return;
		e.preventDefault();
		this.entering = true;
		this.show();
	}

	/** Escape closes the panel alone, not the dialog its form may stand in. */
	protected escaped(e: Event): void {
		if (!this.open()) return;
		e.stopPropagation();
		this.close();
		this.box().nativeElement.focus();
	}

	/** A press beside the floating panel closes it; the phone's sheet closes itself. */
	protected outside(e: Event): void {
		if (this.open() && !this.vp.phone() && !this.host.nativeElement.contains(e.target as Node)) this.close();
	}
}
