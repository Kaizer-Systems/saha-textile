import { Component, inject, input } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';

import { IFacetValue } from '@data-access/interfaces/catalog.interface';
import { Params } from '@data-access/interfaces/core.interface';

/**
 * One facet section (e.g. Fabric) driven by the listing's disjunctive counts. Renders each
 * value with its live count and toggles it in the grouped `attribute` query param,
 * `fabric:silk,cotton|color:red`, which the API reads as is. A tick only changes the URL
 * and re-queries; it never filters the cards on hand.
 */
@Component({
	selector: 'app-collection-attributes-filter',
	imports: [],
	templateUrl: './collection-attributes-filter.html',
	styleUrls: ['./collection-attributes-filter.scss'],
})
export class CollectionAttributes {
	private route = inject(ActivatedRoute);
	private router = inject(Router);

	readonly facetKey = input<string>();
	readonly values = input<IFacetValue[]>([]);
	readonly filter = input<Params>();

	/** Parse the grouped `attribute` param into { facetKey: [values] }. */
	private parse(): Record<string, string[]> {
		const raw = this.filter()?.['attribute'];
		const out: Record<string, string[]> = {};
		if (raw) {
			for (const grp of String(raw).split('|')) {
				const [k, vals] = grp.split(':');
				if (k && vals) out[k] = vals.split(',');
			}
		}
		return out;
	}

	private serialize(map: Record<string, string[]>): string | null {
		const parts = Object.entries(map)
			.filter(([, v]) => v.length)
			.map(([k, v]) => `${k}:${v.join(',')}`);
		return parts.length ? parts.join('|') : null;
	}

	checked(value: string): boolean {
		return (this.parse()[this.facetKey()!] ?? []).includes(value);
	}

	/**
	 * A tick turns its value on or off against the address, never against the box: a tick made before the page wakes
	 * is replayed once it does (Angular's event replay), and by then waking has drawn the box from the address again,
	 * unticked, so the box read as the opposite of what the shopper did and the tick undid itself (CI, 5 Dec 2026).
	 */
	applyFilter(event: Event) {
		const val = (event.target as HTMLInputElement).value;
		const key = this.facetKey()!;
		const map = this.parse();
		const arr = map[key] ?? [];
		const at = arr.indexOf(val);
		if (at < 0) arr.push(val);
		else arr.splice(at, 1);
		map[key] = arr;

		void this.router.navigate([], {
			relativeTo: this.route,
			queryParams: { attribute: this.serialize(map), page: 1 }, // reset to page 1 on any filter change
			queryParamsHandling: 'merge',
			skipLocationChange: false,
		});
	}
}
