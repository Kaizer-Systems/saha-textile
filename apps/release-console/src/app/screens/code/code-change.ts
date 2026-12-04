import { ChangeDetectionStrategy, Component, input, output, signal } from '@angular/core';

import { KitDialog } from '../../kit/dialog';
import { PIN_LENGTH, PinBoxes } from '../../shared/pin-boxes';

import type { CodeDone, VendorAnswer } from '@saha-textile/release-console-contracts';

/**
 * A change on the Code pages (brief 7Hu1SuB3A8qiJzeDwvFZLR, Part C): the kit's question over the page (rc-k-dialog)
 * with what the change needs (projected kit fields), the console PIN in the kit's boxes and the button. GitHub's
 * answer is said in the box: what changed with its link, or GitHub's own reason it refused, and nothing changes.
 */
@Component({
	selector: 'rc-code-change',
	imports: [PinBoxes, KitDialog],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		<rc-k-dialog
			[title]="title()"
			[width]="width()"
			(closed)="closed.emit()"
		>
			<form
				style="display: contents"
				(submit)="$event.preventDefault(); send()"
			>
				@if (done(); as d) {
					<div class="t">
						<span class="tg">✓</span>
						{{ d.message }}
						@if (d.url) {
							·
							<a
								class="tc"
								target="_blank"
								rel="noopener"
								[href]="d.url"
							>
								Open on GitHub ↗
							</a>
						}
					</div>
					<div
						class="row"
						style="justify-content: flex-end"
					>
						<button
							type="button"
							class="btn p"
							(click)="finished.emit(d)"
						>
							Done
						</button>
					</div>
				} @else {
					<ng-content />
					<div class="fld">
						<label>PIN</label>
						<rc-pin-boxes
							[label]="'Console PIN to ' + submit().toLowerCase()"
							[disabled]="busy()"
							(changed)="pin.set($event)"
						/>
						@if (error()) {
							<span class="err">{{ error() }}</span>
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
							[class]="danger() ? 'btn d' : 'btn p'"
							[disabled]="pin().length !== pinLength || busy() || !ready()"
						>
							{{ busy() ? 'Sending…' : submit() }}
						</button>
					</div>
				}
			</form>
		</rc-k-dialog>
	`,
})
export class CodeChange {
	readonly title = input.required<string>();
	readonly submit = input.required<string>();
	readonly danger = input(false);
	/** The box's width on a desktop (a release's form is wider). */
	readonly width = input(460);
	/** False while the projected fields are not filled in. */
	readonly ready = input(true);
	/** Sends the change with the PIN typed; the answer is GitHub's, through the console API. */
	readonly run = input.required<(pin: string) => Promise<VendorAnswer<CodeDone>>>();
	readonly closed = output<void>();
	readonly finished = output<CodeDone>();
	protected readonly pinLength = PIN_LENGTH;
	readonly pin = signal('');
	readonly busy = signal(false);
	readonly error = signal('');
	readonly done = signal<CodeDone | null>(null);

	async send(): Promise<void> {
		this.busy.set(true);
		this.error.set('');
		try {
			const a = await this.run()(this.pin());
			if (a.state === 'ok') this.done.set(a.data);
			else this.error.set(a.message);
		} catch (error) {
			this.error.set((error as Error).message);
		} finally {
			this.busy.set(false);
		}
	}
}
