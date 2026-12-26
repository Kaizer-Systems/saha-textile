import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, effect, inject, input, output, signal } from '@angular/core';

import {
	pickedRefused,
	type ProductAction,
	type ProductFieldValue,
	type ProductForm,
	type ProductJob,
	type ProductMonitor,
	type ProductRow,
	type ProductTable,
	type ProductView,
	type Tone,
} from '@saha-textile/release-console-contracts';
import { QueryClient, injectQuery } from '@tanstack/angular-query-experimental';

import { CalendarTiles, isCalendar } from './calendar-tiles';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { type KitBlock, KitBlocks, type KitButton, type KitItem, type Tone as KitTone } from '../kit/blocks';
import { KitDialog } from '../kit/dialog';
import { usePageActions, usePageNote } from '../kit/page-action';
import { Viewport } from '../kit/viewport';
import { when } from '../pages/format-time';
import { CloudWaitView, injectCloudWait } from '../shared/cloud-wait';
import { PIN_LENGTH, PinBoxes } from '../shared/pin-boxes';
import { WhenBox } from '../shared/when-box';

import type { TitleButton } from './screen-page';

/** The kit tone of a product read's tone word (as the approved frames drew them). */
export function productTone(t: Tone | null | undefined): KitTone {
	return t === 'ok' ? 'g' : t === 'red' ? 'r' : t === 'amber' ? 'a' : 'c';
}

/**
 * A table's rows as the honeycomb its read asks for (Processes, frames d-74 and d-75): a hexagon a row, named by its
 * label cell without the stack's prefix (14 characters), coloured by its value cell as a percent; none when it asks for
 * none or has no rows.
 */
export function productHex(t: ProductTable): Extract<KitItem, { k: 'hex' }>[] {
	const h = t.hex;
	if (!h || !t.rows.length) return [];
	const value = t.columns.find((c) => c.key === h.value)?.label ?? h.value;
	return [
		{
			k: 'hex',
			groups: [
				{
					name: h.group,
					cells: t.rows.map((r) => {
						const label = String(r.cells[h.label] ?? r.name);
						const cell = r.cells[h.value];
						// A cell with no figure ("—") is drawn as nothing read, never as 0.
						const v = typeof cell === 'number' ? cell : Number.NaN;
						const pct = Number.isFinite(v) ? Math.max(0, Math.min(100, Math.round(v))) : null;
						return {
							label: label.replace(/^saha-textile-/, '').slice(0, 14),
							value: pct,
							title: `${label} · ${value} ${String(r.cells[h.value] ?? '—')}`,
						};
					}),
				},
			],
		},
	];
}

/** Tiles, notes, facts, tables, links and buttons: every read tab of a product screen. */
@Component({
	selector: 'rc-product-view',
	imports: [KitBlocks, CalendarTiles],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@let p = parts();
		<rc-k-blocks [blocks]="p.lead" />
		@if (p.calendar; as c) {
			<rc-calendar-tiles [table]="c" />
		}
		@if (p.rest.length) {
			<rc-k-blocks [blocks]="p.rest" />
		}
	`,
})
export class ProductViewPart {
	private readonly vp = inject(Viewport);
	readonly view = input.required<ProductView>();
	readonly noun = input('');
	readonly selected = input<string | null>(null);
	/** The screen's actions and links: the frames draw a card's buttons in a row at its end. */
	readonly buttons = input<KitButton[]>([]);
	readonly act = output<ProductAction>();
	readonly open = output<ProductRow>();

	protected readonly blocks = computed<KitBlock[]>(() => {
		const v = this.view();
		const buttons = this.buttons();
		const out: KitBlock[] = v.stats.map((st) => ({ k: 'stat', label: st.label, value: st.value, sub: st.sub }));
		for (const n of v.notes) out.push({ k: 'banner', tone: productTone(n.tone), t: n.text });
		const chips = v.head?.status ? [{ t: v.head.status, tone: productTone(v.head.tone) }] : [];
		const tables = v.tables.map((t) => this.tableCard(t));
		// The frames draw the heading card only with facts in it; otherwise its status rides on the first table.
		if (v.facts.length || (v.head && !tables.length))
			out.push({
				k: 'card',
				title: v.head ? [this.noun(), v.head.name].filter(Boolean).join(' · ') : '',
				chips,
				items: v.facts.length ? [{ k: 'kv', pairs: v.facts.map((f) => [f[0], f[1]] as [string, string]) }] : [],
			});
		else if (tables[0]) tables[0].chips = chips;
		out.push(...tables);
		if (!buttons.length) return out;
		const card = out.find((b): b is Extract<KitBlock, { k: 'card' }> => b.k === 'card');
		if (card) card.buttons = buttons;
		else out.push({ k: 'card', title: this.noun(), buttons });
		return out;
	});

	/**
	 * Ship › Plan › Release calendar on a desktop: the approved frame's day tiles (d-36) in its month card's place, the
	 * cards before and after it as the kit draws them; the month card's buttons go to the next card. The phone keeps
	 * the kit's list, as its own frame draws it.
	 */
	protected readonly parts = computed(() => {
		const all = this.blocks();
		const calendar = this.vp.phone() ? undefined : this.view().tables.find(isCalendar);
		if (!calendar) return { lead: all, calendar: null, rest: [] as KitBlock[] };
		const at = all.findIndex((b) => b.k === 'card' && b.title === `${calendar.title} · ${calendar.rows.length}`);
		const moved = (all[at] as Extract<KitBlock, { k: 'card' }>).buttons ?? [];
		// Copies, not the blocks themselves: blocks() keeps its answer while only the screen size changes.
		const rest = all.slice(at + 1);
		const next = rest.findIndex((b) => b.k === 'card');
		const card = rest[next] as Extract<KitBlock, { k: 'card' }> | undefined;
		if (card && moved.length) rest[next] = { ...card, buttons: [...(card.buttons ?? []), ...moved] };
		else if (moved.length) rest.push({ k: 'card', title: this.noun(), buttons: moved });
		return { lead: all.slice(0, at), calendar, rest };
	});

	private tableCard(t: ProductTable): Extract<KitBlock, { k: 'card' }> {
		return {
			k: 'card',
			title: `${t.title} · ${t.rows.length}`,
			items: [
				...productHex(t),
				{
					k: 'table',
					head: t.columns.map((c) => c.label),
					empty: t.empty,
					rows: t.rows.map((r, i) => ({
						id: r.id || `row-${i}`,
						sel: !!r.id && r.id === this.selected(),
						cells: t.columns.map((c, n) => ({
							t: String(r.cells[c.key] ?? '—'),
							pill: n === 0 && r.tone ? productTone(r.tone) : undefined,
							// Uptime's 60 beats under the address (round 7 Dec, G-07).
							...(t.beatsUnder === c.key && r.beats ? { beats: r.beats } : {}),
						})),
					})),
					open: t.opens
						? (row) => {
								const r = t.rows.find((x) => x.id && x.id === row.id);
								if (r) this.open.emit(r);
							}
						: undefined,
				},
			],
		};
	}
}

/** The brief's monitor tab: a chart per measure over the chosen range, in the kit's area charts. */
@Component({
	selector: 'rc-product-monitor',
	imports: [KitBlocks],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: '<rc-k-blocks [blocks]="blocks()" />',
})
export class ProductMonitorPart {
	readonly monitor = input.required<ProductMonitor>();
	readonly range = input('24h');
	readonly pickRange = output<string>();
	protected readonly ranges = ['1h', '24h', '7d', '30d'];
	private readonly colours = ['#5ed6ff', '#ffb547', '#5dffa8', '#9b7bff', '#ff4fd8', '#86a7bb'];
	protected readonly spanLabel = computed(() => `Last ${this.range()} · read from the vendor now`);
	protected readonly charts = computed(() =>
		this.monitor().series.map((s, i) => {
			const values = s.points.map((p) => p[1]);
			const fmt = (v: number) => (Math.abs(v) >= 100 ? Math.round(v) : Math.round(v * 10) / 10);
			return {
				name: s.name,
				unit: s.unit,
				values,
				// The index wraps round the list, so it always names a colour.
				colour: this.colours[i % this.colours.length] as string,
				last: values.length ? fmt(values[values.length - 1] as number) : '—',
				min: values.length ? fmt(Math.min(...values)) : '—',
				max: values.length ? fmt(Math.max(...values)) : '—',
				top: values.length ? Math.max(...values) : 0,
				from: s.points[0] ? when(new Date((s.points[0][0] as number) * 1000).toISOString()) : '',
				to: s.points.length
					? when(new Date((s.points[s.points.length - 1]?.[0] as number) * 1000).toISOString())
					: '',
			};
		}),
	);
	/**
	 * The approved Monitor frames draw only the charts: the range rides as chips on the first chart's
	 * heading and the span is the title's small line (a card of its own only while there is no chart).
	 */
	protected readonly blocks = computed<KitBlock[]>(() => {
		const range = this.ranges.map((r) => ({
			t: r,
			tone: r === this.range() ? ('c' as const) : ('m' as const),
			run: () => this.pickRange.emit(r),
		}));
		const charts = this.charts().map((c) => ({
			k: 'card' as const,
			title: c.name,
			chips: [{ t: `now ${c.last}${c.unit} · ${c.min}–${c.max}${c.unit}` }],
			items: [
				{
					k: 'chart' as const,
					series: [{ colour: c.colour, values: c.values }],
					max: c.unit === '%' ? 100 : Math.max(1, c.top * 1.15),
					from: c.from,
					to: c.to,
				},
			],
		}));
		const first = charts[0];
		if (first) first.chips = [...range, ...first.chips];
		return [
			...(first ? [] : [{ k: 'card' as const, title: this.spanLabel(), wide: true, chips: range }]),
			...this.monitor().notes.map((n) => ({ k: 'banner' as const, tone: 'a' as const, t: n.text })),
			...charts,
		];
	});

	constructor() {
		usePageNote(() => this.spanLabel());
	}
}

/** A change being followed: each step as the vendor reports it, on the kit's progress meter. */
@Component({
	selector: 'rc-product-job',
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@let j = job();
		<div [class]="vp.phone() ? 'pcard' : 'card'">
			<div class="ch">
				{{ j.form }} · started {{ started() }}
				<span class="sp"></span>
				<span [class]="'chipg ' + (j.state === 'done' ? 'g' : j.state === 'failed' ? 'r' : 'c')">
					{{ j.state === 'running' ? pct() + '%' : '● ' + j.state }}
				</span>
			</div>
			<div
				class="t"
				style="font-weight: 600"
			>
				{{ j.target }}
			</div>
			<div [class]="j.state === 'failed' ? 'xmeter a' : 'xmeter'">
				<i [style.width.%]="pct()"></i>
			</div>
			<div>
				@for (s of j.steps; track $index) {
					<div class="step">
						<span
							class="n"
							[style]="stepStyle(s.state)"
						>
							{{ s.state === 'done' ? '✓' : s.state === 'failed' ? '!' : $index + 1 }}
						</span>
						<span [class.m]="s.state === 'queued'">
							{{ s.label }}
							@if (s.detail) {
								<br />
								<span
									class="mono m"
									style="font-size: 11.5px"
								>
									{{ s.detail }}
								</span>
							}
						</span>
						<span class="mono m">{{ s.state === 'running' ? 'now' : '' }}</span>
					</div>
				}
			</div>
			<div
				style="font-size: 13px"
				[class]="j.state === 'failed' ? 't tr' : 't m'"
			>
				{{ j.message }}
			</div>
		</div>
	`,
})
export class ProductJobPart {
	protected readonly vp = inject(Viewport);
	readonly job = input.required<ProductJob>();
	/** A step's number box: green when done (the kit's), red when failed, cyan while running, dim queued. */
	protected stepStyle(state: string): string {
		if (state === 'done') return '';
		if (state === 'failed')
			return 'background:rgba(255,79,109,.14);color:var(--r);box-shadow:inset 0 0 0 1px rgba(255,79,109,.4)';
		if (state === 'running')
			return 'background:rgba(94,214,255,.1);color:var(--c);box-shadow:inset 0 0 0 1px rgba(94,214,255,.3)';
		return 'background:rgba(134,167,187,.08);color:var(--m);box-shadow:inset 0 0 0 1px rgba(134,167,187,.25)';
	}
	protected readonly pct = computed(() => {
		const s = this.job().steps;
		return s.length ? Math.round((s.filter((x) => x.state === 'done').length / s.length) * 100) : 0;
	});
	protected readonly started = computed(() => when(this.job().startedAt));
}

/** Every change sent from this screen in this session of the console, newest first, followed live. */
@Component({
	selector: 'rc-product-jobs',
	imports: [ProductJobPart, KitBlocks],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (q.isPending()) {
			<rc-k-blocks [blocks]="reading" />
		}
		@for (j of q.data() ?? []; track j.id) {
			<rc-product-job [job]="j" />
		} @empty {
			@if (q.isSuccess()) {
				<rc-k-blocks [blocks]="nothing" />
			}
		}
	`,
})
export class ProductJobsPart {
	protected readonly reading: KitBlock[] = [
		{ k: 'banner', tone: 'c', t: 'Reading the changes the console is following…' },
	];
	protected readonly nothing: KitBlock[] = [
		{
			k: 'banner',
			tone: 'c',
			t: 'Nothing is being created or changed from this screen right now. Each change sent here shows below, step by step, as the vendor reports it.',
		},
	];
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	readonly screen = input.required<string>();
	protected readonly q = injectQuery(() => ({
		queryKey: ['product-jobs', this.ctx.projectId(), this.ctx.repoId(), this.screen()],
		queryFn: () => this.api.productJobs(this.ctx.projectId() ?? '', this.ctx.repoId() ?? '', this.screen()),
		enabled: !!this.ctx.repoId(),
		refetchInterval: (query: { state: { data?: ProductJob[] } }) =>
			(query.state.data ?? []).some((j) => j.state === 'running') ? 2000 : false,
	}));
}

type Values = Record<string, ProductFieldValue | null>;

/**
 * Forms the console on its server cannot send, with why and where (round 7 December brief, part E): they go through
 * the Mac helper. The screen reads the console's mode before anything is pressed, and marks them On the Mac only.
 */
export const MAC_ONLY_FORMS: Readonly<Record<string, { line: string; phone: string }>> = {
	'secrets/write': {
		line: 'On the console’s server this waits for the Mac: the value goes through the Mac helper to gh secret set, and only the Mac has them. Open the console on the Mac to write it.',
		phone: 'The value goes through the Mac helper to gh secret set. Open the console on the Mac to write it.',
	},
};

/** A product form: its fields, its cost, then the PIN (and the typed name for one-way changes). */
@Component({
	selector: 'rc-product-form',
	imports: [NgTemplateOutlet, WhenBox, PinBoxes, ProductJobPart, KitDialog, CloudWaitView],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@let f = form();
		@if (!inPage()) {
			<ng-container [ngTemplateOutlet]="fieldsView" />
			<ng-container [ngTemplateOutlet]="noteLines" />
			<div
				class="row"
				style="justify-content: flex-end"
			>
				<button
					type="button"
					[class]="f.danger ? 'btn d' : 'btn p'"
					[disabled]="!!f.blocked || busy() || picksMissing()"
					(click)="confirming.set(true)"
				>
					{{ f.submit }}
				</button>
			</div>
		} @else if (vp.phone()) {
			<div class="pgh">{{ f.title }}</div>
			<!-- The phone frames draw a form with nothing to fill in as its heading and its button only. -->
			@if (f.fields.length || notes().length) {
				<div class="pcard">
					<ng-container [ngTemplateOutlet]="fieldsView" />
					<ng-container [ngTemplateOutlet]="noteLines" />
				</div>
			}
			@if (macOnly(); as m) {
				<div
					class="pcard"
					style="grid-template-columns: auto minmax(0, 1fr); align-items: start"
				>
					<span class="chipg m">On the Mac only</span>
					<span
						class="t"
						style="font-size: 13.5px"
					>
						{{ m.phone }}
					</span>
				</div>
			}
			<button
				type="button"
				style="justify-content: center"
				[class]="f.danger ? 'btn d' : 'btn p'"
				[disabled]="!!f.blocked || busy() || !!macOnly() || picksMissing()"
				(click)="confirming.set(true)"
			>
				{{ f.submit }}
			</button>
		} @else {
			<div class="card">
				<div class="ch">
					{{ f.title }}
					<span class="sp"></span>
					@if (macOnly()) {
						<span class="chipg m">On the Mac only</span>
					}
				</div>
				<ng-container [ngTemplateOutlet]="fieldsView" />
				<ng-container [ngTemplateOutlet]="noteLines" />
				@if (macOnly(); as m) {
					<div
						class="t m"
						style="font-size: 13px"
					>
						<b class="tc">On the Mac only.</b>
						{{ m.line }}
					</div>
				}
				<div
					class="row"
					style="flex-wrap: wrap"
				>
					<button
						type="button"
						[class]="f.danger ? 'btn d' : 'btn p'"
						[disabled]="!!f.blocked || busy() || !!macOnly() || picksMissing()"
						(click)="confirming.set(true)"
					>
						{{ f.submit }}
					</button>
				</div>
			</div>
		}
		@if (job(); as j) {
			<rc-product-job [job]="j" />
		}
		@if (confirming()) {
			<rc-k-dialog
				[title]="wait.told()?.title ?? f.title"
				[width]="wait.applies() ? 560 : 460"
				(closed)="confirming.set(false)"
			>
				<form
					style="display: contents"
					(submit)="$event.preventDefault(); send()"
				>
					<!-- On the console's server: what changes, then 5 seconds (round 7 Dec, A-D1, A-D2, A-P1). -->
					<rc-cloud-wait [wait]="wait" />
					@if (f.cost) {
						<div class="t ta">{{ f.cost }}</div>
					}
					@if (f.confirmName) {
						<div class="fld">
							<label>Type {{ f.confirmName }}</label>
							<input
								class="in"
								type="text"
								autocomplete="off"
								[attr.aria-label]="'Type ' + f.confirmName + ' to confirm'"
								[value]="typed()"
								(input)="typed.set($any($event.target).value)"
							/>
						</div>
					}
					<div class="fld">
						<label>PIN</label>
						<rc-pin-boxes
							[label]="'Console PIN to ' + f.submit.toLowerCase()"
							[disabled]="busy()"
							(changed)="pin.set($event)"
						/>
						@if (error()) {
							<span class="err">{{ error() }}</span>
						}
					</div>
					<!-- The phone's sheet stacks its buttons full width while a cloud change waits (A-P1). -->
					@if (vp.phone() && wait.applies()) {
						<ng-container [ngTemplateOutlet]="dialogButtons" />
					} @else {
						<div
							class="row"
							style="justify-content: flex-end"
						>
							<ng-container [ngTemplateOutlet]="dialogButtons" />
						</div>
					}
					<ng-template #dialogButtons>
						<button
							type="button"
							class="btn"
							style="justify-content: center"
							(click)="confirming.set(false)"
						>
							Cancel
						</button>
						<button
							type="submit"
							style="justify-content: center"
							[class]="f.danger ? 'btn d' : 'btn p'"
							[disabled]="
								pin().length !== pinLength ||
								busy() ||
								!wait.ready() ||
								(!!f.confirmName && typed().trim() !== f.confirmName)
							"
						>
							{{ busy() ? 'Sending…' : wait.label(f.submit) }}
						</button>
					</ng-template>
				</form>
			</rc-k-dialog>
		}

		<!-- The fields: each a kit field, picker cards as drawn on the approved Droplets frames. -->
		<ng-template #noteLines>
			@for (n of notes(); track $index) {
				<div
					[class]="n.cls"
					style="font-size: 13px"
				>
					{{ n.t }}
				</div>
			}
		</ng-template>
		<ng-template #fieldsView>
			@for (fl of f.fields; track fl.key) {
				@switch (fl.type) {
					@case ('cards') {
						<div class="fld">
							<label>{{ fl.label }}</label>
						</div>
						<div
							style="display: grid; grid-template-columns: repeat(auto-fill, minmax(170px, 1fr)); gap: 10px"
						>
							@for (o of fl.options; track o.value) {
								@let on = values()[fl.key] === o.value;
								<button
									type="button"
									[attr.aria-pressed]="on"
									[style]="pickStyle(on)"
									(click)="set(fl.key, o.value)"
								>
									<b style="font: 600 13.5px var(--f-body)">{{ o.label }}</b>
									@if (o.sub) {
										<span
											class="mono m"
											style="font-size: 11px"
										>
											{{ o.sub }}
										</span>
									}
									@if (on) {
										<span
											class="chipg c"
											style="justify-self: start"
										>
											● selected
										</span>
									}
								</button>
							}
						</div>
					}
					@case ('toggle') {
						@let on = values()[fl.key] === true;
						<div
							class="row"
							role="switch"
							tabindex="0"
							[attr.aria-checked]="on"
							(click)="set(fl.key, !on)"
							(keydown.enter)="set(fl.key, !on)"
						>
							<span [class]="on ? 'chipg c' : 'chipg m'">{{ on ? 'on' : 'off' }}</span>
							<span class="t">{{ fl.label }}</span>
						</div>
					}
					@case ('multi') {
						<div class="fld">
							<label>{{ fl.label }}</label>
							<div
								class="row"
								style="flex-wrap: wrap"
							>
								@for (o of fl.options; track o.value) {
									<span
										role="checkbox"
										tabindex="0"
										[class]="has(fl.key, o.value) ? 'chipg c' : 'chipg m'"
										[attr.aria-checked]="has(fl.key, o.value)"
										(click)="flip(fl.key, o.value)"
										(keydown.enter)="flip(fl.key, o.value)"
									>
										{{ o.label }}
									</span>
								} @empty {
									<span class="t m">none to choose from</span>
								}
							</div>
						</div>
					}
					@case ('select') {
						<div class="fld">
							<label>{{ fl.label }}</label>
							<select
								class="in"
								[attr.aria-label]="fl.label"
								[disabled]="fl.readOnly"
								(change)="set(fl.key, $any($event.target).value)"
							>
								@for (o of fl.options; track o.value) {
									<option
										[value]="o.value"
										[selected]="values()[fl.key] === o.value"
									>
										{{ o.label }}{{ o.sub ? ' — ' + o.sub : '' }}
									</option>
								}
							</select>
						</div>
					}
					@case ('secret') {
						<div class="fld">
							<label>{{ fl.label }}</label>
							<input
								class="in"
								type="password"
								autocomplete="off"
								spellcheck="false"
								[attr.aria-label]="fl.label"
								[value]="values()[fl.key] ?? ''"
								(input)="set(fl.key, $any($event.target).value)"
							/>
						</div>
					}
					@case ('textarea') {
						<div class="fld">
							<label>{{ fl.label }}</label>
							<textarea
								class="in"
								rows="4"
								[attr.aria-label]="fl.label"
								[value]="values()[fl.key] ?? ''"
								(input)="set(fl.key, $any($event.target).value)"
							></textarea>
						</div>
					}
					@case ('times') {
						<rc-when-box
							[boxId]="'rc-when-' + fl.key"
							[picks]="picksOf(fl.key)"
							[first]="fl.calendar?.first ?? null"
							[label]="fl.label"
							[last]="fl.calendar?.last ?? null"
							kind="times"
							[required]="fl.required"
							[today]="fl.calendar?.today ?? null"
							placeholder="pick the start and the end"
							(picked)="set(fl.key, $event)"
						/>
					}
					@default {
						<div class="fld">
							<label>{{ fl.label }}</label>
							<input
								class="in"
								[type]="fl.type === 'number' ? 'number' : 'text'"
								[attr.aria-label]="fl.label"
								[attr.min]="fl.min"
								[attr.max]="fl.max"
								[readOnly]="fl.readOnly"
								[value]="values()[fl.key] ?? ''"
								(input)="
									set(
										fl.key,
										fl.type === 'number' ? +$any($event.target).value : $any($event.target).value
									)
								"
							/>
						</div>
					}
				}
				@if (fl.help) {
					<div
						class="t m"
						style="font-size: 13px"
					>
						{{ fl.help }}
					</div>
				}
			}
		</ng-template>
	`,
})
export class ProductFormPart {
	protected readonly vp = inject(Viewport);
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	private readonly queries = inject(QueryClient);
	readonly screen = input.required<string>();
	readonly form = input.required<ProductForm>();
	readonly id = input<string | null>(null);
	readonly sent = output<ProductJob>();
	/** On the screen itself its button also sits by the title (approved frames); not inside a dialog. */
	readonly inPage = input(true);
	protected readonly pinLength = PIN_LENGTH;
	/** What the form says beside its fields: why it cannot be sent yet, what it costs, and its notes. */
	protected readonly notes = computed<{ t: string; cls: string }[]>(() => {
		const f = this.form();
		// The approved frames write a form's notes inside its card, before its buttons (a status colour where one applies).
		const cls = (tone: KitTone) => (tone === 'c' ? 't m' : `t t${tone}`);
		return [
			...(f.blocked ? [{ t: f.blocked, cls: cls('a') }] : []),
			...(f.cost ? [{ t: `Costs money: ${f.cost}`, cls: cls('a') }] : []),
			...f.notes.map((n) => ({ t: n.text, cls: cls(productTone(n.tone ?? null)) })),
		];
	});
	/** A picker card: the chosen one lit with the gradient edge, as in the approved create steps. */
	protected pickStyle(on: boolean): string {
		return `padding:12px 14px;border-radius:13px;text-align:left;border:1px solid ${on ? 'var(--c)' : 'var(--ln)'};background:${on ? 'linear-gradient(135deg,rgba(94,214,255,.18),rgba(155,123,255,.12))' : 'rgba(255,255,255,.025)'};${on ? 'box-shadow:0 0 22px -8px var(--c);' : ''}display:grid;gap:4px`;
	}
	protected readonly values = signal<Values>({});
	protected readonly confirming = signal(false);
	/** The console's mode, read before anything is pressed (part E). */
	private readonly mode = injectQuery(() => ({
		queryKey: ['console-mode'],
		queryFn: () => this.api.consoleMode(),
		retry: false,
		staleTime: 60_000,
	}));
	/** On the console's server, a form that needs the Mac helper: why and where, else null. */
	protected readonly macOnly = computed(() =>
		this.mode.data()?.mode === 'server' ? (MAC_ONLY_FORMS[`${this.screen()}/${this.form().key}`] ?? null) : null,
	);
	/** The values the form sends: what is filled in. */
	private readonly sentValues = computed(
		() =>
			Object.fromEntries(Object.entries(this.values()).filter(([, v]) => v !== null)) as Record<
				string,
				ProductFieldValue
			>,
	);
	/** On the console's server, the open dialog's change shows what it changes and waits 5 s (part A). */
	protected readonly wait = injectCloudWait(() =>
		this.confirming()
			? {
					method: 'POST',
					path: `/api/projects/${this.ctx.projectId() ?? ''}/repos/${this.ctx.repoId() ?? ''}/products/${this.screen()}/form/${this.form().key}`,
					body: { id: this.id(), values: this.sentValues() },
				}
			: null,
	);
	protected readonly typed = signal('');
	protected readonly pin = signal('');
	protected readonly busy = signal(false);
	protected readonly error = signal('');
	protected readonly jobId = signal<string | null>(null);
	private readonly jobs = injectQuery(() => ({
		queryKey: ['product-jobs', this.ctx.projectId(), this.ctx.repoId(), this.screen()],
		queryFn: () => this.api.productJobs(this.ctx.projectId() ?? '', this.ctx.repoId() ?? '', this.screen()),
		enabled: !!this.jobId(),
		refetchInterval: (query: { state: { data?: ProductJob[] } }) =>
			(query.state.data ?? []).some((j) => j.state === 'running') ? 2000 : false,
	}));
	protected readonly job = computed(() => this.jobs.data()?.find((j) => j.id === this.jobId()) ?? null);

	constructor() {
		usePageActions(() => {
			const f = this.form();
			if (!this.inPage()) return [];
			const button: TitleButton = {
				t: f.submit,
				primary: !f.danger,
				tone: f.danger ? ('d' as const) : undefined,
				disabled: !!f.blocked || this.busy() || !!this.macOnly() || this.picksMissing(),
				run: () => this.confirming.set(true),
			};
			// E-D1: the title row's grey chip before the dimmed button.
			if (this.macOnly()) button.mark = 'On the Mac only';
			return [button];
		});
		effect(() => {
			const f = this.form();
			this.values.set(Object.fromEntries(f.fields.map((x) => [x.key, x.value])));
			this.typed.set('');
			this.error.set('');
		});
		// The vendor's lists change once a followed change finishes; read them again.
		effect(() => {
			const j = this.job();
			if (j && j.state !== 'running')
				void this.queries.invalidateQueries({
					queryKey: ['product', this.ctx.projectId(), this.ctx.repoId(), this.screen()],
				});
		});
	}

	protected set(key: string, v: ProductFieldValue): void {
		this.values.set({ ...this.values(), [key]: v });
	}
	/** The start and the end picked for a `times` field. */
	protected picksOf(key: string): string[] {
		const cur = this.values()[key];
		return Array.isArray(cur) ? cur : [];
	}
	/** A calendar's field that can't be sent as it stands: nothing picked where a day is needed, or a day outside its limits. */
	protected readonly picksMissing = computed(() =>
		this.form().fields.some((fl) => {
			if (fl.type !== 'times') return false;
			const picks = this.picksOf(fl.key);
			const limits = { first: fl.calendar?.first ?? null, last: fl.calendar?.last ?? null };
			return picks.length ? picks.length !== 2 || pickedRefused(picks, limits) !== null : fl.required;
		}),
	);
	protected has(key: string, v: string): boolean {
		const cur = this.values()[key];
		return Array.isArray(cur) && cur.includes(v);
	}
	protected flip(key: string, v: string): void {
		const cur = this.values()[key];
		const list = Array.isArray(cur) ? cur : [];
		this.set(key, list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
	}

	protected async send(): Promise<void> {
		this.busy.set(true);
		this.error.set('');
		try {
			const values = this.sentValues();
			const job = await this.api.sendProductForm(
				this.ctx.projectId() ?? '',
				this.ctx.repoId() ?? '',
				this.screen(),
				this.form().key,
				{
					pin: this.pin(),
					confirm: this.typed(),
					id: this.id(),
					values,
				},
			);
			this.jobId.set(job.id);
			this.queries.setQueryData(
				['product-jobs', this.ctx.projectId(), this.ctx.repoId(), this.screen()],
				(old: ProductJob[] | undefined) => [job, ...(old ?? []).filter((x) => x.id !== job.id)],
			);
			void this.queries.invalidateQueries({
				queryKey: ['product', this.ctx.projectId(), this.ctx.repoId(), this.screen()],
			});
			// A secret is sent once and never kept here.
			const secrets = this.form()
				.fields.filter((f) => f.type === 'secret')
				.map((f) => f.key);
			if (secrets.length)
				this.values.set({ ...this.values(), ...Object.fromEntries(secrets.map((k) => [k, ''])) });
			this.confirming.set(false);
			this.sent.emit(job);
		} catch (err) {
			this.error.set(err instanceof Error ? err.message : 'The console API did not answer.');
		} finally {
			this.busy.set(false);
		}
	}
}
