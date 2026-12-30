import { Component, input } from '@angular/core';

import { TranslocoModule } from '@jsverse/transloco';

/**
 * What a page shows in place of its form when nobody has the record in its address: the theme's amber alert, nothing
 * of its own. A record that could not be read for another reason is not said to be missing (`core/state/opened-record`).
 */
@Component({
	selector: 'app-record-missing',
	imports: [TranslocoModule],
	template: `
		<div
			class="alert alert-warning"
			role="status"
		>
			{{ words() | transloco }}
		</div>
	`,
})
export class RecordMissing {
	/** The sentence of a page that has its own. */
	readonly words = input('answer_not_found');
}
