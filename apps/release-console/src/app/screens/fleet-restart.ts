import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal, viewChild } from '@angular/core';

import { QueryClient } from '@tanstack/angular-query-experimental';

import { serviceName } from './fleet-pages';
import { ConsoleApi } from '../data/console-api';
import { ThisDevice } from '../devices/this-device';
import { KitDialog } from '../kit/dialog';
import { Viewport } from '../kit/viewport';
import { PIN_LENGTH, PinBoxes } from '../shared/pin-boxes';

/**
 * Restarting a container (D2.4 "↻ Restart · device check", P4's swipe Restart). On a phone with its own passkey this
 * is P10, drawn as the approved picture: "Restart worker?", what happens, the Face ID sheet and Cancel; the check
 * restarts it at once ("Use the PIN instead" takes six digits, the sixth restarts it). On a desktop with a passkey the
 * kit's dialog holds the same check; elsewhere the console PIN is the device check (brief D4). Requests to the
 * container fail for a few seconds while it starts again.
 */
@Component({
	selector: 'rc-fleet-restart',
	imports: [KitDialog, PinBoxes],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { '(document:keydown.escape)': 'escape()' },
	template: `
		@if (sheet()) {
			<!-- P10 at the approved pictures' scale (a 276-pixel D3 phone drawn 1.41305 times). -->
			<div
				class="xov"
				(click)="closed.emit()"
			>
				<form
					class="xsheet"
					role="dialog"
					aria-modal="true"
					style="zoom: 1.41305; max-height: 88dvh; overflow-y: auto"
					[attr.aria-label]="'Restart ' + short() + '?'"
					(click)="$event.stopPropagation()"
					(submit)="$event.preventDefault(); restart()"
				>
					<div class="xgrab"></div>
					<b style="font: 600 17px var(--f-hud)">Restart {{ short() }}?</b>
					<span class="xm tm">
						{{ name() }} stops and starts again. Requests to it fail for a few seconds meanwhile. Recorded
						in the audit trail.
					</span>
					<rc-pin-boxes
						label="Console PIN to restart this container"
						[disabled]="busy()"
						(changed)="pin.set($event)"
						(complete)="restart()"
					/>
					@if (message()) {
						<span class="err">{{ message() }}</span>
					}
					<span
						class="xbtn"
						role="button"
						tabindex="0"
						style="justify-content: center"
						(click)="closed.emit()"
						(keydown.enter)="closed.emit()"
					>
						{{ busy() ? 'Restarting…' : 'Cancel' }}
					</span>
				</form>
			</div>
		} @else {
			<rc-k-dialog
				[title]="'Restart ' + short()"
				(closed)="closed.emit()"
			>
				<form
					style="display: contents"
					(submit)="$event.preventDefault(); restart()"
				>
					<div
						class="t m"
						style="font-size: 13px"
					>
						{{ name() }} stops and starts again. Requests to it fail for a few seconds meanwhile.
					</div>
					<div class="fld">
						<label>PIN</label>
						<rc-pin-boxes
							label="Console PIN to restart this container"
							[disabled]="busy()"
							(changed)="pin.set($event)"
						/>
						@if (message()) {
							<span class="err">{{ message() }}</span>
						}
					</div>
					<div
						class="row"
						style="justify-content: flex-end"
					>
						<button
							type="button"
							class="btn"
							(click)="closed.emit()"
						>
							Cancel
						</button>
						<button
							type="submit"
							class="btn d"
							[disabled]="pin().length !== pinLength || busy()"
						>
							{{ busy() ? 'Restarting…' : 'Restart' }}
						</button>
					</div>
				</form>
			</rc-k-dialog>
		}
	`,
})
export class FleetRestart {
	private readonly api = inject(ConsoleApi);
	private readonly queries = inject(QueryClient);
	protected readonly device = inject(ThisDevice);
	protected readonly vp = inject(Viewport);
	readonly name = input.required<string>();
	readonly closed = output<void>();
	protected readonly pinLength = PIN_LENGTH;
	protected readonly pin = signal('');
	protected readonly busy = signal(false);
	protected readonly message = signal('');
	protected readonly pins = viewChild(PinBoxes);
	/** P10: a phone with its own passkey. */
	protected readonly sheet = computed(() => this.vp.phone() && this.device.hasPasskey());
	protected short(): string {
		return serviceName(this.name());
	}

	/** Escape closes P10 (the kit's dialog closes itself). */
	protected escape(): void {
		if (this.sheet()) this.closed.emit();
	}

	protected async restart(): Promise<void> {
		if (this.busy() || this.pin().length !== PIN_LENGTH) return;
		this.busy.set(true);
		this.message.set('');
		try {
			await this.api.restartContainer(this.name(), this.pin());
			await this.queries.invalidateQueries({ queryKey: ['local-docker'] });
			this.closed.emit();
		} catch (err) {
			this.message.set((err as Error).message);
			this.pins()?.clear();
		} finally {
			this.busy.set(false);
		}
	}
}
