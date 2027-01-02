import { describe, expect, it, vi } from 'vitest';

import { AdminProductDraftsController } from '../src/catalog/admin-product-drafts.controller';
import { ADDS_ONCE_KEY, type DoneSave, type OnceMark } from '../src/common/once/adds-once.decorator';
import { AdminEventsController } from '../src/events/admin-events.controller';
import { ContactMessagesController } from '../src/mailboxes/contact-messages.controller';
import { AdminPageBuilderController, AdminPageGoLiveController } from '../src/page-builder/page-builder.controller';

/** What routes say of their own saves (`@AddsOnce`), where a request doesn't bring what a page always sends. */

const markOf = (route: object): OnceMark => Reflect.getMetadata(ADDS_ONCE_KEY, route) as OnceMark;

describe('the saves of a route that need a key', () => {
	it.each([
		['a product draft', AdminProductDraftsController.prototype.create],
		['products put on sale', AdminEventsController.prototype.addProducts],
		['a message to the shop', ContactMessagesController.prototype.send],
	])('take one sent with nothing in it for %s, and leave its refusal to the route', (_what, route) => {
		expect(markOf(route).when?.(null)).toBe(true);
		expect(markOf(route).when?.({})).toBe(true);
	});

	it('are not those that write over what is there, or only look', () => {
		expect(markOf(AdminProductDraftsController.prototype.create).when?.({ kind: 'edit' })).toBe(false);
		const { when } = markOf(AdminEventsController.prototype.addProducts);
		expect([when?.({ eventId: 'evt_1' }), when?.({ dryRun: true })]).toEqual([false, false]);
		const contact = markOf(ContactMessagesController.prototype.send);
		expect([contact.when?.({ website: 'x' }), contact.when?.({ elapsedMs: 1 })]).toEqual([false, false]);
	});
});

describe('the second answer to a page layout', () => {
	const save = { id: 'lay_1', added: [], params: { type: 'home' }, body: {}, principal: undefined } as DoneSave;

	it.each([
		['a new one', AdminPageBuilderController.prototype.create, []],
		['one read from a file', AdminPageGoLiveController.prototype.importLayout, [undefined]],
	])('asks with no rights where nobody is signed in: %s', (_what, route, viewer) => {
		const builder = { addedLayout: vi.fn(() => 'the layout') };
		expect(markOf(route).again?.({ builder } as never, save)).toBe('the layout');
		expect(builder.addedLayout).toHaveBeenCalledExactlyOnceWith([], 'home', 'lay_1', ...viewer);
	});
});
