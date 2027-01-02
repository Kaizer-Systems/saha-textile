import { Component, computed, input } from '@angular/core';

import { injectBlogRow } from '@data-access/queries/blog.queries';
import { Blog } from '@features/themes/widgets/blog/blog';
import { blogSliderNav } from '@shared/data/owl-carousel';
import { Title } from '@shared/ui/title/title';

import { type ResolvedPageSectionView, sectionContainer } from '../page-builder.types';

/**
 * Blog posts (today's featured blog row): the chosen posts, or the newest live ones with sticky posts first. With none
 * to show the section is not drawn, its title neither (FX-12).
 */
@Component({
	selector: 'app-pb-blog-posts',
	imports: [Blog, Title],
	template: `
		@if (row.loading() || row.posts().length) {
			<div [class]="container()">
				<app-title
					[title]="section().title ?? ''"
					[description]="section().description ?? ''"
				/>
				<app-blog
					[blogIds]="section().sourceIds"
					[sliderOption]="slider"
				/>
			</div>
		}
	`,
})
export class PbBlogPosts {
	readonly section = input.required<ResolvedPageSectionView>();
	readonly row = injectBlogRow(() => this.section().sourceIds);
	readonly slider = blogSliderNav;
	readonly container = computed(() => sectionContainer(this.section()));
}
