import { Component, computed, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';

import { shortDate } from '@core/purchasing/purchasing-format';
import { documentLink } from '@features/accounts/voucher-view';
import { PluralPipe } from '@shared/pipes/language.pipes';

import type { RuleEntryRef, RuleImpactAnswer } from '@saha-textile/contracts';

/**
 * SA-04: what a newer version of a rule set would change, in the library's update box before Install and in the builder
 * after Publish: each document of a still-open period with the entry it was worked out with and the one it would use, and
 * how many documents of filed or locked periods keep their figures. Nothing is recomputed. A set some of whose readers
 * don't report their documents says so, never "none".
 */
@Component({
	selector: 'app-rule-impact',
	imports: [TranslocoModule, RouterLink, PluralPipe],
	templateUrl: './rule-impact.html',
})
export class RuleImpactList {
	private readonly transloco = inject(TranslocoService);
	readonly impact = input.required<RuleImpactAnswer>();

	readonly rows = computed(() => {
		const { documents, version } = this.impact();
		return documents.map((row) => ({
			id: `${row.documentType}:${row.documentId}`,
			kind: this.transloco.translate(`accounts_doc_${row.documentType}`),
			number: row.number ?? '—',
			link: documentLink({ type: row.documentType, id: row.documentId }),
			date: shortDate(row.date),
			used: this.entry(row.used, row.usedName),
			wouldUse: row.wouldUse
				? this.entry(row.wouldUse, row.wouldUseName)
				: this.transloco.translate('au_impact_none_in', { version }),
		}));
	});

	/** "393 Contractor, others · from 1 Apr 2026 (v1)"; an entry its version no longer has goes by its key. */
	private entry(ref: RuleEntryRef, name: string | null): string {
		return this.transloco.translate('au_impact_entry', {
			entry: [ref.code, name ?? ref.key].filter(Boolean).join(' '),
			date: shortDate(ref.from),
			version: ref.version,
		});
	}
}
