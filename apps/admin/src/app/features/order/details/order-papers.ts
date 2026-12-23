import { Component, computed, inject, input } from '@angular/core';

import { TranslocoModule } from '@jsverse/transloco';
import { injectQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { RETURN_KEYS, ReturnsGateway } from '@core/accounts/returns.gateway';
import { RupeesPipe } from '@core/purchasing/purchasing-format';

import type { OrderDocumentRow } from '@saha-textile/contracts';

/** The papers that bill the buyer money: each tax invoice in force and each supplementary invoice. */
export function moneyPapers(
	documents: readonly OrderDocumentRow[],
): { number: string; amountINR: number; invoice: boolean }[] {
	return documents.flatMap((doc) =>
		(doc.kind === 'taxInvoice' && doc.status !== 'cancelled') || doc.kind === 'supplementaryInvoice'
			? [{ number: doc.number ?? '', amountINR: doc.amountINR ?? 0, invoice: doc.kind === 'taxInvoice' }]
			: [],
	);
}

/**
 * Order to Invoice brief, picture 17 (and the two-invoices picture): under the Summary's totals, the order's money
 * papers with their amounts, then what they come to together ("On both papers"), shown only when there is more than
 * one. Read from the order's documents (the Documents card's own request), never kept.
 */
@Component({
	selector: 'app-order-papers',
	imports: [TranslocoModule, RupeesPipe],
	template: `
		@if (papers().length > 1) {
			<ul
				class="list-unstyled small mt-3 mb-0"
				id="ord_papers"
			>
				@for (paper of papers(); track paper.number) {
					<li class="d-flex justify-content-between">
						<span class="text-muted">{{ paper.number }}</span>
						<span>{{ paper.amountINR | rupees }}</span>
					</li>
				}
				<li class="d-flex justify-content-between">
					<span class="text-muted">{{ totalKey() | transloco }}</span>
					<b>{{ total() | rupees }}</b>
				</li>
			</ul>
		}
	`,
})
export class OrderPapers {
	private readonly gateway = inject(ReturnsGateway);

	readonly orderId = input.required<string>();
	readonly view = injectQuery(() => ({
		queryKey: RETURN_KEYS.view(this.orderId()),
		queryFn: () => firstValueFrom(this.gateway.view(this.orderId())),
		enabled: !!this.orderId(),
	}));
	readonly papers = computed(() => moneyPapers(this.view.data()?.documents ?? []));
	readonly total = computed(
		() => Math.round(this.papers().reduce((sum, paper) => sum + paper.amountINR * 100, 0)) / 100,
	);
	/** "On both invoices" when they are all tax invoices, else "On both papers"; "all" for more than two. */
	readonly totalKey = computed(() => {
		const papers = this.papers();
		const invoices = papers.every((paper) => paper.invoice);
		return `ord_papers_${papers.length > 2 ? 'all' : 'both'}_${invoices ? 'invoices' : 'papers'}`;
	});
}
