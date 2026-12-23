import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, DOCUMENT, DestroyRef, inject, input, signal } from '@angular/core';

/** The part of the browser's Screen Wake Lock the console uses: a lock that the browser may let go of by itself. */
export interface WakeSentinel {
	release(): Promise<void>;
	addEventListener(type: 'release', listener: () => void): void;
}
export interface WakeLocks {
	request(type: 'screen'): Promise<WakeSentinel>;
}

/**
 * Watch mode (round-7 brief part D, decision Q3 A): a switch on the screens watched on a release night (Fleet, the Live
 * map, Live deploy) that keeps the screen awake while that screen is open, for this device and this screen only. It
 * ends when the screen is left, when the device locks or hides the page (the browser lets the lock go), or when the
 * browser refuses or has no wake lock; the switch then reads off again. Nothing is stored: each visit starts off.
 */
export class WatchMode {
	readonly on = signal(false);
	private sentinel: WakeSentinel | null = null;
	private asking = false;
	private gone = false;

	constructor(private readonly locks: WakeLocks | null) {}

	/** On asks the browser for the lock; off lets it go. */
	async toggle(): Promise<void> {
		if (this.on()) return this.stop();
		if (this.asking || !this.locks) return;
		this.asking = true;
		try {
			const s = await this.locks.request('screen');
			if (this.gone) {
				void s.release().catch(() => undefined);
				return;
			}
			this.sentinel = s;
			// The browser lets it go when the page hides or the device locks: the switch reads off.
			s.addEventListener('release', () => {
				if (this.sentinel !== s) return;
				this.sentinel = null;
				this.on.set(false);
			});
			this.on.set(true);
		} catch {
			this.on.set(false);
		} finally {
			this.asking = false;
		}
	}

	/** Lets the lock go: the screen sleeps as usual. */
	stop(): void {
		const s = this.sentinel;
		this.sentinel = null;
		this.on.set(false);
		void s?.release().catch(() => undefined);
	}

	/** The screen was left. */
	end(): void {
		this.gone = true;
		this.stop();
	}
}

/** A screen's own Watch mode, ended when the screen goes. */
export function injectWatchMode(): WatchMode {
	const nav = inject(DOCUMENT).defaultView?.navigator as (Navigator & { wakeLock?: WakeLocks }) | undefined;
	const mode = new WatchMode(nav?.wakeLock ?? null);
	inject(DestroyRef).onDestroy(() => mode.end());
	return mode;
}

/**
 * The Watch mode switch as D-D1 (desktop, beside the time range) and D-P2 (phone, under the environment switch, with
 * "screen stays awake") draw it: a chip that glows with the kit's selected-segment glow while on.
 */
@Component({
	selector: 'rc-fleet-watch',
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (phone()) {
			<div
				class="row"
				style="justify-content: space-between; align-items: center"
			>
				<ng-container *ngTemplateOutlet="chip" />
				<span class="xm tm">{{ mode().on() ? 'screen stays awake' : '' }}</span>
			</div>
		} @else {
			<ng-container *ngTemplateOutlet="chip" />
		}
		<ng-template #chip>
			<span
				role="switch"
				tabindex="0"
				style="cursor: pointer"
				[class]="mode().on() ? 'chipg c' : 'chipg m'"
				[style.box-shadow]="mode().on() ? '0 0 16px -4px var(--c)' : null"
				[attr.aria-checked]="mode().on()"
				(click)="mode().toggle()"
				(keydown.enter)="mode().toggle()"
				(keydown.space)="$event.preventDefault(); mode().toggle()"
			>
				Watch mode · {{ mode().on() ? 'on' : 'off' }}
			</span>
		</ng-template>
	`,
	imports: [NgTemplateOutlet],
})
export class FleetWatch {
	readonly mode = input.required<WatchMode>();
	readonly phone = input(false);
}
