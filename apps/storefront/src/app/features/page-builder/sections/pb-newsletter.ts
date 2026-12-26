import { Component, computed, input } from '@angular/core';

import { Newsletter } from '@features/themes/widgets/newsletter/newsletter';

import type { ResolvedPageSectionView } from '../page-builder.types';

/** The newsletter sign-up strip (today's home strip); its form code waits for the first tap. */
@Component({
	selector: 'app-pb-newsletter',
	imports: [Newsletter],
	template: `
		<div class="newsletter-section">
			<app-newsletter
				[data]="data()"
				[writtenIn]="writtenIn()"
			/>
		</div>
	`,
})
export class PbNewsletter {
	readonly section = input.required<ResolvedPageSectionView>();
	/** The published revision the strip stands in; null in the builder's preview, where a draft is no page yet. */
	readonly revisionId = input<string | null>(null);
	/** Named with a join, so the words saved are this strip's. */
	readonly writtenIn = computed(() => {
		const revisionId = this.revisionId();
		return revisionId ? { revisionId, sectionId: this.section().id } : null;
	});
	readonly data = computed(() => ({
		title: this.section().title ?? '',
		sub_title: this.section().subtitle ?? '',
		image_url: 'assets/images/data/newsletter.jpg',
		status: true,
	}));
}
