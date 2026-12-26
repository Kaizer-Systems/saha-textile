import { DateRulesSettings, KeyedLateQuery, type AuditLog } from '@saha-textile/contracts';
import {
	EVERY_PLACE,
	type KeyedLateEntry,
	type KeyedLateFilter,
	type KeyedLateScope,
	type PlaceReach,
} from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import type { AuthenticatedPrincipal } from '../src/auth/session.guard';
import { KeyedLateController, KeyedLateService } from '../src/ledger/keyed-late';

/** Accounts › Keyed late: whose lines are asked for, how each is worded, and what Seen writes. */

const NOW = new Date('2026-12-26T06:00:00.000Z');
const LEVELS = DateRulesSettings.parse({}).lateAfterDays;
const everywhere: PlaceReach = { see: EVERY_PLACE, act: EVERY_PLACE };
const shopOnly: PlaceReach = { see: { every: false, ids: ['loc_shop'] }, act: { every: false, ids: [] } };
const accountant = { userId: 'adm_meera' } as AuthenticatedPrincipal;

const entry = (id: string, over: Partial<KeyedLateEntry> = {}): KeyedLateEntry => ({
	id,
	kind: 'money',
	what: 'supplierPayment',
	documentId: 'pay_1',
	number: `PV/${id}`,
	voucherId: 'jv_1',
	party: 'Bose & Co',
	amountPaise: 18_250_50,
	locationId: 'loc_shop',
	reason: null,
	keyedAt: '2026-12-20T10:00:00.000Z',
	happenedOn: '2026-12-01',
	daysLate: 19,
	byUserId: 'adm_anil',
	bookedOn: '2026-12-01',
	laterInvoices: [],
	laterTaxINR: 0,
	status: 'to_look_at',
	seenBy: null,
	seenAt: null,
	...over,
});

function setup(items: KeyedLateEntry[] = [], meanwhile: string[] = []) {
	const audit: AuditLog[] = [];
	const store = {
		page: vi.fn(async (_filter: KeyedLateFilter) => ({
			items,
			total: items.length,
			groups: [
				{ kind: 'money' as const, status: 'to_look_at' as const, count: 2 },
				{ kind: 'delivery' as const, status: 'seen' as const, count: 1 },
			],
		})),
		waiting: vi.fn(async ({ ids }: KeyedLateScope & { ids?: readonly string[] }) =>
			items
				.filter((item) => item.status === 'to_look_at' && ids?.includes(item.id))
				.map(({ id, number }) => ({ id, number })),
		),
		countWaiting: vi.fn(async (_scope: KeyedLateScope) => 7),
		markSeen: vi.fn(async (ids: readonly string[]) => ids.filter((id) => !meanwhile.includes(id))),
	};
	const people = {
		nameOf: vi.fn(async (id: string) => ({ adm_anil: 'Anil Dutta', adm_meera: 'Meera Sharma' })[id] ?? id),
		roleOf: vi.fn(async (id: string) => (id === 'adm_anil' ? 'Store manager' : null)),
	};
	const service = new KeyedLateService(
		store,
		{ get: async () => DateRulesSettings.parse({}) },
		{ list: async () => [{ id: 'loc_shop', name: 'Hatibagan store' }] as never },
		people as never,
		{ append: async (row) => (audit.push(row), row) },
		{ withTransaction: async (work) => work({} as never) },
	);
	return { service, controller: new KeyedLateController(service), store, people, audit };
}
const query = (over: Partial<KeyedLateQuery> = {}) =>
	KeyedLateQuery.parse({ from: '2026-11-27', to: '2026-12-26', ...over });

describe('the list', () => {
	it('is asked for by the days in India, today’s levels and the locations the person sees', async () => {
		const { controller, store } = setup();
		const list = await controller.list(query({ search: 'bose', page: 2 }), shopOnly);
		expect(store.page).toHaveBeenCalledWith({
			levels: LEVELS,
			places: { every: false, ids: ['loc_shop'] },
			// 27 November begins at half past six the evening before in UTC; 26 December ends with its last moment.
			from: '2026-11-26T18:30:00.000Z',
			before: '2026-12-26T18:30:00.000Z',
			chip: 'to_look_at',
			search: 'bose',
			page: 2,
			pageSize: 30,
		});
		expect(list).toMatchObject({ items: [], total: 0, counts: { to_look_at: 2, money: 2, seen: 1, all: 3 } });
		await controller.list(query({ location: 'loc_bar' }), everywhere);
		expect(store.page.mock.lastCall?.[0].places).toEqual({ every: false, ids: ['loc_bar'] });
		await controller.list(query(), everywhere);
		expect(store.page.mock.lastCall?.[0].places).toEqual(EVERY_PLACE);
	});

	it('names each person once a page, the location, and the books’ day only where it is another', async () => {
		const { service, people } = setup([
			entry('a'),
			entry('b', { bookedOn: '2026-12-05', locationId: 'loc_gone', reason: 'Bill lost in the post' }),
			entry('c', {
				kind: 'delivery',
				what: 'shipped',
				byUserId: null,
				amountPaise: null,
				locationId: null,
				bookedOn: null,
				laterInvoices: [{ number: 'INV/7', date: '2026-12-03' }],
				laterTaxINR: 47.62,
				status: 'seen',
				seenBy: 'adm_meera',
				seenAt: '2026-12-21T05:00:00.000Z',
			}),
		]);
		const { items } = await service.list(query(), everywhere);
		expect(items[0]).toEqual({
			id: 'a',
			kind: 'money',
			what: 'supplierPayment',
			documentId: 'pay_1',
			number: 'PV/a',
			voucherId: 'jv_1',
			party: 'Bose & Co',
			amountINR: 18_250.5,
			place: 'Hatibagan store',
			keyedAt: '2026-12-20T10:00:00.000Z',
			happenedOn: '2026-12-01',
			daysLate: 19,
			by: 'Anil Dutta',
			role: 'Store manager',
			booksOn: null,
			reason: null,
			beforeInvoice: null,
			status: 'to_look_at',
			seenBy: null,
			seenAt: null,
		});
		expect(items[1]).toMatchObject({ booksOn: '2026-12-05', place: null, reason: 'Bill lost in the post' });
		expect(items[2]).toMatchObject({
			amountINR: null,
			place: null,
			by: null,
			role: null,
			booksOn: null,
			beforeInvoice: { invoices: [{ number: 'INV/7', date: '2026-12-03' }], taxINR: 47.62 },
			seenBy: 'Meera Sharma',
			seenAt: '2026-12-21T05:00:00.000Z',
		});
		expect(people.nameOf.mock.calls).toEqual([['adm_anil'], ['adm_meera']]);
	});

	it('counts for the menu what is still to look at in the person’s own locations', async () => {
		const { controller, store } = setup();
		expect(await controller.waiting(shopOnly)).toEqual({ count: 7 });
		expect(store.countWaiting).toHaveBeenCalledWith({ levels: LEVELS, places: shopOnly.see });
	});
});

describe('Seen', () => {
	it('marks what is still to look at, with a line of the audit log for each, by the person who pressed it', async () => {
		const { service, store, audit } = setup([entry('a'), entry('b'), entry('c', { status: 'undone' })]);
		expect(await service.seen({ ids: ['a', 'b', 'c', 'gone'] }, shopOnly, accountant, NOW)).toEqual({ marked: 2 });
		expect(store.waiting).toHaveBeenCalledWith({
			levels: LEVELS,
			places: shopOnly.see,
			ids: ['a', 'b', 'c', 'gone'],
		});
		expect(store.markSeen).toHaveBeenCalledWith(
			['a', 'b'],
			{ by: 'adm_meera', at: NOW.toISOString() },
			expect.anything(),
		);
		expect(audit.map(({ entityId, metadata }) => [entityId, metadata])).toEqual([
			['a', { number: 'PV/a' }],
			['b', { number: 'PV/b' }],
		]);
		expect(audit[0]).toMatchObject({
			action: 'accounts.keyed_late.seen',
			entityType: 'auditLog',
			actorUserId: 'adm_meera',
			createdAt: NOW.toISOString(),
		});
	});

	it('leaves no line for what somebody else marked meanwhile, and does nothing when nothing is left', async () => {
		const raced = setup([entry('a'), entry('b')], ['a']);
		expect(await raced.controller.seen({ ids: ['a', 'b'] }, everywhere, accountant)).toEqual({ marked: 1 });
		expect(raced.audit.map(({ entityId }) => entityId)).toEqual(['b']);
		const none = setup([entry('a', { status: 'seen' })]);
		expect(await none.service.seen({ ids: ['a'] }, everywhere, undefined, NOW)).toEqual({ marked: 0 });
		expect([none.store.markSeen.mock.calls, none.audit]).toEqual([[], []]);
	});

	it('names nobody when the session names nobody', async () => {
		const { service, audit } = setup([entry('a')]);
		await service.seen({ ids: ['a'] }, everywhere, undefined, NOW);
		expect(audit[0]?.actorUserId).toBeNull();
	});
});
