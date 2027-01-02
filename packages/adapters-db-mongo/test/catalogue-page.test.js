// @vitest-environment jsdom
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
	bestMatch,
	changeRows,
	changesLead,
	changesNote,
	changesSummary,
	changeWords,
	CLUSTER_COLOURS,
	clusterRadius,
	collectionsWith,
	countsText,
	goneText,
	layoutMap,
	matches,
	newCollectionText,
	pathParts,
	relatedCollections,
	sampleLabel,
	samplesNote,
	splitLabel,
	typeWords,
	usedByRows,
} from '../catalogue/catalogue-view.js';

/** The catalogue page's own markup, as index.html has it. */
const SHELL = `
	<section class="observatory-controls">
		<input id="catalogue-search" type="search" />
		<div id="catalogue-counts"></div>
	</section>
	<div id="catalogue-map"></div>
	<article id="model-detail"></article>
`;

function field(path, overrides = {}) {
	return {
		path,
		type: 'String',
		required: false,
		default: undefined,
		enum: [],
		temporaryShape: false,
		sensitive: false,
		...overrides,
	};
}

function routes(count) {
	return Array.from({ length: count }, (_, index) => ({ method: 'GET', path: `/r/${index}` }));
}

/** Three collections in two clusters, one of them with more routes than the page shows at first. */
function payload() {
	return {
		counts: { currentModels: 3, fields: 7, indexes: 2 },
		clusters: [
			{ id: 'commerce', label: 'Commerce' },
			{ id: 'people', label: 'Identity, access and privacy records' },
		],
		routes: [
			{
				method: 'GET',
				path: '/orders',
				operationId: 'listOrders',
				summary: 'List orders',
				href: '/api/reference/#tag/orders/GET/orders',
			},
			{ method: 'POST', path: '/orders', operationId: 'createOrder' },
			{ method: 'DELETE', path: '/orders/{id}' },
			...routes(12),
		],
		jobs: [{ name: 'insights-refresh', schedule: 'every 2 min' }],
		models: [
			{
				collection: 'orders',
				model: 'Order',
				cluster: 'commerce',
				purpose: 'One order.',
				source: 'src/models/order.model.ts',
				fields: [
					field('customerId', { pointsAt: ['customers', 'ghosts'] }),
					field('entityId', { pointsAtNote: 'Depends on entityType' }),
					field('lines', { type: 'Array', elementType: 'Mixed', temporaryShape: true }),
					field('status', { enum: ['open', 'paid'] }),
				],
				indexes: [{ kind: 'Unique', text: 'order number', declared: '{"orderNumber":1} {"unique":true}' }],
				pointedAtBy: ['carts'],
				usedBy: { routes: Array.from({ length: 15 }, (_, index) => index), jobs: [0] },
				example: { status: 'open' },
			},
			{
				collection: 'customers',
				model: 'Customer',
				cluster: 'people',
				purpose: 'One customer.',
				source: 'src/models/customer.model.ts',
				fields: [field('email', { required: true })],
				indexes: [],
				pointedAtBy: ['orders'],
				usedBy: { routes: [], jobs: [] },
				example: {},
			},
			{
				collection: 'carts',
				model: 'Cart',
				cluster: 'commerce',
				purpose: 'One cart.',
				source: 'src/models/cart.model.ts',
				fields: [
					field('orderId', { pointsAt: ['orders'] }),
					field('variantIds', { type: 'Array', pointsAt: ['variants'] }),
				],
				indexes: [{ kind: 'Finds', text: 'order', declared: '{"orderId":1}' }],
				pointedAtBy: [],
				usedBy: { routes: [1, 2], jobs: [] },
				example: {},
			},
		],
	};
}

describe('catalogue view logic', () => {
	it('splits long cluster labels into two lines', () => {
		expect(splitLabel('Commerce')).toEqual(['Commerce']);
		expect(splitLabel('Payments, FX & shipping configuration')).toEqual([
			'Payments, FX &',
			'shipping configuration',
		]);
		expect(splitLabel('Supercalifragilisticexpialidocious')).toEqual(['Supercalifragilisticexpialidocious']);
	});

	it('places clusters on a grid and stars inside them, the same way every time', () => {
		const data = payload();
		const map = layoutMap(data.clusters, data.models);
		expect(map.width).toBe(800);
		expect(map.clusters.map((cluster) => [cluster.id, cluster.count, cluster.colour])).toEqual([
			['commerce', 2, CLUSTER_COLOURS[0]],
			['people', 1, CLUSTER_COLOURS[1]],
		]);
		expect(map.stars.get('customers')).toEqual({ x: 300, y: 124, colour: CLUSTER_COLOURS[1], cluster: 'people' });
		expect(map.stars.get('orders')?.x).not.toBe(map.stars.get('carts')?.x);
		expect(layoutMap(data.clusters, data.models)).toEqual(map);
		expect(layoutMap([], []).height).toBe(206);
		expect(layoutMap(data.clusters, data.models, 1).height).toBe(382);
		expect(clusterRadius(27)).toBe(63);
		const many = Array.from({ length: 17 }, (_, index) => ({ id: `c${index}`, label: `C${index}` }));
		expect(layoutMap(many, []).clusters[16]?.colour).toBe(CLUSTER_COLOURS[0]);
	});

	it('words a field’s type, rules and default', () => {
		expect(typeWords(field('name', { required: true }))).toBe('string · required');
		expect(typeWords(field('status', { enum: ['a', 'b'] }))).toBe('a | b');
		expect(typeWords(field('step', { enum: [1, 2, 3, 4, 5, 6, 7, 8] }))).toBe('1 | 2 | 3 | 4 | 5 | 6 | … 2 more');
		expect(typeWords(field('tags', { type: 'Array', elementType: 'String' }))).toBe('list of strings');
		expect(typeWords(field('lines', { type: 'Array', elementType: 'Embedded' }))).toBe('list of objects');
		expect(typeWords(field('loose', { type: 'Array' }))).toBe('list of any shapes');
		expect(typeWords(field('ids', { type: 'Array', pointsAt: ['orders'] }))).toBe('list of ids');
		expect(typeWords(field('orderId', { pointsAt: ['orders'] }))).toBe('id');
		expect(typeWords(field('count', { type: 'Number', default: 0 }))).toBe('number · default 0');
		expect(typeWords(field('note', { default: null }))).toBe('string');
		expect(
			typeWords(field('designName', { copied: ['copied from giftCardDesigns.name, kept as it was that day'] })),
		).toBe('string · copied from giftCardDesigns.name, kept as it was that day');
		expect(typeWords(field('id', { default: '<generated>' }))).toBe('string · filled in automatically');
		expect(typeWords(field('hash', { sensitive: true }))).toBe('string · not returned unless asked for');
		expect(typeWords(field('blob', { type: 'Buffer' }))).toBe('binary');
		expect(typeWords(field('odd', { type: 'Int64' }))).toBe('int64');
	});

	it('splits a field path into the word pieces a narrow table wraps at', () => {
		expect(pathParts('shipsFromLocationId')).toEqual(['ships', 'From', 'Location', 'Id']);
		expect(pathParts('lines[].variantId')).toEqual(['lines[].', 'variant', 'Id']);
		expect(pathParts('subtotalINR')).toEqual(['subtotal', 'INR']);
		expect(pathParts('INRAmount')).toEqual(['INR', 'Amount']);
		expect(pathParts('step2Done')).toEqual(['step2', 'Done']);
		expect(pathParts('derivatives.role')).toEqual(['derivatives.', 'role']);
		expect(pathParts('_id')).toEqual(['_id']);
		expect(pathParts('trailing.')).toEqual(['trailing.']);
		for (const path of ['shipsFromLocationId', 'lines[].variantId', 'a.b.cD'])
			expect(pathParts(path).join('')).toBe(path);
	});

	it('matches a search on names, cluster, description, fields and values', () => {
		const [orders] = payload().models;
		expect(matches(orders, 'Commerce', '')).toBe(true);
		expect(matches(orders, 'Commerce', 'commerce')).toBe(true);
		expect(matches(orders, 'Commerce', 'customerid')).toBe(true);
		expect(matches(orders, 'Commerce', 'paid')).toBe(true);
		expect(matches(orders, 'Commerce', 'mixed')).toBe(true);
		expect(matches(orders, 'Commerce', 'nothing')).toBe(false);
	});

	it('counts collections, fields and indexes, and matches while searching', () => {
		const data = payload();
		expect(countsText(data)).toBe('3 collections · 7 fields · 2 indexes');
		expect(countsText(data, 3)).toBe('3 collections · 7 fields · 2 indexes');
		expect(countsText(data, 1)).toBe('1 of 3 collections match · 7 fields · 2 indexes');
	});

	it('picks the collection Enter opens, preferring a name match', () => {
		const data = payload();
		const labels = new Map(data.clusters.map((cluster) => [cluster.id, cluster.label]));
		expect(bestMatch(data.models, labels, 'cart')?.collection).toBe('carts');
		expect(bestMatch(data.models, labels, 'one order')?.collection).toBe('orders');
		expect(bestMatch(data.models, labels, 'nothing')).toBeUndefined();
	});

	it('gives a collection’s routes and jobs, and what it links to', () => {
		const data = payload();
		const [orders, customers] = data.models;
		const rows = usedByRows(data, orders);
		expect(rows.routes[0]).toMatchObject({ kind: 'route', method: 'GET', path: '/orders' });
		expect(rows.jobs).toEqual([{ kind: 'job', method: 'JOB', name: 'insights-refresh', schedule: 'every 2 min' }]);
		expect([...relatedCollections(orders)]).toEqual(['carts', 'customers', 'ghosts']);
		expect([
			...relatedCollections({ ...customers, fields: [field('selfId', { pointsAt: ['customers'] })] }),
		]).toEqual(['orders']);
	});
});

describe('sample documents (C6)', () => {
	it('names each document by its order number, SKU, name or id, else its place', () => {
		expect(sampleLabel({ orderNumber: 'ST-2510-000001', sku: 'X' }, 0)).toBe('ST-2510-000001');
		expect(sampleLabel({ title: { en: 'Katan Banarasi Saree', bn: 'শাড়ি' } }, 0)).toBe('Katan Banarasi Saree');
		expect(sampleLabel({ name: '   ', _id: 'cus_1' }, 0)).toBe('cus_1');
		expect(sampleLabel({ _id: 7 }, 0)).toBe('7');
		expect(sampleLabel({ _id: { $oid: '65a0c0ffee' } }, 0)).toBe('65a0c0ffee');
		expect(sampleLabel({ _id: { other: 1 } }, 2)).toBe('Document 3');
		expect(sampleLabel(null, 0)).toBe('Document 1');
		expect(sampleLabel({ displayName: 'x'.repeat(60) }, 0)).toHaveLength(40);
	});

	it('says how many, from where and when, in India time', () => {
		expect(samplesNote({ takenAt: '2026-12-02T20:00:00.000Z' }, 'orders', 3)).toBe(
			"3 orders from the sandbox's demo data, exported on 3 Dec 2026. Secret-looking fields read [hidden]. Never from the live database.",
		);
	});
});

/** C7: what changed since dev on 7 Nov 2026, as the build writes it. */
const BEFORE = {
	kind: 'before-first-release',
	ref: 'dev',
	commit: 'fc5454dccd04b2a9cd2cb028b89bae660107c7a4',
	at: '2026-11-07T20:51:51+05:30',
	note: 'pull request #6',
};
const RELEASE = {
	kind: 'release',
	ref: 'production-20261220-090000-89abcdef',
	commit: '89abcdef0000000000000000000000000000beef',
	at: '2026-12-20T03:30:00.000Z',
};

/** The three collections with their changes: orders changed in 13 ways, customers new, carts the same. */
function changedPayload() {
	const data = payload();
	const [orders, customers, carts] = data.models;
	orders.fields.push(...Array.from({ length: 11 }, (_, index) => field(`added${index}`)));
	orders.changes = {
		status: 'changed',
		added: Array.from({ length: 11 }, (_, index) => `added${index}`),
		removed: [field('total', { type: 'Number', required: true })],
		changed: [
			{
				path: 'status',
				before: field('status', { enum: ['open'] }),
				changes: [{ what: 'values', added: ['paid'], removed: [] }],
			},
		],
	};
	customers.changes = { status: 'new' };
	carts.changes = { status: 'same' };
	data.changes = {
		since: BEFORE,
		totals: { newCollections: 1, changedCollections: 1, sameCollections: 1, added: 11, removed: 1, changed: 1 },
		gone: [],
	};
	return data;
}

describe('changes since the last release (C7)', () => {
	it('says what the changes are counted from, before the first release and after it', () => {
		expect(changesLead(BEFORE)).toBe('Since dev · 7 Nov 2026 · nothing released yet');
		expect(changesLead(RELEASE)).toBe('Since the last release · 20 Dec 2026');
		expect(changesNote(BEFORE)).toBe(
			'Nothing has been released yet, so this compares with dev as it was on 7 Nov 2026 (commit fc5454dc, pull request #6). After the first live release it compares with the newest production release. Worked out from the models in the code at both points; no database is read.',
		);
		expect(changesNote(RELEASE)).toBe(
			'This compares with the newest production release, production-20261220-090000-89abcdef, of 20 Dec 2026 (commit 89abcdef). Worked out from the models in the code at both points; no database is read.',
		);
		expect(goneText([])).toBe('None gone');
		expect(goneText(['returns', 'wishlists'])).toBe('Gone: returns, wishlists');
	});

	it('counts a collection’s changes, and words a new one', () => {
		expect(changesSummary({ added: ['a', 'b'], removed: [], changed: [{}] })).toBe(
			'2 added · 0 removed · 1 changed',
		);
		expect(newCollectionText({ fields: [field('_id'), field('month')], indexes: [{}] })).toBe(
			'The whole collection is new since then: 2 fields, 1 index.',
		);
		expect(newCollectionText({ fields: [field('_id')], indexes: [] })).toBe(
			'The whole collection is new since then: 1 field, 0 indexes.',
		);
	});

	it('words each kind of change to a field', () => {
		const before = field('kind', { required: true, default: 'a' });
		const after = field('kind', { type: 'Array', elementType: 'String', sensitive: true });
		expect(changeWords({ what: 'values', added: ['store'], removed: [] })).toBe('allowed values + store');
		expect(changeWords({ what: 'values', added: [], removed: ['en', 'fr'] })).toBe('allowed values − en, fr');
		expect(changeWords({ what: 'values', added: [3], removed: [1, 2] })).toBe('allowed values + 3; − 1, 2');
		expect(changeWords({ what: 'required', from: false, to: true })).toBe('now required');
		expect(changeWords({ what: 'required', from: true, to: false })).toBe('no longer required');
		expect(changeWords({ what: 'hidden', from: false, to: true })).toBe('now not returned unless asked for');
		expect(changeWords({ what: 'hidden', from: true, to: false })).toBe('now returned');
		expect(changeWords({ what: 'default', from: undefined, to: 0 })).toBe('default none → 0');
		expect(changeWords({ what: 'default', from: '<generated>', to: null })).toBe(
			'default filled in automatically → none',
		);
		expect(changeWords({ what: 'type', from: 'String', to: 'Array of String' }, before, after)).toBe(
			'was string, now list of strings',
		);
	});

	it('lists removed fields first, then changed, then added, and finds the collections a filter lights', () => {
		const data = changedPayload();
		const rows = changeRows(data.models[0]);
		expect(rows.slice(0, 3)).toEqual([
			{ kind: 'REMOVED', path: 'total', words: 'was number · required' },
			{ kind: 'CHANGED', path: 'status', words: 'allowed values + paid' },
			{ kind: 'ADDED', path: 'added0', words: 'string' },
		]);
		expect(rows).toHaveLength(13);
		expect([...collectionsWith(data.models, 'new')]).toEqual(['customers']);
		expect([...collectionsWith(data.models, 'changed')]).toEqual(['orders']);
	});
});

describe('catalogue page', () => {
	let app;
	beforeAll(async () => {
		document.body.innerHTML = SHELL;
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => ({ ok: true, json: async () => payload() })),
		);
		app = await import('../catalogue/app.js');
		await vi.waitFor(() => expect(document.querySelector('.map-star')).not.toBeNull());
		expect(fetch).toHaveBeenCalledWith('./catalogue.json');
		vi.unstubAllGlobals();
	});
	beforeEach(() => {
		document.body.innerHTML = SHELL;
	});

	function mount(hash = '') {
		const location = { hash };
		const page = app.mountCatalogue(document, payload(), location);
		return { page, location };
	}

	const heading = () => document.querySelector('#model-detail h2')?.textContent;

	it('loads the catalogue when the page starts, and draws a star per collection', () => {
		mount();
		expect([...document.querySelectorAll('.map-star')].map((star) => star.getAttribute('data-collection'))).toEqual(
			['orders', 'carts', 'customers'],
		);
		expect(document.querySelectorAll('.map-cluster-label')).toHaveLength(3);
		expect(document.querySelector('.map-star title')?.textContent).toBe('orders · 4 fields · 1 indexes');
		expect(document.querySelector('#catalogue-map svg')?.getAttribute('viewBox')).toBe('0 0 800 206');
	});

	it('draws the map in two columns on a narrow screen', () => {
		Object.defineProperty(document.querySelector('#catalogue-map'), 'clientWidth', { value: 360 });
		mount();
		expect(document.querySelector('#catalogue-map svg')?.getAttribute('viewBox')).toBe('0 0 400 206');
		document.body.innerHTML = SHELL;
		Object.defineProperty(document.querySelector('#catalogue-map'), 'clientWidth', { value: 900 });
		mount();
		expect(document.querySelector('#catalogue-map svg')?.getAttribute('viewBox')).toBe('0 0 800 206');
	});

	it('says plainly when the catalogue cannot be loaded', async () => {
		await app.startCatalogue(document, async () => ({ ok: false, status: 404 }), { hash: '' });
		expect(document.querySelector('#model-detail')?.textContent).toBe(
			'The generated catalogue could not be loaded: Catalogue request failed with 404',
		);
		await app.startCatalogue(document, async () => ({ ok: true, json: async () => payload() }), { hash: '#carts' });
		expect(heading()).toBe('carts');
	});

	it('opens orders first, with its fields, links, indexes in words and what uses it', () => {
		mount();
		expect(heading()).toBe('orders');
		expect(document.querySelector('.eyebrow')?.textContent).toBe('Commerce');
		expect(document.querySelector('.limitation-panel')?.textContent).toBe('Fields without a fixed shapelines');
		expect(
			[...document.querySelectorAll('.field-target .collection-chip')].map((chip) => chip.textContent),
		).toEqual(['customers →', 'ghosts →']);
		expect(document.querySelector('.field-target .panel-note')?.textContent).toBe('Depends on entityType');
		expect(document.querySelector('tr[data-temporary="true"] .field-path')?.textContent).toBe('lines');
		const customerId = [...document.querySelectorAll('.field-path')].find(
			(cell) => cell.textContent === 'customerId',
		);
		expect([...(customerId?.querySelectorAll('.field-part') ?? [])].map((part) => part.textContent)).toEqual([
			'customer',
			'Id',
		]);
		expect(document.querySelector('.index-card')?.getAttribute('title')).toBe('{"orderNumber":1} {"unique":true}');
		expect(document.querySelector('.index-card')?.textContent).toBe('Uniqueorder number');
		expect(document.querySelectorAll('.map-links line')).toHaveLength(2);
		expect(document.querySelector('.map-star.is-selected')?.getAttribute('r')).toBe('7');
	});

	it('shows the sandbox’s sample documents between Used by and the example, one at a time', () => {
		const data = payload();
		data.samples = { database: 'saha_textile_sandbox', takenAt: '2026-12-03T06:00:00.000Z' };
		data.models[0].samples = [
			{ _id: 'ord_1', orderNumber: 'ST-2510-000001', passwordHash: '[hidden]' },
			{ _id: 'ord_2', orderNumber: 'ST-2511-000002' },
		];
		data.models[1].samples = [];
		app.mountCatalogue(document, data, { hash: '' });
		const titles = [...document.querySelectorAll('.catalogue-panel h2')].map((title) => title.textContent);
		expect(titles.slice(-3)).toEqual(['Used by', 'Sample documents', 'Example document']);
		const panel = document.querySelector('.sample-document')?.closest('.catalogue-panel');
		expect(panel?.querySelector('.panel-note')?.textContent).toContain('2 orders from the sandbox');
		const buttons = [...document.querySelectorAll('.sample-choices .collection-chip')];
		expect(buttons.map((button) => [button.textContent, button.getAttribute('aria-pressed')])).toEqual([
			['ST-2510-000001', 'true'],
			['ST-2511-000002', 'false'],
		]);
		expect(document.querySelector('.sample-document')?.textContent).toContain('"passwordHash": "[hidden]"');
		buttons[1]?.click();
		expect(document.querySelector('.sample-document')?.textContent).toContain('ST-2511-000002');
		expect(buttons.map((button) => button.getAttribute('aria-pressed'))).toEqual(['false', 'true']);

		document.body.innerHTML = SHELL;
		app.mountCatalogue(document, data, { hash: '#customers' });
		expect(document.querySelector('#model-detail')?.textContent).toContain(
			"The sandbox's demo data has none of these yet.",
		);
		document.body.innerHTML = SHELL;
		app.mountCatalogue(document, data, { hash: '#carts' });
		expect(document.querySelector('#model-detail')?.textContent).toContain(
			"The sandbox's demo data has none of these yet.",
		);
		document.body.innerHTML = SHELL;
		mount();
		expect([...document.querySelectorAll('.catalogue-panel h2')].map((title) => title.textContent)).not.toContain(
			'Sample documents',
		);
	});

	it('links each route to the API reference, and lists jobs after the routes', () => {
		mount();
		const rows = [...document.querySelectorAll('.used-row')];
		expect(rows).toHaveLength(13);
		const link = rows[0]?.querySelector('a.used-path');
		expect(link?.getAttribute('href')).toBe('/api/reference/#tag/orders/GET/orders');
		expect(link?.getAttribute('title')).toBe('List orders');
		expect(rows[1]?.querySelector('span.used-path')?.getAttribute('title')).toBe('createOrder');
		expect(rows[2]?.querySelector('.used-path')?.getAttribute('title')).toBe('Not in the API reference');
		expect(rows[2]?.querySelector('.used-method--delete')?.textContent).toBe('DELETE');
		expect(rows[12]?.textContent).toBe('JOBinsights-refresh, every 2 min');
		const more = [...document.querySelectorAll('button')].find(
			(button) => button.textContent === 'Show all 15 routes',
		);
		more?.click();
		expect(document.querySelectorAll('.used-row')).toHaveLength(16);
		expect(document.body.textContent).not.toContain('Show all');
	});

	it('moves between collections from a field chip, a back link, a star or the keyboard', () => {
		const { location } = mount();
		document.querySelector('#model-detail')?.setAttribute('data-x', '1');
		const scroll = vi.fn();
		document.querySelector('#model-detail').scrollIntoView = scroll;
		document.querySelector('.field-target .collection-chip')?.click();
		expect(heading()).toBe('customers');
		expect(location.hash).toBe('customers');
		expect(scroll).toHaveBeenCalledWith({ block: 'nearest' });
		expect(document.querySelector('.empty-state')?.textContent).toBe('No indexes besides the document id.');
		expect(document.body.textContent).toContain('No API route or job reaches this collection.');
		expect(document.querySelector('.limitation-panel')).toBeNull();
		document.querySelector('.chip-row .collection-chip')?.click();
		expect(heading()).toBe('orders');

		const star = document.querySelector('.map-star[data-collection="carts"]');
		star?.dispatchEvent(new MouseEvent('click'));
		expect(heading()).toBe('carts');
		expect(document.querySelectorAll('.used-row')).toHaveLength(2);
		const customers = document.querySelector('.map-star[data-collection="customers"]');
		customers?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }));
		expect(heading()).toBe('carts');
		customers?.dispatchEvent(new KeyboardEvent('keydown', { key: ' ' }));
		expect(heading()).toBe('customers');
		document
			.querySelector('.map-star[data-collection="orders"]')
			?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
		expect(heading()).toBe('orders');
	});

	it('follows the address, ignoring a change to the collection already open', () => {
		const { location, page } = mount('#carts');
		expect(heading()).toBe('carts');
		location.hash = '#customers';
		window.dispatchEvent(new HashChangeEvent('hashchange'));
		expect(heading()).toBe('customers');
		document.querySelector('#model-detail').textContent = 'kept';
		window.dispatchEvent(new HashChangeEvent('hashchange'));
		expect(document.querySelector('#model-detail')?.textContent).toBe('kept');
		expect(page.open('nowhere', false)).toBe('orders');
		const lonely = { ...payload(), models: payload().models.filter((model) => model.collection !== 'orders') };
		document.body.innerHTML = SHELL;
		expect(app.mountCatalogue(document, lonely, { hash: '#nowhere' }).open('missing', false)).toBe('customers');
	});

	it('dims stars that do not match a search, and opens the best match on Enter', () => {
		mount();
		const search = document.querySelector('#catalogue-search');
		search.value = ' CART ';
		search.dispatchEvent(new Event('input'));
		expect(document.querySelector('#catalogue-counts')?.textContent).toBe(
			'1 of 3 collections match · 7 fields · 2 indexes',
		);
		expect(document.querySelector('.map-star[data-collection="orders"]')?.getAttribute('fill-opacity')).toBe(
			'0.15',
		);
		expect(document.querySelector('.map-star[data-collection="carts"]')?.getAttribute('fill-opacity')).toBe('1');
		search.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }));
		expect(heading()).toBe('orders');
		search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
		expect(heading()).toBe('carts');
		search.value = 'nothing at all';
		search.dispatchEvent(new Event('input'));
		search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
		expect(heading()).toBe('carts');
		search.value = '';
		search.dispatchEvent(new Event('input'));
		search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
		expect(heading()).toBe('carts');
		expect(document.querySelector('#catalogue-counts')?.textContent).toBe('3 collections · 7 fields · 2 indexes');
	});
	it('shows each collection’s changes right under its heading, twelve lines at first (C7)', () => {
		app.mountCatalogue(document, changedPayload(), { hash: '' });
		const titles = [...document.querySelectorAll('.catalogue-panel h2')].map((title) => title.textContent);
		expect(titles.slice(0, 2)).toEqual(['Changes since the last release', 'Fields']);
		const panel = document.querySelector('.catalogue-panel');
		expect(panel?.querySelector('.panel-note')?.textContent).toContain('compares with dev as it was on 7 Nov 2026');
		expect(panel?.querySelector('.changes-summary')?.textContent).toBe('11 added · 1 removed · 1 changed');
		const rows = () => [...(panel?.querySelectorAll('.used-row') ?? [])];
		expect(rows()).toHaveLength(12);
		expect(rows()[0]?.querySelector('.used-method--delete')?.textContent).toBe('REMOVED');
		expect(rows()[0]?.textContent).toBe('REMOVEDtotal \u2002was number · required');
		expect(rows()[1]?.querySelector('.used-method--patch')?.textContent).toBe('CHANGED');
		expect(rows()[2]?.querySelector('.used-method--post')?.textContent).toBe('ADDED');
		const more = [...(panel?.querySelectorAll('button') ?? [])].find(
			(button) => button.textContent === 'Show all 13 changes',
		);
		more?.click();
		expect(rows()).toHaveLength(13);
		expect(panel?.textContent).not.toContain('Show all');

		document.body.innerHTML = SHELL;
		app.mountCatalogue(document, changedPayload(), { hash: '#customers' });
		expect(document.querySelector('.catalogue-panel .used-row')?.textContent).toBe(
			'NEWThe whole collection is new since then: 1 field, 0 indexes.',
		);
		expect(document.querySelector('.catalogue-panel .used-method--post')).not.toBeNull();

		document.body.innerHTML = SHELL;
		app.mountCatalogue(document, changedPayload(), { hash: '#carts' });
		expect(document.querySelector('.catalogue-panel .changes-line')?.textContent).toBe(
			'No field has been added, removed or changed since then.',
		);

		document.body.innerHTML = SHELL;
		const few = changedPayload();
		few.models[0].changes = { status: 'changed', added: ['added0'], removed: [], changed: [] };
		app.mountCatalogue(document, few, { hash: '' });
		const first = document.querySelector('.catalogue-panel');
		expect(first?.querySelectorAll('.used-row')).toHaveLength(1);
		expect(first?.textContent).not.toContain('Show all');

		document.body.innerHTML = SHELL;
		mount();
		expect(document.body.textContent).not.toContain('Changes since the last release');
		expect(document.querySelector('.catalogue-changes')).toBeNull();
	});

	it('lights only the new or the changed collections from the filters under the search (C7)', () => {
		const data = changedPayload();
		data.changes.gone = ['returns'];
		app.mountCatalogue(document, data, { hash: '' });
		const row = document.querySelector('.observatory-controls .catalogue-changes');
		expect([...(row?.children ?? [])].map((child) => child.textContent)).toEqual([
			'Since dev · 7 Nov 2026 · nothing released yet',
			'New collections · 1',
			'Changed · 1',
			'Gone: returns',
		]);
		const [fresh, changed] = [...(row?.querySelectorAll('button') ?? [])];
		const lit = () =>
			[...document.querySelectorAll('.map-star')]
				.filter((star) => star.getAttribute('fill-opacity') === '1')
				.map((star) => star.getAttribute('data-collection'));
		const counts = () => document.querySelector('#catalogue-counts')?.textContent;
		const pressed = () => [fresh, changed].map((button) => button?.getAttribute('aria-pressed'));
		expect(pressed()).toEqual(['false', 'false']);

		changed?.click();
		expect(lit()).toEqual(['orders']);
		expect(counts()).toBe('1 of 3 collections match · 7 fields · 2 indexes');
		expect(pressed()).toEqual(['false', 'true']);
		fresh?.click();
		expect(lit()).toEqual(['customers']);
		expect(pressed()).toEqual(['true', 'false']);

		const search = document.querySelector('#catalogue-search');
		search.value = 'cart';
		search.dispatchEvent(new Event('input'));
		expect(lit()).toEqual([]);
		expect(counts()).toBe('0 of 3 collections match · 7 fields · 2 indexes');
		search.value = '';
		search.dispatchEvent(new Event('input'));

		fresh?.click();
		expect(lit()).toEqual(['orders', 'carts', 'customers']);
		expect(pressed()).toEqual(['false', 'false']);
		expect(counts()).toBe('3 collections · 7 fields · 2 indexes');
	});
});
