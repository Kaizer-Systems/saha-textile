import { Component, inject, input } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';

import { TranslocoModule } from '@jsverse/transloco';
import { NgbRating } from '@ng-bootstrap/ng-bootstrap';

import { Params } from '@data-access/interfaces/core.interface';

@Component({
	selector: 'app-collection-rating-filter',
	templateUrl: './collection-rating-filter.html',
	styleUrls: ['./collection-rating-filter.scss'],
	imports: [NgbRating, TranslocoModule],
})
export class CollectionRatingFilter {
	private route = inject(ActivatedRoute);
	private router = inject(Router);

	readonly filter = input<Params>();

	public numbers: number[] = Array.from({ length: 5 }, (_, i) => i + 1).reverse();

	public selectedRatings: string[] = [];

	ngOnChanges() {
		const filter = this.filter();
		this.selectedRatings = filter!['rating'] ? filter!['rating'].split(',') : [];
	}

	/**
	 * A tick turns its value on or off against the address, never against the box: a tick made before the page wakes
	 * is replayed once it does (Angular's event replay), and by then waking has drawn the box from the address again,
	 * unticked, so the box read as the opposite of what the shopper did and the tick undid itself (CI, 5 Dec 2026).
	 */
	applyFilter(event: Event) {
		const value = (event?.target as HTMLInputElement | null)?.value;
		if (!value) return;
		const index = this.selectedRatings.indexOf(value);
		if (index < 0) this.selectedRatings.push(value);
		else this.selectedRatings.splice(index, 1);

		void this.router.navigate([], {
			relativeTo: this.route,
			queryParams: {
				rating: this.selectedRatings.length ? this.selectedRatings.join(',') : null,
			},
			queryParamsHandling: 'merge', // preserve the existing query params in the route
			skipLocationChange: false, // do trigger navigation,
		});
	}

	// check if the item are selected
	checked(item: string) {
		if (this.selectedRatings?.indexOf(item) != -1) {
			return true;
		}
		return false;
	}
}
