import { Component, input } from '@angular/core';
import { RouterLink } from '@angular/router';

import { TranslocoModule } from '@jsverse/transloco';
import { CarouselModule, OwlOptions } from 'ngx-owl-carousel-o';

import { injectBlogRow } from '@data-access/queries/blog.queries';
import { ServerSlidesDirective } from '@shared/directives/server-slides.directive';
import { FitSlidesPipe } from '@shared/pipes/fit-slides.pipe';
import { ShopDatePipe } from '@shared/pipes/shop-date.pipe';

import * as data from '../../../../shared/data/owl-carousel';
import { SkeletonBlog } from '../../../blog/skeleton-blog/skeleton-blog';

@Component({
	selector: 'app-blog',
	templateUrl: './blog.html',
	styleUrls: ['./blog.scss'],
	imports: [
		CarouselModule,
		FitSlidesPipe,
		ServerSlidesDirective,
		SkeletonBlog,
		RouterLink,
		ShopDatePipe,
		TranslocoModule,
	],
})
export class Blog {
	/** Picks posts by id when given; empty shows the newest. */
	readonly blogIds = input<string[]>([]);
	// TODO: Skipped for migration because:
	//  This input is used in a control flow expression (e.g. `@if` or `*ngIf`)
	//  and migrating would break narrowing currently.
	readonly sliderOption = input<OwlOptions>();

	public skeletonItems = Array.from({ length: 5 }, (_, index) => index);
	public bannerSlider = data.customOptionsItem3;

	/** The newest live posts, sticky ones first (brief § 3). */
	private readonly row = injectBlogRow(this.blogIds);
	readonly loading = this.row.loading;
	readonly blogs = this.row.posts;
}
