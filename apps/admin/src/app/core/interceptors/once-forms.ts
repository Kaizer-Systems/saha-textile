import { Injectable, inject } from '@angular/core';
import { GuardsCheckEnd, Router } from '@angular/router';

import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { OnceKeys } from '@saha-textile/http-transport';

/** The page of an address: the same page with another filter or tab in its query is still the same page. */
const pageOf = (url: string): string => String(url.split(/[?#]/)[0]);

/**
 * The once-only keys of the forms open now: one form is the page, or the popup in front. A page counts as another one
 * when its guards have let it open, which is before it is built (what it saves on opening is its own) and after
 * "leave without saving?" was answered (staying keeps the form's key).
 */
@Injectable({ providedIn: 'root' })
export class OnceForms {
	readonly keys = new OnceKeys(() => crypto.randomUUID());

	constructor() {
		const router = inject(Router);
		let page = pageOf(router.url);
		router.events.subscribe((event) => {
			if (!(event instanceof GuardsCheckEnd) || !event.shouldActivate) return;
			const next = pageOf(event.urlAfterRedirects);
			if (next !== page) this.keys.pageChanged();
			page = next;
		});
		inject(NgbModal).activeInstances.subscribe((open) => this.keys.popupsOpen(open));
	}
}
