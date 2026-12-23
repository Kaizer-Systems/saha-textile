import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import { type DeployWave } from '@saha-textile/release-console-contracts';

/** One wave's line, as P9 draws it: its mark, dot and words, in the wave's tone. */
export interface WaveRow {
	key: number;
	/** ✓ done, ◐ under way, ○ to come, ✗ failed. */
	mark: string;
	/** The time cell's class: `tc` under way, `tr` failed, none otherwise (P9). */
	time: string;
	/** The words' class: `tc` under way, `tm` to come, `tr` failed, none done. */
	tone: string;
	/** The dot's class: `xdot` (done), `xdot xpulse` (under way, cyan), `xdot m`, `xdot r`. */
	dot: string;
	/** P9's words: "3 · apps · api-2 starting". */
	words: string;
}

/** A wave's line: its number and words, then the server under way or the one that failed. */
export function waveRow(w: DeployWave): WaveRow {
	const base = `${w.number} · ${w.words}`;
	// The server under way (none between one server's end and the next one's start), or the one that failed.
	const now = w.servers.find((s) => s.state === 'now')?.name;
	const failed = w.servers.find((s) => s.state === 'failed')?.name;
	if (w.state === 'now')
		return {
			key: w.number,
			mark: '◐',
			time: 'tc',
			tone: 'tc',
			dot: 'xdot xpulse',
			words: now ? `${base} · ${now} starting` : base,
		};
	// With no server known (the wave read from the job's steps), the wave's own line: "3 · apps failed".
	if (w.state === 'failed')
		return {
			key: w.number,
			mark: '✗',
			time: 'tr',
			tone: 'tr',
			dot: 'xdot r',
			words: failed ? `${base} · ${failed} failed` : `${base} failed`,
		};
	if (w.state === 'todo') return { key: w.number, mark: '○', time: '', tone: 'tm', dot: 'xdot m', words: base };
	return { key: w.number, mark: '✓', time: '', tone: '', dot: 'xdot', words: base };
}

/**
 * How far the waves have come, in whole percent: each wave its share of the bar, filled by its servers that finished
 * (from the log), or whole when done and half while under way (from the job's steps, before the log names servers).
 */
export function wavePercent(waves: readonly DeployWave[]): number {
	const part = (w: DeployWave) =>
		w.servers.length
			? w.servers.filter((s) => s.state === 'done').length / w.servers.length
			: w.state === 'done'
				? 1
				: w.state === 'now'
					? 0.5
					: 0;
	return waves.length ? Math.floor((100 * waves.reduce((sum, w) => sum + part(w), 0)) / waves.length) : 0;
}

/**
 * A layout deploy's waves (Servers Anywhere brief A7: "watch each server's wave tick through"), as the approved phone
 * frame P9 draws its wave card: the heading, a line per wave (✓ done, ◐ under way with its server, ○ to come), and a
 * meter. The same pieces on every screen size. Read from the deploy job's markers (ServerDeployView.waves).
 */
@Component({
	selector: 'rc-deploy-waves',
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (rows().length) {
			<div class="xp">
				<div class="xh">{{ heading() }}</div>
				@for (r of rows(); track r.key) {
					<div class="xev">
						<time [class]="r.time">{{ r.mark }}</time>
						<span
							[class]="r.dot"
							[style.background]="r.mark === '◐' ? 'var(--c)' : null"
						></span>
						<span [class]="r.tone">{{ r.words }}</span>
					</div>
				}
				<div class="xmeter"><i [style.width.%]="percent()"></i></div>
			</div>
		}
	`,
})
export class DeployWaves {
	readonly waves = input<readonly DeployWave[]>([]);
	/** P9's heading: "Staging · live now". */
	readonly heading = input('');
	protected readonly rows = computed(() => this.waves().map(waveRow));
	protected readonly percent = computed(() => wavePercent(this.waves()));
}
