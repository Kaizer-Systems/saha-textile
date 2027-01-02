import { DOCUMENT, Injectable, inject } from '@angular/core';
import { GuardsCheckEnd, Router } from '@angular/router';

import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { LostAnswers, OnceKeys } from '@saha-textile/http-transport';

import { runtimeConfig } from '@core/config/runtime-config';

import { CALL_ROUTES } from './call-routes';

/** The page of an address: the same page with another filter or tab in its query is still the same page. */
const pageOf = (url: string): string => String(url.split(/[?#]/)[0]);

/**
 * The once-only keys of the forms open now: one form is the page, or the popup in front. A page counts as another one
 * when its guards have let it open, which is before it is built (what it saves on opening is its own) and after
 * "leave without saving?" was answered (staying keeps the form's key).
 *
 * Beside them, which of its saves got no answer: they are forgotten at the same moment.
 */
@Injectable({ providedIn: 'root' })
export class OnceForms {
	readonly keys = new OnceKeys(() => crypto.randomUUID());
	readonly lost = new LostAnswers(CALL_ROUTES, () => runtimeConfig.apiUrl, inject(DOCUMENT).defaultView);

	constructor() {
		const router = inject(Router);
		let page = pageOf(router.url);
		router.events.subscribe((event) => {
			if (!(event instanceof GuardsCheckEnd) || !event.shouldActivate) return;
			const next = pageOf(event.urlAfterRedirects);
			if (next !== page) {
				this.keys.pageChanged();
				this.lost.pageChanged();
			}
			page = next;
		});
		inject(NgbModal).activeInstances.subscribe((open) => this.keys.popupsOpen(open));
	}
}
