import { Component, input, output } from '@angular/core';

import { TranslocoModule } from '@jsverse/transloco';

/**
 * What a page shows in place of "Please wait..." when its reading failed: the amber line the order routing page and the
 * paper books show, with Try again. A record that nobody has is `app-record-missing`.
 */
@Component({
	selector: 'app-read-failed',
	imports: [TranslocoModule],
	template: `
		<div
			class="alert alert-warning d-flex align-items-center justify-content-between flex-wrap gap-2 py-2"
			role="status"
		>
			<span>{{ words() | transloco }}</span>
			<button
				type="button"
				class="btn btn-outline btn-sm"
				(click)="again.emit()"
			>
				{{ 'try_again' | transloco }}
			</button>
		</div>
	`,
})
export class ReadFailed {
	/** The sentence of a page that has its own. */
	readonly words = input('something_went_wrong_please_try_again');
	/** Try again was pressed: the page reads once more. */
	readonly again = output<void>();
}
