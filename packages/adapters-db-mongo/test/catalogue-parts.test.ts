import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Schema } from 'mongoose';
import { afterAll, describe, expect, it } from 'vitest';

import { clusterLookup, readNebula, RUNTIME_CLUSTERS } from '../scripts/catalogue/clusters';
import { describeIndex, duration, fieldWords } from '../scripts/catalogue/index-words';
import {
	assertComplete,
	type CatalogueField,
	type CatalogueModel,
	compileFields,
	compileIndexes,
	exampleDocument,
	exportedModels,
	modelSourceFiles,
} from '../scripts/catalogue/models';
import {
	assertLinksSettled,
	collectionFromName,
	FIELD_LINKS,
	isIdField,
	pointedAtBy,
	resolveLinks,
	STEM_LINKS,
} from '../scripts/catalogue/references';
import {
	assertDefaultAnchors,
	operationHref,
	operationsByRoute,
	scalarSlugify,
} from '../scripts/catalogue/scalar-anchors';

/** A stand-in for a Mongoose model: a function carrying the three things the catalogue reads. */
function fakeModel(modelName: string, collectionName: string, schema: Schema): CatalogueModel {
	return Object.assign(function model() {}, { modelName, collection: { collectionName }, schema });
}

function field(path: string, overrides: Partial<CatalogueField> = {}): CatalogueField {
	return {
		path,
		type: 'String',
		required: false,
		select: 'included',
		default: undefined,
		enum: [],
		temporaryShape: false,
		sensitive: false,
		nested: false,
		...overrides,
	};
}

describe('catalogue models (C1)', () => {
	const folder = mkdtempSync(join(tmpdir(), 'catalogue-models-'));
	afterAll(() => rmSync(folder, { recursive: true, force: true }));

	it('finds every model among the exports, sorted by collection, and nothing else', () => {
		const schema = new Schema({ name: String });
		const found = exportedModels({
			ZetaModel: fakeModel('Zeta', 'zetas', schema),
			AlphaModel: fakeModel('Alpha', 'alphas', schema),
			NotAModelHelper: fakeModel('Helper', 'helpers', schema),
			PlainModel: { schema, collection: {}, modelName: 'Plain' },
			NoSchemaModel: Object.assign(() => undefined, { collection: {}, modelName: 'x' }),
			NoCollectionModel: Object.assign(() => undefined, { schema, modelName: 'x' }),
			NoNameModel: Object.assign(() => undefined, { schema, collection: {} }),
		});
		expect(found.map((entry) => entry.exportName)).toEqual(['AlphaModel', 'ZetaModel']);
	});

	it('reads which file declares each model', () => {
		writeFileSync(join(folder, 'b.model.ts'), 'export const BetaModel = model();\nexport const GammaModel = 1;\n');
		writeFileSync(join(folder, 'a.model.ts'), 'export const AlphaModel = model();\n');
		writeFileSync(join(folder, 'index.ts'), 'export const IndexModel = 1;\n');
		writeFileSync(join(folder, 'notes.md'), 'export const NotesModel = 1;\n');
		const sources = modelSourceFiles(folder, 'src/models');
		expect([...sources]).toEqual([
			['AlphaModel', 'src/models/a.model.ts'],
			['BetaModel', 'src/models/b.model.ts'],
			['GammaModel', 'src/models/b.model.ts'],
		]);
	});

	it('lists every field, inside sub-documents too, with its type, rules and default', () => {
		const schema = new Schema({
			name: { type: String, required: true },
			count: { type: Number, default: 2 },
			when: { type: Date, default: new Date(0) },
			made: { type: String, default: () => 'x' },
			status: { type: String, enum: ['a', undefined, 'b'] },
			tags: [String],
			loose: Schema.Types.Mixed,
			looseList: [Schema.Types.Mixed],
			secret: { type: String, select: false },
			lines: [new Schema({ variantId: String })],
			shipping: new Schema({ weightGrams: Number }, { _id: false }),
		});
		const fields = compileFields(schema);
		const byPath = new Map(fields.map((entry) => [entry.path, entry]));
		expect(byPath.has('__v')).toBe(false);
		expect(byPath.get('name')).toMatchObject({ type: 'String', required: true, nested: false });
		expect(byPath.get('when')?.default).toBe('1970-01-01T00:00:00.000Z');
		expect(byPath.get('made')?.default).toBe('<generated>');
		expect(byPath.get('status')?.enum).toEqual(['a', 'b']);
		expect(byPath.get('tags')).toMatchObject({ type: 'Array', elementType: 'String', temporaryShape: false });
		expect(byPath.get('loose')?.temporaryShape).toBe(true);
		expect(byPath.get('looseList')).toMatchObject({ elementType: 'Mixed', temporaryShape: true });
		expect(byPath.get('secret')).toMatchObject({ select: 'excluded-by-default', sensitive: true });
		expect(byPath.get('lines')?.elementType).toBe('Embedded');
		expect(byPath.get('lines[].variantId')?.nested).toBe(true);
		expect(byPath.has('lines[]._id')).toBe(false);
		expect(byPath.get('shipping')?.type).toBe('Embedded');
		expect(byPath.get('shipping.weightGrams')?.nested).toBe(true);
		expect(byPath.get('shipping')).not.toHaveProperty('elementType');
	});

	it('reads list element types the way older Mongoose releases kept them', () => {
		const paths = {
			old: { instance: 'Array', options: {}, caster: { instance: 'Number' } },
			bare: { instance: 'Array', options: {} },
			plain: { instance: 'String', options: { enum: 'not-a-list' } },
		};
		const fields = compileFields({ paths } as unknown as Schema);
		expect(fields.map((entry) => entry.elementType)).toEqual(['Number', undefined, undefined]);
		expect(fields[2]?.enum).toEqual([]);
	});

	it('makes an example document from the fields, leaving hidden ones out', () => {
		const fields = [
			field('_id'),
			field('name'),
			field('code', { default: 'X1' }),
			field('made', { default: '<generated>' }),
			field('status', { enum: ['open', 'shut'] }),
			field('tags', { type: 'Array' }),
			field('ok', { type: 'Boolean' }),
			field('at', { type: 'Date' }),
			field('any', { type: 'Mixed' }),
			field('n', { type: 'Number' }),
			field('secret', { sensitive: true }),
			field('box', { type: 'Embedded' }),
			field('box.width', { type: 'Number', nested: true }),
			field('box.pin', { sensitive: true, nested: true }),
			field('box.inner.deep', { nested: true }),
			field('lines[].id', { nested: true }),
		];
		expect(exampleDocument('Thing', fields)).toEqual({
			_id: '<document-id>',
			name: '<name>',
			code: 'X1',
			made: '<made>',
			status: 'open',
			tags: [],
			ok: false,
			at: '2026-01-01T00:00:00.000Z',
			any: '<shape pending>',
			n: 0,
			box: { width: 0 },
		});
	});

	it('stops when a hidden field would show in the example', () => {
		expect(() => exampleDocument('Thing', [field('pin'), field('pin', { sensitive: true })])).toThrow(
			'Thing example document contains hidden fields: pin',
		);
	});

	it('lists indexes with their keys and options', () => {
		const schema = new Schema({ code: String });
		schema.index({ code: 1 }, { unique: true });
		expect(compileIndexes(schema)).toMatchObject([{ keys: { code: 1 }, options: { unique: true } }]);
	});

	it('names every collection that lacks a description, a place on the map or a source, and stale notes', () => {
		const schema = new Schema({ name: String });
		const models = [
			{ exportName: 'OrderModel', model: fakeModel('Order', 'orders', schema) },
			{ exportName: 'CartModel', model: fakeModel('Cart', 'carts', schema) },
		];
		const base = {
			models,
			sources: new Map([
				['OrderModel', 'a.ts'],
				['CartModel', 'b.ts'],
			]),
			clusterOf: () => 'commerce',
			notesFile: 'notes.ts',
			clusterHelp: 'add a star',
		};
		expect(() => assertComplete({ ...base, notes: { orders: 'One order.', carts: 'One cart.' } })).not.toThrow();
		let message = '';
		try {
			assertComplete({
				...base,
				notes: { orders: ' ', gone: 'Old.' },
				sources: new Map([['OrderModel', 'a.ts']]),
				clusterOf: (collection) => (collection === 'orders' ? 'commerce' : undefined),
			});
		} catch (error) {
			message = (error as Error).message;
		}
		expect(message.split('\n')).toEqual([
			'The database catalogue is incomplete (4 missing, 1 left over). Nothing was built.',
			'  - orders (OrderModel) needs a one-line description in notes.ts',
			'  - carts (CartModel) needs a one-line description in notes.ts',
			'  - carts (CartModel) needs a place on the map: add a star',
			'  - carts (CartModel) needs a source file: no `export const` for it in src/models',
			'  - gone is described in notes.ts but no model writes to it',
		]);
	});
});

describe('catalogue clusters (C2)', () => {
	it('reads the Nebula file, filling what a star or cluster leaves out', () => {
		const nebula = readNebula({
			clusters: [
				{ id: 'commerce', label: 'Commerce', summary: 'Orders.' },
				{ id: 'other', label: 'Other' },
				'junk',
			],
			collections: [
				{ id: 'orders', cluster: 'commerce', references: ['carts'] },
				{ id: 'carts', cluster: 'commerce' },
				3,
			],
		});
		expect(nebula.clusters).toEqual([
			{ id: 'commerce', label: 'Commerce', summary: 'Orders.' },
			{ id: 'other', label: 'Other', summary: '' },
		]);
		expect(nebula.collections).toEqual([
			{ id: 'orders', cluster: 'commerce', references: ['carts'] },
			{ id: 'carts', cluster: 'commerce', references: [] },
		]);
	});

	it('refuses a Nebula file of another shape', () => {
		for (const raw of [null, [], { clusters: [] }, { clusters: {}, collections: [] }]) {
			expect(() => readNebula(raw)).toThrow('schema-nebula.json has no clusters or collections list.');
		}
	});

	it('places a collection by its star, else by the runtime list, and only in a known cluster', () => {
		const lookup = clusterLookup({
			clusters: [
				{ id: 'commerce', label: 'Commerce', summary: '' },
				{ id: 'identity-access', label: 'Identity', summary: '' },
			],
			collections: [
				{ id: 'orders', cluster: 'commerce' },
				{ id: 'ghosts', cluster: 'nowhere' },
			],
		});
		expect(lookup('orders')).toBe('commerce');
		expect(lookup('authRateLimits')).toBe(RUNTIME_CLUSTERS.authRateLimits);
		expect(lookup('releaseMarkers')).toBeUndefined();
		expect(lookup('ghosts')).toBeUndefined();
		expect(lookup('unknown')).toBeUndefined();
	});
});

describe('catalogue links (C3)', () => {
	const collections = new Set([
		'orders',
		'categories',
		'boxes',
		'productVariants',
		'mediaAssets',
		'addresses',
		'stock',
	]);

	it('knows an id field by its name', () => {
		expect(isIdField('customerId')).toBe(true);
		expect(isIdField('lines[].variantIds')).toBe(true);
		expect(isIdField('buyer.customerId')).toBe(true);
		expect(isIdField('_id')).toBe(false);
		expect(isIdField('Id')).toBe(false);
		expect(isIdField('paid')).toBe(false);
	});

	it('works out a collection from a field name, trying shorter endings and plural forms', () => {
		expect(collectionFromName('orderId', collections)).toBe('orders');
		expect(collectionFromName('parentCategoryId', collections)).toBe('categories');
		expect(collectionFromName('busIds', new Set(['buses']))).toBe('buses');
		expect(collectionFromName('addressId', collections)).toBe('addresses');
		expect(collectionFromName('stockId', collections)).toBe('stock');
		expect(collectionFromName('lines[].variantId', collections)).toBe(STEM_LINKS.variant);
		expect(collectionFromName('coverAssetId', collections)).toBe('mediaAssets');
		expect(collectionFromName('requestId', collections)).toBeUndefined();
	});

	it('settles every id field, from the list first, and reports the rest', () => {
		const models = [
			{
				collection: 'orders',
				fields: [
					field('_id'),
					field('userId'),
					field('categoryId'),
					field('requestId'),
					field('mysteryId'),
					field('name'),
				],
			},
			{ collection: 'categories', fields: [field('parentId'), field('kindId')] },
		];
		const links = {
			'orders.userId': { to: ['categories'] },
			'orders.requestId': { outside: 'an HTTP request' },
			'categories.parentId': { to: ['categories'] },
			'categories.kindId': { dependsOn: 'kind' },
			'orders.goneId': { to: ['orders'] },
			'categories.wrongId': { to: ['nowhere'] },
		};
		const resolved = resolveLinks(models, links);
		expect([...(resolved.byCollection.get('orders') ?? [])]).toEqual([
			['userId', { to: ['categories'] }],
			['categoryId', { to: ['categories'] }],
			['requestId', { note: 'Not one of ours: an HTTP request' }],
		]);
		expect(resolved.byCollection.get('categories')?.get('kindId')).toEqual({ note: 'Depends on kind' });
		expect(resolved.unresolved).toEqual(['orders.mysteryId']);
		expect(resolved.stale).toEqual(['categories.wrongId', 'orders.goneId']);
		expect(() => assertLinksSettled(resolved, 'references.ts')).toThrow(
			[
				'The database catalogue cannot place 1 id fields and has 2 out-of-date links. Nothing was built.',
				'  - orders.mysteryId: say what it points at in references.ts (a collection, outside, or dependsOn its kind field)',
				'  - categories.wrongId: listed in references.ts but the field or its target is gone',
				'  - orders.goneId: listed in references.ts but the field or its target is gone',
			].join('\n'),
		);
	});

	it('also stops for a listed link whose field is still there but whose target is gone', () => {
		const resolved = resolveLinks([{ collection: 'orders', fields: [field('userId')] }], {
			'orders.userId': { to: ['customers'] },
		});
		expect(resolved.stale).toEqual(['orders.userId']);
	});

	it('follows a listed link whatever its field is called, and asks nothing about other fields', () => {
		const resolved = resolveLinks(
			[
				{ collection: 'products', fields: [field('tags'), field('badges')] },
				{ collection: 'productTags', fields: [] },
			],
			{
				'products.tags': { to: ['productTags'] },
			},
		);
		expect([...(resolved.byCollection.get('products') ?? [])]).toEqual([['tags', { to: ['productTags'] }]]);
		expect(resolved.unresolved).toEqual([]);
		expect(resolved.stale).toEqual([]);
	});

	it('passes when everything is settled, using the shipped list by default', () => {
		const resolved = resolveLinks([{ collection: 'orders', fields: [field('orderId')] }]);
		expect(resolved.unresolved).toEqual([]);
		expect(() => assertLinksSettled({ ...resolved, stale: [] }, 'references.ts')).not.toThrow();
		expect(Object.keys(FIELD_LINKS).length).toBeGreaterThan(50);
	});

	it('lists, for each collection, the others pointing at it', () => {
		const incoming = pointedAtBy(
			new Map([
				[
					'orders',
					new Map([
						['customerId', { to: ['customers'] }],
						['note', { note: 'Depends on kind' }],
						['parentId', { to: ['orders'] }],
					]),
				],
				['carts', new Map([['customerId', { to: ['customers'] }]])],
			]),
		);
		expect([...incoming]).toEqual([['customers', ['carts', 'orders']]]);
	});
});

describe('catalogue indexes in words (C4)', () => {
	it('turns field names into words', () => {
		expect(fieldWords('orderNumber')).toBe('order number');
		expect(fieldWords('createdAt')).toBe('created');
		expect(fieldWords('buyer.customerId')).toBe('buyer customer');
		expect(fieldWords('lines[].variantIds')).toBe('lines variant');
		expect(fieldWords('totalINR')).toBe('total in rupees');
		expect(fieldWords('_id')).toBe('id');
	});

	it('says a length of time in the largest whole unit', () => {
		expect(duration(2_592_000)).toBe('30 days');
		expect(duration(86_400)).toBe('1 day');
		expect(duration(7_200)).toBe('2 hours');
		expect(duration(900)).toBe('15 minutes');
		expect(duration(90)).toBe('90 seconds');
		expect(duration(1)).toBe('1 second');
		expect(duration(0.5)).toBe('0.5 seconds');
	});

	it('describes unique, finding, expiring, searching and place indexes', () => {
		const dates = new Set(['createdAt']);
		expect(describeIndex({ keys: { orderNumber: 1 }, options: { unique: true } })).toEqual({
			kind: 'Unique',
			text: 'order number',
			declared: '{"orderNumber":1} {"unique":true}',
		});
		expect(describeIndex({ keys: { status: 1, createdAt: -1 }, options: {} }, dates)).toEqual({
			kind: 'Finds',
			text: 'status, then created, newest first',
			declared: '{"status":1,"createdAt":-1}',
		});
		expect(describeIndex({ keys: { totalINR: -1 }, options: {} }).text).toBe('total in rupees, highest first');
		expect(describeIndex({ keys: { createdAt: 1 }, options: { expireAfterSeconds: 2_592_000 } })).toMatchObject({
			kind: 'Expires',
			text: '30 days after created',
		});
		expect(describeIndex({ keys: { expiresAt: 1 }, options: { expireAfterSeconds: 0 } }).text).toBe(
			'at its expiry time',
		);
		expect(describeIndex({ keys: { absoluteExpiresAt: 1 }, options: { expireAfterSeconds: 0 } }).text).toBe(
			'at its absolute expiry time',
		);
		expect(describeIndex({ keys: { purgeAt: 1 }, options: { expireAfterSeconds: 0 } }).text).toBe(
			'at its purge time',
		);
		expect(describeIndex({ keys: {}, options: { expireAfterSeconds: 60 } }).text).toBe('1 minute after ');
		expect(describeIndex({ keys: { name: 'text', note: 'text' }, options: {} })).toMatchObject({
			kind: 'Searches',
			text: 'the words in name, note',
		});
		expect(describeIndex({ keys: { _fts: 1 }, options: { weights: { body: 1 } } }).text).toBe('the words in body');
		expect(describeIndex({ keys: { location: '2dsphere' }, options: {} })).toMatchObject({
			kind: 'Places',
			text: 'location',
		});
		expect(describeIndex({ keys: { spot: '2d' }, options: {} }).kind).toBe('Places');
		expect(describeIndex({ keys: { sku: 1 }, options: { sparse: true, unique: true } }).text).toBe('sku, when set');
	});

	it('says which documents a partial index covers', () => {
		const partial = (filter: unknown) =>
			describeIndex({ keys: { code: 1 }, options: { unique: true, partialFilterExpression: filter } }).text;
		expect(partial({ code: { $type: 'string' } })).toBe('code, when code is set');
		expect(partial({ code: { $gte: '' } })).toBe('code, when code is set');
		expect(partial({ total: { $gte: 0 } })).toBe('code, when total matches a condition');
		expect(partial({ code: { $exists: true } })).toBe('code, when code is set');
		expect(partial({ code: { $ne: null } })).toBe('code, when code is set');
		expect(partial({ status: { $in: ['open', 'held'] } })).toBe('code, when status is open or held');
		expect(partial({ total: { $gt: 5 } })).toBe('code, when total matches a condition');
		expect(partial({ revokedAt: null, active: true })).toBe('code, when revoked is not set and active is true');
		expect(partial({})).toBe('code');
		expect(partial('odd')).toBe('code');
	});
});

describe('catalogue links into the API reference (C5)', () => {
	const document = {
		openapi: '3.1.0',
		tags: [{ name: 'Orders & Returns' }],
		paths: {
			'/orders/{id}': {
				parameters: [],
				get: { operationId: 'getOrder', summary: 'One order', tags: ['Orders & Returns', 'Shop'] },
				patch: { tags: [] },
				delete: { operationId: 'hidden', 'x-internal': true },
				put: { operationId: 'ignored', 'x-scalar-ignore': true },
				post: null,
			},
		},
	};

	it('slugs a tag the way Scalar 1.76.0 does', () => {
		expect(scalarSlugify('  Orders & Returns!  ')).toBe('orders-returns');
		expect(scalarSlugify('Café_au lait--now')).toBe('café-au-lait-now');
	});

	it('links an operation under its first tag, or straight to it when it has none', () => {
		expect(operationHref(document, 'GET', '/orders/{id}', { tags: ['Orders & Returns'] })).toBe(
			'/api/reference/#tag/orders-returns/GET/orders/{id}',
		);
		expect(operationHref(document, 'POST', '/orders', {})).toBe('/api/reference/#POST/orders');
		expect(operationHref(document, 'GET', '/x', { 'x-internal': true })).toBeUndefined();
	});

	it('skips OpenAPI 3.2 label tags, which Scalar does not group by', () => {
		const labelled = { ...document, openapi: '3.2.0', tags: [{ name: 'Beta', kind: 'badge' }, { name: 'Orders' }] };
		expect(operationHref(labelled, 'GET', '/orders', { tags: ['Beta', 'Orders'] })).toBe(
			'/api/reference/#tag/orders/GET/orders',
		);
		expect(operationHref({ ...labelled, tags: undefined }, 'GET', '/a', { tags: ['Beta'] })).toBe(
			'/api/reference/#tag/beta/GET/a',
		);
	});

	it('indexes every operation by method and path', () => {
		const operations = operationsByRoute(document);
		expect([...operations.keys()]).toEqual([
			'GET /orders/{id}',
			'PATCH /orders/{id}',
			'DELETE /orders/{id}',
			'PUT /orders/{id}',
		]);
		expect(operations.get('GET /orders/{id}')).toEqual({
			operationId: 'getOrder',
			method: 'GET',
			path: '/orders/{id}',
			summary: 'One order',
			href: '/api/reference/#tag/orders-returns/GET/orders/{id}',
		});
		expect(operations.get('PATCH /orders/{id}')).toEqual({
			operationId: 'PATCH /orders/{id}',
			method: 'PATCH',
			path: '/orders/{id}',
			href: '/api/reference/#PATCH/orders/{id}',
		});
		expect(operations.get('DELETE /orders/{id}')).not.toHaveProperty('href');
	});

	it('stops when the reference is set up with its own link pattern', () => {
		expect(() => assertDefaultAnchors("createApiReference('#app', { url })", 'main.ts')).not.toThrow();
		expect(() => assertDefaultAnchors('{ pathRouting: {}, generateTagSlug: () => 1 }', 'main.ts')).toThrow(
			'main.ts sets generateTagSlug, pathRouting, so API reference links follow a different pattern.',
		);
	});
});
