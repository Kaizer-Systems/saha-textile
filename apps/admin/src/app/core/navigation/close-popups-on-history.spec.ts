import { NavigationEnd, NavigationStart, type Event } from '@angular/router';

import { Subject } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { closePopupsOnHistory } from './close-popups-on-history';

/** Back or Forward closes a pop-up left open; the app's own page changes leave pop-ups alone (browser check, 2 Dec). */
describe('closing pop-ups on Back and Forward', () => {
	it('closes the open pop-ups on a Back or Forward, and nothing on the app’s own page changes', () => {
		const events = new Subject<Event>();
		const modals = { hasOpenModals: vi.fn(() => true), dismissAll: vi.fn() };
		const watch = closePopupsOnHistory({ events }, modals);
		events.next(new NavigationStart(1, '/payroll/runs', 'imperative'));
		events.next(new NavigationEnd(1, '/payroll/runs', '/payroll/runs'));
		expect(modals.dismissAll).not.toHaveBeenCalled();
		events.next(new NavigationStart(2, '/accounts/settlements', 'popstate'));
		expect(modals.dismissAll).toHaveBeenCalledTimes(1);
		// With nothing open there is nothing to close.
		modals.hasOpenModals.mockReturnValue(false);
		events.next(new NavigationStart(3, '/payroll/runs', 'popstate'));
		expect(modals.dismissAll).toHaveBeenCalledTimes(1);
		watch.unsubscribe();
	});
});
