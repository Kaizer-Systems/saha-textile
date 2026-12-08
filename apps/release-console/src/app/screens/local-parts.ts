import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';

import { injectQuery } from '@tanstack/angular-query-experimental';

import { formatBytes } from './format';
import { TroubleSteps } from './trouble';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { ConsoleState } from '../data/console-state';
import { type KitBlock, KitBlocks, type Tone } from '../kit/blocks';
import { Loading } from '../shared/loading';

/** “1.2 MB/s” for a byte rate; “—” when unknown. */
export function formatRate(bytesPerSecond: number | null | undefined): string {
	if (bytesPerSecond === null || bytesPerSecond === undefined || !Number.isFinite(bytesPerSecond)) return '—';
	return `${formatBytes(Math.round(bytesPerSecond))}/s`;
}

/** Percent of `part` in `whole`, rounded; 0 when unknown. */
export function percent(part: number | null | undefined, whole: number | null | undefined): number {
	if (!part || !whole) return 0;
	return Math.max(0, Math.min(100, Math.round((part / whole) * 100)));
}

/** The kit's colours by tone, as the approved pictures draw lines and rings (redesign.html `COL`). */
export const KIT_COLOUR: Record<Tone, string> = {
	c: '#5ed6ff',
	g: '#5dffa8',
	a: '#ffb547',
	r: '#ff4f6d',
	v: '#9b7bff',
	m: '#86a7bb',
};

/** A load level's tone as the approved frames ring it: cyan, amber from 85 %, red from 95 %. */
export const levelTone = (pct: number): Tone => (pct >= 95 ? 'r' : pct >= 85 ? 'a' : 'c');

/**
 * The approved frames' ring (D2 `ring()`, drawn big as the generator's `RING`): a glowing arc over
 * a faint track, the figure inside, its name under it.
 */
@Component({
	selector: 'rc-ring',
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		<div style="display: grid; justify-items: center; gap: 6px">
			<span class="xring big-ring">
				<svg
					width="48"
					height="48"
					viewBox="0 0 48 48"
					aria-hidden="true"
				>
					<circle
						cx="24"
						cy="24"
						r="19"
						fill="none"
						stroke="rgba(94,214,255,.12)"
						stroke-width="5"
					/>
					<circle
						cx="24"
						cy="24"
						r="19"
						fill="none"
						stroke-width="5"
						stroke-linecap="round"
						transform="rotate(-90 24 24)"
						[attr.stroke]="colour()"
						[attr.stroke-dasharray]="dash()"
						[style.filter]="'drop-shadow(0 0 4px ' + colour() + ')'"
					/>
					<text
						x="24"
						y="25"
						text-anchor="middle"
						font-family="IBM Plex Mono, monospace"
						font-size="11"
						font-weight="600"
						fill="#e2f6ff"
					>
						{{ text() || value() + '%' }}
					</text>
					<text
						x="24"
						y="34"
						text-anchor="middle"
						font-family="IBM Plex Mono, monospace"
						font-size="6.5"
						fill="#86a7bb"
					>
						{{ inner() }}
					</text>
				</svg>
			</span>
			<span class="lbl">{{ label() }}</span>
		</div>
	`,
})
export class Ring {
	/** How full, 0 to 100. */
	readonly value = input(0, { transform: (v: number) => Math.max(0, Math.min(100, Math.round(v))) });
	readonly label = input('');
	/** The arc's tone; by default the load level's. */
	readonly tone = input<Tone | ''>('');
	/** The words inside instead of the percent. */
	readonly text = input('');
	/** The small word under the figure inside the ring. */
	readonly inner = input('');
	protected readonly colour = computed(() => KIT_COLOUR[this.tone() || levelTone(this.value())]);
	protected readonly dash = computed(() => {
		const c = 2 * Math.PI * 19;
		return `${((c * this.value()) / 100).toFixed(1)} ${c.toFixed(1)}`;
	});
}

/**
 * Shown above every screen that reads this Mac: whether the environment runs here, and whether the
 * Mac helper answers. The screen's own body shows only when both are true.
 */
@Component({
	selector: 'rc-local-gate',
	imports: [Loading, TroubleSteps, KitBlocks],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (!onThisComputer()) {
			<rc-k-blocks [blocks]="elsewhere" />
		} @else if (helper.data(); as h) {
			@if (h.reachable) {
				<ng-content />
			} @else {
				<rc-k-blocks [blocks]="helperDown()" />
				<rc-trouble-steps trouble="helper" />
			}
		} @else if (helper.isError()) {
			<rc-k-blocks [blocks]="apiDown" />
		} @else {
			<rc-loading what="Asking the Mac helper…" />
		}
	`,
})
export class LocalGate {
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	private readonly state = inject(ConsoleState);
	protected readonly onThisComputer = computed(() => {
		const env = this.ctx.environments().find((e) => e.name === this.state.environment());
		return !env || env.cloudId === null;
	});
	protected readonly helper = injectQuery(() => ({
		queryKey: ['helper'],
		queryFn: () => this.api.helper(),
		refetchInterval: 10_000,
	}));
	protected readonly elsewhere: KitBlock[] = [
		{
			k: 'banner',
			tone: 'a',
			t: "No server is linked for this environment. Its figures appear here once the console's agent runs on its server. Choose an environment that runs on this computer to see this Mac.",
		},
	];
	protected readonly apiDown: KitBlock[] = [{ k: 'banner', tone: 'r', t: 'The console API is not answering.' }];
	protected readonly helperDown = computed<KitBlock[]>(() => [
		{
			k: 'banner',
			tone: 'a',
			t: `The Mac helper is not answering. ${this.helper.data()?.message ?? ''} It runs beside the console and reads this Mac and Docker for it.`,
		},
	]);
}
