import { ChangeDetectionStrategy, Component, Injectable, effect, inject, signal, untracked } from '@angular/core';

import { PIN_LENGTH, PinBoxes } from './pin-boxes';
import { KitDialog } from '../kit/dialog';

/** One question for the owner: a title, what happens, and the words on the confirming button. */
export interface ConfirmRequest {
	title: string;
	body: string;
	confirm: string;
	/** A change that removes something shows its button red. */
	danger?: boolean;
}

/**
 * Asks inside the console instead of the browser's own box (owner, 21 Nov: "it should come as a popup
 * within the application"). One question at a time; the answer is a promise.
 */
@Injectable({ providedIn: 'root' })
export class ConfirmDialog {
	/** The open question; `check` asks the device check in it too, and answers its PIN (or passkey code), or null. */
	readonly open = signal<(ConfirmRequest & { check: boolean; answer: (pin: string | null) => void }) | null>(null);

	ask(request: ConfirmRequest): Promise<boolean> {
		return this.asked(request, false).then((pin) => pin !== null);
	}

	/**
	 * The same question with the device check in it (owner msg 66: a project setting on the console's server): the
	 * kit dialog's own PIN boxes, which are the device's passkey where it has one. Answers the PIN or code, or null.
	 */
	askCheck(request: ConfirmRequest): Promise<string | null> {
		return this.asked(request, true);
	}

	private asked(request: ConfirmRequest, check: boolean): Promise<string | null> {
		this.open()?.answer(null);
		return new Promise((resolve) => this.open.set({ ...request, check, answer: resolve }));
	}

	reply(yes: boolean, pin = ''): void {
		const current = this.open();
		this.open.set(null);
		current?.answer(yes ? pin : null);
	}
}

/** Draws the open question in the kit's dialog (a glass card on a desktop, a bottom sheet on the phone), once, in the shell. */
@Component({
	selector: 'rc-confirm-host',
	imports: [KitDialog, PinBoxes],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (dialog.open(); as q) {
			<rc-k-dialog
				[title]="q.title"
				(closed)="dialog.reply(false)"
			>
				<form
					style="display: contents"
					(submit)="$event.preventDefault(); send(q.check)"
				>
					<div
						class="t m"
						style="font-size: 13px"
					>
						{{ q.body }}
					</div>
					@if (q.check) {
						<div class="fld">
							<label>PIN</label>
							<rc-pin-boxes
								[label]="'Console PIN to ' + q.confirm.toLowerCase()"
								(changed)="pin.set($event)"
							/>
						</div>
					}
					<div
						class="row"
						style="justify-content: flex-end"
					>
						<button
							type="button"
							class="btn"
							(click)="dialog.reply(false)"
						>
							Cancel
						</button>
						<button
							type="submit"
							[class]="q.danger ? 'btn d' : 'btn p'"
							[disabled]="q.check && pin().length !== pinLength"
						>
							{{ q.confirm }}
						</button>
					</div>
				</form>
			</rc-k-dialog>
		}
	`,
})
export class ConfirmHost {
	protected readonly dialog = inject(ConfirmDialog);
	protected readonly pin = signal('');
	protected readonly pinLength = PIN_LENGTH;

	constructor() {
		// Each question starts with empty boxes: a PIN typed for one never answers another.
		effect(() => {
			this.dialog.open();
			untracked(() => this.pin.set(''));
		});
	}

	protected send(check: boolean): void {
		if (check && this.pin().length !== PIN_LENGTH) return;
		this.dialog.reply(true, this.pin());
	}
}
