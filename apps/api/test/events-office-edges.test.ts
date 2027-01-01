import type { HttpException } from '@nestjs/common';
import { ShopEvent, type ShopEventWrite } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { EventCatalog } from '../src/events/event-catalog';
import { EventsAdminService } from '../src/events/events-admin.service';
import { LanguageStore } from '../src/languages/language-store';
import { dateRulesCopy } from './date-rules-copy';

/** An event that names tags: each is held while it is written, so a tag deleted at that moment is never kept. */

const CONTEXT = { session: 'tx' };
const launch = (tagIds: string[]) => ({
	type: 'launch' as const,
	name: 'Puja arrivals',
	launch: { categoryIds: [], tagIds, productIds: [], heldProductIds: [] },
	sale: { categories: [], tags: [], products: [], includeSets: false },
});
const sale = (tagIds: string[]) => ({
	...launch([]),
	type: 'sale' as const,
	name: 'Puja Sale',
	sale: {
		categories: [],
		tags: tagIds.map((tagId) => ({ tagId, rule: { kind: 'percent', value: 10, skuPrices: {} }, exceptions: [] })),
		products: [],
		includeSets: false,
	},
});

/** `heldTags`: the tags there are; null leaves the tag store out. */
const harness = (heldTags: readonly string[] | null) => {
	const steps: string[] = [];
	const events = {
		create: vi.fn(async (event: ShopEvent) => (steps.push('written'), event)),
		transition: vi.fn(async () => null),
	};
	const tags = {
		hold: vi.fn(async (ids: readonly string[]) => (steps.push('held'), ids.filter((id) => heldTags?.includes(id)))),
	};
	const transactions = {
		// A step begun inside another is part of it, as the database's own manager has it.
		withTransaction: vi.fn(async (work: (context: object) => Promise<unknown>) => {
			if (steps.at(0) === 'begun' && steps.at(-1) !== 'kept') return work(CONTEXT);
			steps.push('begun');
			const done = await work(CONTEXT);
			steps.push('kept');
			return done;
		}),
	};
	const service = new EventsAdminService(
		events as never,
		LanguageStore.fixed(['en', 'bn']),
		{} as never,
		{} as never,
		{} as never,
		dateRulesCopy(),
		null,
		null,
		heldTags && (tags as never),
		transactions as never,
	);
	const create = (body: object) => service.create(formOf(body), 'adm_1');
	return { steps, events, tags, transactions, create };
};
/** A form's body: an event's own defaults with these fields. */
const formOf = (body: object) => {
	const { id: _id, ...event } = ShopEvent.parse({ id: 'evt_form', ...body });
	return event as unknown as ShopEventWrite & { type: ShopEvent['type'] };
};

describe('an event that names tags', () => {
	it('is written in the transaction that holds them, a launch as a sale', async () => {
		for (const body of [launch(['ptag_puja']), sale(['ptag_puja'])]) {
			const h = harness(['ptag_puja']);
			expect(await h.create(body)).toMatchObject({ name: body.name, status: 'draft' });
			expect(h.tags.hold).toHaveBeenCalledWith(['ptag_puja']);
			expect(h.steps).toEqual(['begun', 'held', 'written', 'kept']);
		}
	});

	it('is refused, naming each tag that is gone, and nothing is written', async () => {
		const h = harness(['ptag_puja']);
		const refused = await h.create(launch(['ptag_puja', 'ptag_gone'])).then(
			() => null,
			(error: HttpException) => error.getResponse(),
		);
		expect(refused).toMatchObject({ issues: [{ code: 'unknown_item', path: ['unknown_item', 'ptag_gone'] }] });
		expect(h.events.create).not.toHaveBeenCalled();
	});

	it('holds none when it names none, and is written without a tag store as well', async () => {
		const h = harness([]);
		await h.create(launch([]));
		expect(h.tags.hold).toHaveBeenCalledWith([]);
		expect(h.steps).toEqual(['begun', 'held', 'written', 'kept']);
		const storeless = harness(null);
		await storeless.create(launch(['ptag_puja']));
		expect(storeless.steps).toEqual(['begun', 'written', 'kept']);
	});

	it('has its unknown tags found among those that exist', async () => {
		const event = ShopEvent.parse({ id: 'evt_1', ...launch(['ptag_puja', 'ptag_gone']) });
		const none = {
			list: async () => ({ items: [], total: 0 }),
			tree: async () => [],
			listPublished: async () => [],
		};
		const options = vi.fn(async () => [{ id: 'ptag_puja', name: { en: 'Puja' } }]);
		const catalog = new EventCatalog(
			none as never,
			none as never,
			none as never,
			none as never,
			none as never,
			none as never,
			null,
			null,
			{ options } as never,
		);
		expect((await catalog.unknownItems(event)).map((problem) => problem.target)).toEqual(['ptag_gone']);
	});
});
