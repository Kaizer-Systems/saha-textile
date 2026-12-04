import { ChangeDetectionStrategy, Component, Injectable, inject, signal } from '@angular/core';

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
	readonly open = signal<(ConfirmRequest & { answer: (yes: boolean) => void }) | null>(null);

	ask(request: ConfirmRequest): Promise<boolean> {
		this.open()?.answer(false);
		return new Promise((resolve) => this.open.set({ ...request, answer: resolve }));
	}

	reply(yes: boolean): void {
		const current = this.open();
		this.open.set(null);
		current?.answer(yes);
	}
}

/** Draws the open question in the kit's dialog (a glass card on a desktop, a bottom sheet on the phone), once, in the shell. */
@Component({
	selector: 'rc-confirm-host',
	imports: [KitDialog],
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
					(submit)="$event.preventDefault(); dialog.reply(true)"
				>
					<div
						class="t m"
						style="font-size: 13px"
					>
						{{ q.body }}
					</div>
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
}
