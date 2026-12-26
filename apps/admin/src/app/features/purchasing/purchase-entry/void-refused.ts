import { Component, inject, signal } from '@angular/core';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';

import { type ApiIssue, refusalValues } from '@core/purchasing/purchasing-format';

/** What became of the pieces of an entry that can't be voided, in the order the pop-up says it. */
const MOVED = ['sold', 'reserved', 'returned', 'elsewhere'] as const;

/**
 * "This entry can't be voided" (p12): pieces from it have sold, are in a paid checkout, or went
 * back. It names them and offers the right tool instead, a purchase return. Closes with 'return'
 * when that is chosen.
 */
@Component({
	selector: 'app-void-refused',
	template: `
		<div class="modal-body">
			<i class="ri-forbid-line icon-box"></i>
			<h5
				class="modal-title"
				id="void_refused_title"
			>
				{{ 'void_refused_title' | transloco }}
			</h5>
			<p>{{ 'void_refused_body' | transloco }}</p>
			<div
				class="mx-auto text-start"
				style="max-width: 520px"
			>
				<table class="table-sm mb-3 table">
					<tbody>
						@for (row of rows(); track row.sku) {
							<tr>
								<td class="text-muted">{{ row.sku }}</td>
								<td class="text-end">{{ row.words }}</td>
							</tr>
						}
					</tbody>
				</table>
				<p class="small text-muted">{{ 'void_refused_help' | transloco }}</p>
			</div>
			<div class="button-box">
				<button
					type="button"
					class="btn-md fw-bold btn btn-secondary"
					(click)="modal.dismiss()"
				>
					{{ 'close' | transloco }}
				</button>
				<button
					type="button"
					class="btn-theme btn-md fw-bold btn"
					(click)="modal.close('return')"
				>
					{{ 'make_a_purchase_return' | transloco }}
				</button>
			</div>
		</div>
	`,
	imports: [TranslocoModule],
})
export class VoidRefused {
	readonly modal = inject(NgbActiveModal);
	private readonly transloco = inject(TranslocoService);
	readonly rows = signal<Array<{ sku: string | null; words: string }>>([]);

	start(issues: readonly ApiIssue[]): void {
		this.rows.set(
			issues.map(({ target, params = {} }) => {
				const said = refusalValues(params, (key, values) => this.transloco.translate(key, values));
				const moved = MOVED.filter((what) => Number(params[`${what}Qty`]) > 0);
				return {
					sku: target,
					words: moved
						.map((what) => this.transloco.translate(`void_moved_${what}`, { quantity: said[what] }))
						.join(', '),
				};
			}),
		);
	}
}
