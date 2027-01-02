import {
	DEFAULT_DOCUMENT_NUMBERING,
	type PaperBook,
	type PaperBookWrite,
	type PaperLeaf,
	type PaperLeavesQuery,
} from '@saha-textile/contracts';
import {
	PaperLeafOutsideError,
	PaperLeafTakenError,
	PaperPrefixTakenError,
	type PlaceReach,
	StaleRevisionError,
	tallyOf,
} from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import type { AuthenticatedPrincipal } from '../src/auth/session.guard';
import { PaperBooksController } from '../src/orders-setup/paper-books.controller';
import { PaperBooksService } from '../src/orders-setup/paper-books.service';

/**
 * Paper invoice books (date rules, version 2, approved 26 Dec 2026, pictures 1, 2 and 5): who sets a book up and which
 * numbers it may have, what the list and the leaves page show, and a leaf cancelled once. The store refuses a second
 * book on a prefix, an older revision and a second line for a leaf, as the Mongo one does.
 */

const WB = { id: 'gst_wb', gstin: '19DBYPS6736R1ZZ', stateCode: '19' };
const MH = { id: 'gst_mh', gstin: '27DBYPS6736R1ZY', stateCode: '27' };
const place = (id: string, name: string, over: object = {}) => ({
	id,
	name,
	active: true,
	store: true,
	stateCode: '19',
	gstRegistrationId: null,
	...over,
});
const PLACES = [
	place('loc_mad', 'Madhyamgram'),
	place('loc_bar', 'Barasat'),
	place('loc_mum', 'Mumbai', { stateCode: '27', gstRegistrationId: 'gst_mh' }),
	place('loc_del', 'Delhi', { stateCode: '07' }),
	place('loc_dep', 'Depot', { store: false }),
	place('loc_old', 'Closed shop', { active: false }),
];
const NOW = new Date('2026-12-14T06:00:00.000Z');
const EVERYWHERE: PlaceReach = { see: { every: true }, act: { every: true } };

const boss = {
	userId: 'adm_boss',
	permissions: ['setting.index', 'setting.edit', 'order.create', 'cash.count'],
} as unknown as AuthenticatedPrincipal;
const counter = {
	userId: 'adm_asha',
	permissions: ['order.create', 'cash.count'],
} as unknown as AuthenticatedPrincipal;
const accountant = { userId: 'adm_acc', permissions: ['accounts.index'] } as unknown as AuthenticatedPrincipal;

const book = (over: Partial<PaperBook> = {}): PaperBook => ({
	id: 'pb_hb',
	locationId: 'loc_mad',
	gstRegistrationId: 'gst_wb',
	prefix: 'HB/',
	firstLeaf: 1,
	lastLeaf: 100,
	digits: 4,
	started: false,
	revision: 0,
	createdAt: '2026-11-20T05:00:00.000Z',
	createdBy: 'adm_first',
	updatedAt: '2026-11-20T05:00:00.000Z',
	updatedBy: 'adm_first',
	...over,
});
const line = (leaf: number, over: object) => ({
	bookId: 'pb_hb',
	leaf,
	number: `HB/${String(leaf).padStart(4, '0')}`,
	at: '2026-12-14T05:00:00.000Z',
	by: 'adm_asha',
	...over,
});
const used = (leaf: number, over: object = {}) =>
	line(leaf, {
		state: 'used',
		orderId: `ord_${leaf}`,
		invoiceId: `inv_${leaf}`,
		reportedLater: false,
		...over,
	}) as PaperLeaf;
const cancelled = (leaf: number, over: object = {}) =>
	line(leaf, { state: 'cancelled', reason: 'Wrong price written', ...over }) as PaperLeaf;

const invoice = (over: object = {}) => ({
	orderNumber: 'ST-2611-100041',
	date: '2026-11-28',
	buyer: { name: 'Mitali Sen' },
	totalINR: 5250,
	...over,
});

interface Options {
	books?: PaperBook[];
	lines?: PaperLeaf[];
	invoices?: Record<string, object>;
	people?: Record<string, object>;
	/** Something another person does between this one's read and write. */
	meanwhile?: (books: PaperBook[], lines: PaperLeaf[]) => void;
}

function setup({ books = [], lines = [], invoices = {}, people = {}, meanwhile }: Options = {}) {
	const logged: { action: string; entityId: string | null; actorUserId: string | null; metadata: unknown }[] = [];
	const contexts: unknown[] = [];
	const register: { entry: unknown; context: unknown }[] = [];
	const taken = (one: PaperBook) => books.some((other) => other.id !== one.id && other.prefix === one.prefix);
	const store = {
		list: async () => books.map((one) => ({ ...one })),
		get: async (id: string) => books.find((one) => one.id === id) ?? null,
		insert: async (one: PaperBook) => {
			meanwhile?.(books, lines);
			if (taken(one)) throw new PaperPrefixTakenError(one.prefix);
			books.push(one);
		},
		update: async (one: PaperBook, revision: number) => {
			meanwhile?.(books, lines);
			const at = books.findIndex((other) => other.id === one.id);
			if (books[at]?.revision !== revision) throw new StaleRevisionError('paperBook', one.id);
			if (taken(one)) throw new PaperPrefixTakenError(one.prefix);
			return (books[at] = { ...one, revision: revision + 1 });
		},
		tallies: async () =>
			new Map(
				[...new Set(lines.map((one) => one.bookId))].map((id) => [
					id,
					tallyOf(lines.filter((one) => one.bookId === id)),
				]),
			),
		leaves: async (id: string) => lines.filter((one) => one.bookId === id),
		leaf: async (id: string, leaf: number) => lines.find((one) => one.bookId === id && one.leaf === leaf) ?? null,
		write: async (one: PaperLeaf, context: unknown) => {
			contexts.push(context);
			meanwhile?.(books, lines);
			const now = books.find((other) => other.id === one.bookId);
			if (!now || one.leaf > now.lastLeaf) throw new PaperLeafOutsideError(one.bookId, one.leaf);
			const there = lines.find((other) => other.bookId === one.bookId && other.leaf === one.leaf);
			if (there) throw new PaperLeafTakenError(there);
			lines.push(one);
		},
	};
	const service = new PaperBooksService(
		store as never,
		{ get: async () => DEFAULT_DOCUMENT_NUMBERING } as never,
		{ list: async () => PLACES } as never,
		{ listRegistrations: async () => [WB, MH] } as never,
		{ home: async () => WB } as never,
		{ get: async (id: string) => invoices[id] ?? null } as never,
		{ findById: async (id: string) => people[id] ?? null } as never,
		{
			append: async (entry: (typeof logged)[number], context?: unknown) => {
				contexts.push(context);
				logged.push(entry);
			},
		} as never,
		{ withTransaction: async (work: (context: unknown) => unknown) => work('tx') } as never,
		{ isAdministrator: async (id: string) => id === 'adm_boss' } as never,
		{ keepFound: async (entry: unknown, context: unknown) => register.push({ entry, context }) } as never,
		// The entry of the invoice whose voucher this is: moved on to 1 December.
		{ getVoucher: async (id: string) => (id === 'jv_dec' ? { id, date: '2026-12-01' } : null) } as never,
	);
	return { service, books, lines, logged, contexts, register };
}

const write = (over: Partial<PaperBookWrite> = {}): PaperBookWrite => ({
	locationId: 'loc_mad',
	prefix: 'HB/',
	first: '0001',
	last: '0100',
	revision: null,
	...over,
});
const query = (over: Partial<PaperLeavesQuery> = {}): PaperLeavesQuery => ({
	tab: 'all',
	page: 1,
	pageSize: 20,
	...over,
});

/** What a refusal says: its status, code, field and figures. */
async function refusal(work: Promise<unknown>) {
	const error = (await work.then(
		() => null,
		(e: unknown) => e,
	)) as { status: number; response: { issues: { path: string; code: string; params?: object }[] } } | null;
	const issue = error?.response.issues[0];
	return error && { status: error.status, code: issue?.code, path: issue?.path, params: issue?.params };
}

describe('the list of books', () => {
	it('counts the leaves of each book and names its shop, its GSTIN and its first and last number', async () => {
		const { service } = setup({
			books: [
				book({ started: true, revision: 1 }),
				book({ id: 'pb_mu', prefix: 'MU-', locationId: 'loc_mum', gstRegistrationId: 'gst_mh' }),
			],
			lines: [used(1), used(2), cancelled(3), used(6)],
		});
		const view = await service.view(boss, EVERYWHERE);
		expect(view.books).toEqual([
			{
				id: 'pb_hb',
				locationId: 'loc_mad',
				locationName: 'Madhyamgram',
				gstin: WB.gstin,
				prefix: 'HB/',
				first: '0001',
				last: '0100',
				firstNumber: 'HB/0001',
				lastNumber: 'HB/0100',
				started: true,
				revision: 1,
				used: 3,
				cancelled: 1,
				missing: 2,
				unused: 94,
			},
			expect.objectContaining({ id: 'pb_mu', gstin: MH.gstin, used: 0, cancelled: 0, missing: 0, unused: 100 }),
		]);
	});

	it('offers the shops with a GSTIN to the Administrator role only', async () => {
		const { service } = setup();
		const view = await service.view(boss, EVERYWHERE);
		expect(view.canEdit).toBe(true);
		// Delhi has no registration, the depot sells at no counter and the closed shop sells no more.
		expect(view.shops).toEqual([
			{ locationId: 'loc_mad', name: 'Madhyamgram', gstin: WB.gstin },
			{ locationId: 'loc_bar', name: 'Barasat', gstin: WB.gstin },
			{ locationId: 'loc_mum', name: 'Mumbai', gstin: MH.gstin },
		]);
		const manager = { ...boss, userId: 'adm_manager' } as AuthenticatedPrincipal;
		for (const person of [manager, accountant, undefined])
			expect(await service.view(person, EVERYWHERE)).toEqual({ books: [], shops: [], canEdit: false });
	});

	it('shows only the books of the shops a person may look at', async () => {
		const { service } = setup({ books: [book(), book({ id: 'pb_bb', prefix: 'BB/', locationId: 'loc_bar' })] });
		const reach: PlaceReach = { see: { every: false, ids: ['loc_bar'] }, act: { every: false, ids: [] } };
		expect((await service.view(counter, reach)).books.map((row) => row.id)).toEqual(['pb_bb']);
	});

	it('still shows a book whose shop or registration is gone from the settings', async () => {
		const { service } = setup({ books: [book({ locationId: 'loc_gone', gstRegistrationId: 'gst_gone' })] });
		expect((await service.view(boss, EVERYWHERE)).books[0]).toMatchObject({ locationName: 'loc_gone', gstin: '' });
	});
});

describe('the books with a leaf missing, for the Worklist', () => {
	const seeing = (...ids: string[]) =>
		({ ...accountant, reach: { see: { every: false, ids }, act: { every: false, ids: [] } } }) as never;
	const BOOKS = [
		book(),
		book({ id: 'pb_bar', locationId: 'loc_bar', prefix: 'BR/' }),
		book({ id: 'pb_new', prefix: 'NW/' }),
		book({ id: 'pb_gone', locationId: 'loc_gone', prefix: 'GN/' }),
	];
	const of = (bookId: string, leaf: PaperLeaf) => ({ ...leaf, bookId });
	const LINES = () => [
		used(1),
		used(41),
		cancelled(43, { at: '2026-12-13T05:00:00.000Z' }),
		of('pb_bar', used(1)),
		of('pb_gone', cancelled(2)),
	];

	it('names the book, its shop, how many leaves, the first one and since when', async () => {
		const { service } = setup({ books: BOOKS, lines: LINES() });
		expect(await service.missing(seeing('loc_mad', 'loc_bar'))).toEqual([
			{
				id: 'pb_hb',
				shop: 'Madhyamgram',
				firstNumber: 'HB/0001',
				lastNumber: 'HB/0100',
				count: 40,
				first: 'HB/0002',
				since: '2026-12-13T05:00:00.000Z',
			},
		]);
	});

	it('goes with the last missing leaf, whichever way it is written down', async () => {
		const { service, lines } = setup({ books: [book()], lines: [used(1), used(4)] });
		const left = async () => (await service.missing(seeing('loc_mad'))).map(({ count, first }) => [count, first]);
		expect(await left()).toEqual([[2, 'HB/0002']]);
		lines.push(cancelled(2));
		expect(await left()).toEqual([[1, 'HB/0003']]);
		lines.push(used(3));
		expect(await left()).toEqual([]);
	});

	it('leaves out a book whose last missing leaf is written down between the two reads', async () => {
		const { service, lines } = setup({ books: [book()], lines: [used(1), used(3)] });
		const { leaves } = service['books'];
		vi.spyOn(service['books'], 'leaves').mockImplementation(async (id) => {
			lines.push(cancelled(2));
			return leaves(id);
		});
		expect(await service.missing(seeing('loc_mad'))).toEqual([]);
	});

	it('shows only the books of the shops a person may see, and names a shop that is gone by its id', async () => {
		const { service } = setup({ books: BOOKS, lines: LINES() });
		expect(await service.missing(seeing('loc_bar'))).toEqual([]);
		expect(await service.missing(undefined)).toEqual([]);
		const all = await service.missing({ ...accountant, reach: EVERYWHERE });
		expect(all.map(({ id, shop }) => [id, shop])).toEqual([
			['pb_hb', 'Madhyamgram'],
			['pb_gone', 'loc_gone'],
		]);
	});
});

describe('setting a book up', () => {
	it('takes the GSTIN of the shop, the zeros of the first leaf, and leaves an audit row', async () => {
		const { service, books, logged } = setup();
		const row = await service.save(null, write({ locationId: 'loc_mum', prefix: 'MU-' }), boss, NOW);
		expect(books).toEqual([
			{
				id: expect.stringMatching(/^pb_/),
				locationId: 'loc_mum',
				gstRegistrationId: 'gst_mh',
				prefix: 'MU-',
				firstLeaf: 1,
				lastLeaf: 100,
				digits: 4,
				started: false,
				revision: 0,
				createdAt: NOW.toISOString(),
				createdBy: 'adm_boss',
				updatedAt: NOW.toISOString(),
				updatedBy: 'adm_boss',
			},
		]);
		expect(row).toMatchObject({ id: books[0]?.id, lastNumber: 'MU-0100', used: 0, unused: 100 });
		expect(logged).toEqual([
			expect.objectContaining({
				action: 'paper_book.added',
				entityId: books[0]?.id,
				actorUserId: 'adm_boss',
				metadata: {
					after: { locationId: 'loc_mum', prefix: 'MU-', firstLeaf: 1, lastLeaf: 100, digits: 4 },
					before: null,
				},
			}),
		]);
	});

	it('is for the Administrator role, with the permission to edit settings', async () => {
		const { service, books } = setup();
		const manager = { ...boss, userId: 'adm_manager' } as AuthenticatedPrincipal;
		const readsOnly = { ...boss, permissions: ['setting.index'] } as unknown as AuthenticatedPrincipal;
		for (const person of [manager, readsOnly, counter, undefined])
			expect(await refusal(service.save(null, write(), person, NOW))).toMatchObject({
				status: 403,
				code: 'administrator_only',
			});
		expect(books).toEqual([]);
	});

	it('refuses a place without a GSTIN of its own, a depot, a closed shop and one that is not there', async () => {
		const { service } = setup();
		for (const locationId of ['loc_del', 'loc_dep', 'loc_old', 'loc_none'])
			expect(await refusal(service.save(null, write({ locationId }), boss, NOW))).toMatchObject({
				status: 400,
				code: 'shop_without_gstin',
				path: 'locationId',
			});
	});

	it('refuses the prefix of a series, of the order number and of another book, and one too close to them', async () => {
		const { service } = setup({ books: [book()] });
		const invoices = DEFAULT_DOCUMENT_NUMBERING.series.taxInvoice.prefix;
		for (const [prefix, code] of [
			[`${invoices}/`, 'prefix_used'],
			[DEFAULT_DOCUMENT_NUMBERING.order.prefix, 'prefix_used'],
			['HB-', 'prefix_used'],
			['HB2/', 'prefix_too_close'],
		] as const)
			expect(await refusal(service.save(null, write({ prefix }), boss, NOW))).toMatchObject({
				status: 400,
				code,
				path: 'prefix',
			});
		expect(
			await refusal(service.save(null, write({ prefix: 'HC/', first: '0100', last: '0001' }), boss, NOW)),
		).toEqual({ status: 400, code: 'last_before_first', path: 'prefix', params: {} });
	});

	it('two people adding the same prefix at once: one book, and the other is told', async () => {
		const { service, books, logged } = setup({ meanwhile: (all) => void all.push(book()) });
		expect(await refusal(service.save(null, write(), boss, NOW))).toEqual({
			status: 400,
			code: 'prefix_used',
			path: 'prefix',
			params: { prefix: 'HB/' },
		});
		expect(books).toHaveLength(1);
		expect(logged).toEqual([]);
	});

	it('an error of the store is passed on as it is', async () => {
		const { service } = setup({
			meanwhile: () => {
				throw new Error('the database is not answering');
			},
		});
		await expect(service.save(null, write(), boss, NOW)).rejects.toThrow('the database is not answering');
	});
});

describe('changing a book', () => {
	it('changes everything until its first leaf is entered, and keeps who set it up', async () => {
		const { service, books, logged } = setup({ books: [book({ revision: 2 })] });
		const row = await service.save(
			'pb_hb',
			write({ locationId: 'loc_mum', prefix: 'HA/', first: '201', last: '250', revision: 2 }),
			boss,
			NOW,
		);
		expect(books[0]).toMatchObject({
			gstRegistrationId: 'gst_mh',
			prefix: 'HA/',
			firstLeaf: 201,
			digits: 3,
			revision: 3,
			createdBy: 'adm_first',
			createdAt: '2026-11-20T05:00:00.000Z',
			updatedBy: 'adm_boss',
		});
		expect(row).toMatchObject({ firstNumber: 'HA/201', unused: 50, revision: 3 });
		expect(logged[0]).toMatchObject({
			action: 'paper_book.changed',
			metadata: {
				before: { locationId: 'loc_mad', prefix: 'HB/', firstLeaf: 1, lastLeaf: 100, digits: 4 },
				after: { locationId: 'loc_mum', prefix: 'HA/', firstLeaf: 201, lastLeaf: 250, digits: 3 },
			},
		});
	});

	it('once a leaf is entered, the numbers and the GSTIN stay; a shop of the same GSTIN may take the book over', async () => {
		const { service, books } = setup({ books: [book({ started: true, revision: 1 })], lines: [used(1)] });
		for (const change of [{ prefix: 'HA/' }, { first: '0002' }, { last: '0200' }, { first: '001', last: '100' }])
			expect(await refusal(service.save('pb_hb', write({ ...change, revision: 1 }), boss, NOW))).toMatchObject({
				status: 409,
				code: 'numbers_fixed',
				path: 'prefix',
			});
		expect(
			await refusal(service.save('pb_hb', write({ locationId: 'loc_mum', revision: 1 }), boss, NOW)),
		).toMatchObject({ status: 409, code: 'gstin_fixed', path: 'locationId' });
		const row = await service.save('pb_hb', write({ locationId: 'loc_bar', revision: 1 }), boss, NOW);
		expect(row).toMatchObject({ locationName: 'Barasat', started: true, used: 1, unused: 99 });
		expect(books[0]).toMatchObject({ locationId: 'loc_bar', started: true, revision: 2 });
	});

	it('refuses a book that is not there, one changed meanwhile, and one sent without its revision', async () => {
		const { service } = setup({ books: [book({ revision: 4 })] });
		expect(await refusal(service.save('pb_none', write(), boss, NOW))).toMatchObject({
			status: 404,
			code: 'paper_book_not_found',
		});
		for (const revision of [3, null])
			expect(await refusal(service.save('pb_hb', write({ revision }), boss, NOW))).toMatchObject({
				status: 409,
				code: 'stale_revision',
			});
	});
});

describe('the leaves of a book', () => {
	const lines = () => [used(1), used(2, { reportedLater: true }), cancelled(3), used(6), cancelled(7, { by: null })];
	const invoices = {
		inv_1: invoice(),
		inv_2: invoice({
			buyer: { name: 'Counter sale' },
			totalINR: 900,
			voucherId: 'jv_dec',
			reportedIn: '2026-12',
		}),
		inv_6: invoice({ date: '2026-12-01', orderNumber: 'ST-2612-100006' }),
	};
	const people = { adm_asha: { displayName: 'Asha Roy', email: 'asha@saha-textile.test' } };

	it('lists every leaf, newest first, with the missing ones and the leaves not used yet', async () => {
		const { service } = setup({ books: [book({ started: true })], lines: lines(), invoices, people });
		const view = await service.leaves('pb_hb', query(), counter, EVERYWHERE);
		expect(view).toMatchObject({
			tabs: { all: 7, missing: 2, cancelled: 2, later: 1 },
			tab: 'all',
			page: 1,
			pageSize: 20,
			total: 7,
			rest: { count: 93, first: 'HB/0008', last: 'HB/0100' },
			canAct: true,
			book: { used: 3, cancelled: 2, missing: 2, unused: 93 },
		});
		expect(view.leaves).toEqual([
			{
				state: 'cancelled',
				leaf: 7,
				number: 'HB/0007',
				reason: 'Wrong price written',
				byName: null,
				at: '2026-12-14T05:00:00.000Z',
			},
			expect.objectContaining({ state: 'used', leaf: 6, day: '2026-12-01', returnMonth: '2026-12' }),
			{ state: 'missing', leaf: 5, number: 'HB/0005', later: { number: 'HB/0006', state: 'used' } },
			{ state: 'missing', leaf: 4, number: 'HB/0004', later: { number: 'HB/0006', state: 'used' } },
			expect.objectContaining({ state: 'cancelled', leaf: 3, byName: 'Asha Roy' }),
			// The books and the return took it later: the day on the paper stays.
			expect.objectContaining({
				state: 'used',
				leaf: 2,
				day: '2026-11-28',
				buyer: null,
				amountINR: 900,
				booksOn: '2026-12-01',
				returnMonth: '2026-12',
				reportedLater: true,
			}),
			{
				state: 'used',
				leaf: 1,
				number: 'HB/0001',
				orderId: 'ord_1',
				orderNumber: 'ST-2611-100041',
				day: '2026-11-28',
				buyer: 'Mitali Sen',
				amountINR: 5250,
				booksOn: '2026-11-28',
				returnMonth: '2026-11',
				reportedLater: false,
			},
		]);
	});

	it('names no month for a leaf no return could take any more, and the leaf’s day when its entry is gone', async () => {
		const { service } = setup({
			books: [book({ started: true })],
			lines: [used(1, { reportedLater: true })],
			invoices: { inv_1: invoice({ voucherId: 'jv_gone', reportedIn: 'none', taxIn: 'none' }) },
		});
		const { leaves } = await service.leaves('pb_hb', query(), counter, EVERYWHERE);
		expect(leaves).toEqual([
			expect.objectContaining({ booksOn: '2026-11-28', returnMonth: null, reportedLater: true }),
		]);
	});

	it('names who cancelled a leaf by their email when they have no name, and by nothing when they are gone', async () => {
		const only = [cancelled(1), cancelled(2, { by: 'adm_gone' })];
		const { service } = setup({
			books: [book()],
			lines: only,
			people: { adm_asha: { displayName: '', email: 'asha@saha-textile.test' } },
		});
		const { leaves } = await service.leaves('pb_hb', query({ tab: 'cancelled' }), counter, EVERYWHERE);
		expect(leaves.map((leaf) => 'byName' in leaf && leaf.byName)).toEqual([null, 'asha@saha-textile.test']);
	});

	it('cancelling needs both permissions of a counter sale, at a shop the person works in', async () => {
		const { service } = setup({ books: [book()] });
		const looksOnly = { see: { every: true as const }, act: { every: false as const, ids: ['loc_bar'] } };
		const canAct = async (person: AuthenticatedPrincipal | undefined, reach: PlaceReach) =>
			(await service.leaves('pb_hb', query(), person, reach)).canAct;
		expect(await canAct(counter, EVERYWHERE)).toBe(true);
		expect(await canAct(counter, looksOnly)).toBe(false);
		expect(await canAct(accountant, EVERYWHERE)).toBe(false);
		expect(await canAct(undefined, EVERYWHERE)).toBe(false);
	});

	it('refuses a book that is not there, and never hides a leaf whose invoice is gone', async () => {
		const { service } = setup({ books: [book()], lines: [used(1)] });
		expect(await refusal(service.leaves('pb_none', query(), boss, EVERYWHERE))).toMatchObject({
			status: 404,
			code: 'paper_book_not_found',
		});
		await expect(service.leaves('pb_hb', query(), boss, EVERYWHERE)).rejects.toThrow(
			'Leaf HB/0001 names the invoice inv_1, which is not there',
		);
	});
});

describe('marking a leaf cancelled', () => {
	it('writes the leaf and its audit row in one transaction', async () => {
		const { service, lines, logged, contexts, register } = setup({ books: [book()] });
		await service.cancel('pb_hb', 40, 'Wrong price written', counter, NOW);
		// Table 13 counts it, as a cancelled leaf, in the month it was marked: 00:30 on 15 December in India.
		await service.cancel('pb_hb', 39, 'Torn leaf', undefined, new Date('2026-12-14T19:00:00.000Z'));
		expect(register).toEqual([
			{
				entry: {
					series: 'paperBook',
					scope: 'pb_hb',
					year: 'all',
					count: 40,
					number: 'HB/0040',
					day: '2026-12-14',
					holder: { kind: 'paperLeaf', id: 'pb_hb|40' },
					issuedBy: 'adm_asha',
					issuedAt: NOW.toISOString(),
					source: 'found',
				},
				context: 'tx',
			},
			{ entry: expect.objectContaining({ count: 39, day: '2026-12-15', issuedBy: null }), context: 'tx' },
		]);
		expect(lines).toEqual([
			{
				state: 'cancelled',
				bookId: 'pb_hb',
				leaf: 40,
				number: 'HB/0040',
				reason: 'Wrong price written',
				at: NOW.toISOString(),
				by: 'adm_asha',
			},
			expect.objectContaining({ leaf: 39, by: null }),
		]);
		expect(logged).toEqual([
			expect.objectContaining({
				action: 'paper_leaf.cancelled',
				entityId: 'pb_hb',
				actorUserId: 'adm_asha',
				metadata: { number: 'HB/0040', reason: 'Wrong price written' },
			}),
			expect.objectContaining({ actorUserId: null }),
		]);
		expect(contexts).toEqual(['tx', 'tx', 'tx', 'tx']);
	});

	it('refuses a leaf already cancelled, and one already entered, naming its order', async () => {
		const { service, logged } = setup({
			books: [book()],
			lines: [used(41), cancelled(42)],
			invoices: { inv_41: invoice() },
		});
		expect(await refusal(service.cancel('pb_hb', 42, 'Torn leaf', counter, NOW))).toEqual({
			status: 409,
			code: 'leaf_cancelled',
			path: 'leaf',
			params: { number: 'HB/0042' },
		});
		expect(await refusal(service.cancel('pb_hb', 41, 'Torn leaf', undefined, NOW))).toEqual({
			status: 409,
			code: 'leaf_used',
			path: 'leaf',
			params: { number: 'HB/0041', order: 'ST-2611-100041' },
		});
		expect(logged).toEqual([]);
	});

	it('refuses a leaf outside the book, also when the book was made shorter meanwhile', async () => {
		const params = { first: 'HB/0001', last: 'HB/0100' };
		const { service } = setup({ books: [book()] });
		for (const leaf of [0, 101])
			expect(await refusal(service.cancel('pb_hb', leaf, 'Torn leaf', counter, NOW))).toEqual({
				status: 400,
				code: 'leaf_outside_book',
				path: 'leaf',
				params,
			});
		const changed = setup({
			books: [book()],
			meanwhile: ([one]) => void (one && Object.assign(one, { lastLeaf: 50 })),
		});
		expect(await refusal(changed.service.cancel('pb_hb', 60, 'Torn leaf', counter, NOW))).toMatchObject({
			status: 400,
			code: 'leaf_outside_book',
		});
	});

	it('refuses a book that is not there, and passes on an error of the store', async () => {
		const { service } = setup({
			books: [book()],
			meanwhile: () => {
				throw new Error('the database is not answering');
			},
		});
		expect(await refusal(service.cancel('pb_none', 1, 'Torn leaf', counter, NOW))).toMatchObject({ status: 404 });
		await expect(service.cancel('pb_hb', 1, 'Torn leaf', counter, NOW)).rejects.toThrow('not answering');
	});
});

describe('a leaf a sale is entered from', () => {
	const open = (patch: Options = {}) => setup({ books: [book()], ...patch });

	it('is one of this shop’s book, with its number as printed and the GSTIN on the paper', async () => {
		expect(await open().service.leafToEnter('pb_hb', 41, 'loc_mad')).toEqual({
			book: book(),
			leaf: 41,
			number: 'HB/0041',
			registration: WB,
		});
	});

	it('is refused for another shop’s book, outside the book, and once it is entered or cancelled', async () => {
		const { service } = open({ lines: [used(41), cancelled(42)], invoices: { inv_41: invoice() } });
		for (const [id, shop] of [
			['pb_none', 'loc_mad'],
			['pb_hb', 'loc_bar'],
		] as const)
			expect(await refusal(service.leafToEnter(id, 1, shop))).toMatchObject({
				status: 404,
				code: 'paper_book_not_found',
			});
		expect(await refusal(service.leafToEnter('pb_hb', 101, 'loc_mad'))).toMatchObject({
			code: 'leaf_outside_book',
		});
		expect(await refusal(service.leafToEnter('pb_hb', 41, 'loc_mad'))).toMatchObject({
			code: 'leaf_used',
			params: { number: 'HB/0041', order: 'ST-2611-100041' },
		});
		expect(await refusal(service.leafToEnter('pb_hb', 42, 'loc_mad'))).toMatchObject({ code: 'leaf_cancelled' });
	});

	it('is refused once the shop is under another GSTIN than the one on the paper', async () => {
		const moved = open({ books: [book({ locationId: 'loc_mum' })] });
		expect(await refusal(moved.service.leafToEnter('pb_hb', 41, 'loc_mum'))).toEqual({
			status: 409,
			code: 'paper_book_other_gstin',
			path: 'paper.bookId',
			params: { gstin: WB.gstin },
		});
		// A GSTIN that is gone is named by nothing.
		const gone = open({ books: [book({ gstRegistrationId: 'gst_gone' })] });
		expect(await refusal(gone.service.leafToEnter('pb_hb', 41, 'loc_mad'))).toMatchObject({
			code: 'paper_book_other_gstin',
			params: { gstin: '' },
		});
	});

	const sale = { orderId: 'ord_41', orderNumber: 'ST-2611-100041', invoiceId: 'inv_41' };
	const leaf = {
		book: book(),
		leaf: 41,
		number: 'HB/0041',
		registration: { id: 'gst_wb', gstin: WB.gstin },
		day: '2026-11-28',
	};

	it('keeps its line, its register line and its audit row, all in the sale’s own transaction', async () => {
		const { service, lines, register, logged, contexts } = open();
		const context = { tx: 1 } as never;
		const at = NOW.toISOString();
		await service.entered(leaf, { ...sale, reportedIn: '2026-12' }, 'adm_asha', at, context);
		expect(lines).toEqual([
			{
				state: 'used',
				bookId: 'pb_hb',
				leaf: 41,
				number: 'HB/0041',
				orderId: 'ord_41',
				invoiceId: 'inv_41',
				reportedLater: true,
				at,
				by: 'adm_asha',
			},
		]);
		expect(register).toEqual([
			{
				entry: {
					series: 'paperBook',
					scope: 'pb_hb',
					year: 'all',
					count: 41,
					number: 'HB/0041',
					day: '2026-11-28',
					holder: { kind: 'taxInvoice', id: 'inv_41' },
					reportedIn: '2026-12',
					issuedBy: 'adm_asha',
					issuedAt: at,
					source: 'found',
				},
				context,
			},
		]);
		expect(logged).toEqual([
			expect.objectContaining({
				action: 'paper_leaf.entered',
				entityId: 'pb_hb',
				metadata: { number: 'HB/0041', orderNumber: 'ST-2611-100041' },
			}),
		]);
		expect(contexts).toEqual([context, context]);
	});

	it('tells the second of two people who enter it at the same moment which order has it', async () => {
		// It stopped at the bill's number, or at the pieces found for the same leaf.
		const { service } = open({ lines: [used(41)], invoices: { inv_41: invoice() } });
		for (const at of ['duplicate_tax_invoice', 'E11000 duplicate key error'])
			expect(await refusal(Promise.reject(await service.refusal(new Error(at), book(), 41)))).toMatchObject({
				status: 409,
				code: 'leaf_used',
				params: { number: 'HB/0041', order: 'ST-2611-100041' },
			});
		// While nobody else has the leaf, a fault stays what it is.
		const fault = new Error('duplicate_tax_invoice');
		expect(await service.refusal(fault, book(), 43)).toBe(fault);
	});

	it('names no return while its own month’s takes it', async () => {
		const { service, lines, register } = open();
		await service.entered(leaf, sale, null, NOW.toISOString(), {} as never);
		expect(lines).toMatchObject([{ reportedLater: false }]);
		expect(register[0]?.entry).not.toHaveProperty('reportedIn');
	});
});

describe('the routes', () => {
	it('hand the service the person, their places and what was sent', async () => {
		const books = { view: vi.fn(), save: vi.fn(), leaves: vi.fn(), cancel: vi.fn() };
		const controller = new PaperBooksController(books as never);
		controller.list(boss, EVERYWHERE);
		controller.add(write(), boss);
		controller.change('pb_hb', write({ revision: 1 }), boss);
		controller.leaves('pb_hb', query({ tab: 'missing' }), boss, EVERYWHERE);
		controller.cancel('pb_hb', 40, { reason: 'Torn leaf' }, counter);
		expect(books.view).toHaveBeenCalledWith(boss, EVERYWHERE);
		expect(books.save.mock.calls).toEqual([
			[null, write(), boss],
			['pb_hb', write({ revision: 1 }), boss],
		]);
		expect(books.leaves).toHaveBeenCalledWith('pb_hb', query({ tab: 'missing' }), boss, EVERYWHERE);
		expect(books.cancel).toHaveBeenCalledWith('pb_hb', 40, 'Torn leaf', counter);
	});
});
