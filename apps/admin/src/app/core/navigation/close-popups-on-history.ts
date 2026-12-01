import { NavigationStart, type Router } from '@angular/router';

import { filter, type Subscription } from 'rxjs';

import type { NgbModal } from '@ng-bootstrap/ng-bootstrap';

/**
 * A pop-up left open when the browser's Back or Forward changes the page is closed, so it never sits over a page it
 * doesn't belong to (browser check, 2 Dec 2026). A page change the app makes itself leaves pop-ups alone: some
 * pop-ups move to another page just before they close, and their answer must still arrive.
 */
export function closePopupsOnHistory(
	router: Pick<Router, 'events'>,
	modals: Pick<NgbModal, 'hasOpenModals' | 'dismissAll'>,
): Subscription {
	return router.events
		.pipe(
			filter(
				(event): event is NavigationStart =>
					event instanceof NavigationStart && event.navigationTrigger === 'popstate',
			),
		)
		.subscribe(() => {
			if (modals.hasOpenModals()) modals.dismissAll();
		});
}
