import { ChangeDetectionStrategy, Component, inject, input, output, signal, viewChild } from '@angular/core';

import { QueryClient } from '@tanstack/angular-query-experimental';

import { serviceName } from './fleet-pages';
import { ConsoleApi } from '../data/console-api';
import { KitDialog } from '../kit/dialog';
import { PIN_LENGTH, PinBoxes } from '../shared/pin-boxes';

/**
 * Restarting a container (D2.4 "↻ Restart · device check", P4's swipe Restart): the console PIN is the
 * device check until passkeys (brief D4). Requests to it fail for a few seconds while it starts again.
 */
@Component({
	selector: 'rc-fleet-restart',
	imports: [KitDialog, PinBoxes],
	changeDetection: ChangeDetectionStrategy.OnPush,
	template: `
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
	`,
})
export class FleetRestart {
	private readonly api = inject(ConsoleApi);
	private readonly queries = inject(QueryClient);
	readonly name = input.required<string>();
	readonly closed = output<void>();
	protected readonly pinLength = PIN_LENGTH;
	protected readonly pin = signal('');
	protected readonly busy = signal(false);
	protected readonly message = signal('');
	private readonly pins = viewChild(PinBoxes);
	protected short(): string {
		return serviceName(this.name());
	}

	protected async restart(): Promise<void> {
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
