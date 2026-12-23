import { ChangeDetectionStrategy, Component, inject } from '@angular/core';

import { type GhcrImages, ghcrImagesAnswerSchema } from '@saha-textile/release-console-contracts';
import { injectQuery } from '@tanstack/angular-query-experimental';

import { imageCards } from './screen-family-figures';
import { ConsoleApi } from '../../data/console-api';
import { ConsoleContext } from '../../data/console-context';
import { KitPanel } from '../../kit/panel';
import { KitRing } from '../../kit/ring';
import { Viewport } from '../../kit/viewport';

/**
 * Images (round of 7 Dec, G-04): the repository's own images on GHCR as cards, each newest version's tag and digest,
 * and a ring comparing its size with the largest image's. Read with the GitHub sign-in's read:packages right; without
 * it, the card says how to add it.
 */
@Component({
	selector: 'rc-images-family',
	imports: [KitPanel, KitRing],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (q.data(); as a) {
			<rc-k-panel
				title="Our images · GHCR"
				icon="tabler/brand-docker"
			>
				@if (a.state === 'ok') {
					<span
						k-ch
						class="chipg m"
					>
						{{ count(a.data) }}
					</span>
				}
				@if (a.state !== 'ok') {
					<div class="xm tm">{{ a.message }}</div>
				} @else if (!a.data.images.length) {
					<div class="xm tm">No images on GHCR for this repository yet.</div>
				} @else {
					<div
						[class]="vp.phone() ? '' : 'g3'"
						[style]="vp.phone() ? 'display: grid; gap: 8px' : null"
					>
						@for (c of cards(a.data); track c.name) {
							<div class="xcard">
								<rc-k-ring
									[label]="c.ring.label"
									[pct]="c.ring.pct"
									[text]="c.ring.text"
									[tone]="c.ring.tone"
								/>
								<div>
									<div class="nm">{{ c.name }}</div>
									<div class="sub">{{ c.tag }}</div>
									<div class="sub">{{ c.size }}</div>
								</div>
							</div>
						}
					</div>
				}
			</rc-k-panel>
		}
	`,
})
export class ImagesFamily {
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	protected readonly vp = inject(Viewport);
	protected readonly q = injectQuery(() => ({
		queryKey: ['families', 'images', this.ctx.projectId(), this.ctx.repoId()],
		queryFn: () =>
			this.api.familyRead(
				this.ctx.projectId() as string,
				this.ctx.repoId() as string,
				'images',
				ghcrImagesAnswerSchema,
			),
		enabled: !!this.ctx.projectId() && !!this.ctx.repoId(),
		staleTime: 10 * 60_000,
	}));
	protected readonly cards = imageCards;
	protected count(g: GhcrImages): string {
		return `${g.images.length} image${g.images.length === 1 ? '' : 's'}`;
	}
}
