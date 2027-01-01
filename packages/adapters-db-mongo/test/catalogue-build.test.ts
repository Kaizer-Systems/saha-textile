import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

import { todayInIndia } from '@saha-textile/core-domain';
import { Schema } from 'mongoose';
import { afterAll, describe, expect, it, vi } from 'vitest';

import * as modelExports from '../src/models/index';
import { buildCatalogue, rankRoutes, readSources, runFromCommandLine } from '../scripts/catalogue/build';
import type { Comparison } from '../scripts/catalogue/changes';
import { COLLECTION_NOTES } from '../scripts/catalogue/collection-notes';
import { hideSecretFields, readSampleExport } from '../scripts/catalogue/samples';
import type { OpenApiDocument } from '../scripts/catalogue/scalar-anchors';

/**
 * A small repository on disk with the folders the catalogue build reads: models, the API, core, the queue adapter,
 * the Schema Nebula file, the portal theme, the Scalar entry and the page's own files.
 */
const root = mkdtempSync(join(tmpdir(), 'catalogue-build-'));
const packageRoot = join(root, 'packages/adapters-db-mongo');
afterAll(() => rmSync(root, { recursive: true, force: true }));

function put(path: string, text: string): void {
	mkdirSync(dirname(join(root, path)), { recursive: true });
	writeFileSync(join(root, path), text);
}

put('packages/adapters-db-mongo/src/models/order.model.ts', 'export const OrderModel = model();\n');
put('packages/adapters-db-mongo/src/models/customer.model.ts', 'export const CustomerModel = model();\n');
put(
	'apps/api/src/orders/orders.controller.ts',
	`
@Controller('orders')
export class OrdersController {
	@Get() list() { return OrderModel.find(); }
	@Get() again() { return OrderModel.find(); }
	@Get('customers') customers() { return [CustomerModel.find(), OrderModel.find()]; }
	@Get('none') none() { return 1; }
	@Get('hidden') hidden() { return OrderModel.find(); }
	@Get('undocumented') undocumented() { return OrderModel.find(); }
}
export class Sweep {
	start() {
		setInterval(() => void this.tick(), 60000);
		setInterval(() => void this.idle(), 1000);
	}
	tick() { return [OrderModel.find(), CustomerModel.find()]; }
	idle() { return 1; }
}
`,
);
put('apps/api/src/orders/orders.controller.spec.ts', 'OrderModel.find();');
put('apps/api/src/orders/orders.test.ts', 'OrderModel.find();');
put('apps/api/src/types.d.ts', 'declare const x: number;');
put('apps/api/src/readme.md', '# not code');
put('packages/core-domain/src/index.ts', 'export const nothing = 1;');
put('packages/adapters-queue-bullmq/src/queue.ts', 'export const queue = 1;');
put('apps/developer-portal/src/css/nextgen-theme.css', ':root { --portal-canvas: #000; }');
put('apps/developer-portal-scalar/src/main.ts', "createApiReference('#app', { url: '/api/openapi.json' });");
put(
	'docs/_data/instruments/schema-nebula.json',
	JSON.stringify({
		clusters: [
			{ id: 'commerce', label: 'Commerce', summary: 'Orders and customers.' },
			{ id: 'empty', label: 'Empty', summary: 'Nothing modelled yet.' },
		],
		collections: [
			{ id: 'orders', cluster: 'commerce' },
			{ id: 'customers', cluster: 'commerce' },
		],
	}),
);
for (const file of ['index.html', 'app.js', 'catalogue-view.js', 'styles.css']) {
	put(
		`packages/adapters-db-mongo/catalogue/${file}`,
		file === 'index.html' ? '<title>Schema Observatory</title>' : '/* */',
	);
}
const openApi: OpenApiDocument = {
	openapi: '3.1.0',
	paths: {
		'/orders': { get: { operationId: 'listOrders', summary: 'List orders', tags: ['Orders'] } },
		'/orders/customers': { get: { operationId: 'orderCustomers', tags: ['Orders'] } },
		'/orders/hidden': { get: { operationId: 'hiddenOrders', 'x-internal': true } },
	},
};
put('openapi.json', JSON.stringify(openApi));

const orderSchema = new Schema({ userId: String, customerId: String, status: String, createdAt: Date });
orderSchema.index({ status: 1, createdAt: -1 });
function fakeModel(modelName: string, collectionName: string, schema: Schema) {
	return Object.assign(function model() {}, { modelName, collection: { collectionName }, schema });
}
const catalogue = {
	exports: {
		OrderModel: fakeModel('Order', 'orders', orderSchema),
		CustomerModel: fakeModel('Customer', 'customers', new Schema({ name: String, guestId: String })),
	},
	notes: { orders: 'One order.', customers: 'One customer.' },
	links: { 'orders.userId': { to: ['customers'] }, 'customers.guestId': { outside: 'a guest browser' } },
	// C7 reads the code history; these runs have none, so they leave Changes out unless a test gives a comparison.
	comparison: null,
};

/** C7: orders had a `total` and no `customerId` at the last release; customers did not exist; returns is gone. */
const comparison: Comparison = {
	since: {
		kind: 'release',
		ref: 'production-20261220-090000-89abcdef',
		commit: '89abcdef0000000000000000000000000000beef',
		at: '2026-12-20T09:00:00+05:30',
	},
	fields: {
		orders: {
			exportName: 'OrderModel',
			fields: [
				{
					path: 'userId',
					type: 'String',
					required: false,
					select: 'included',
					default: undefined,
					enum: [],
					temporaryShape: false,
					sensitive: false,
					nested: false,
				},
				{
					path: 'status',
					type: 'String',
					required: true,
					select: 'included',
					default: undefined,
					enum: [],
					temporaryShape: false,
					sensitive: false,
					nested: false,
				},
				{
					path: 'total',
					type: 'Number',
					required: false,
					select: 'included',
					default: undefined,
					enum: [],
					temporaryShape: false,
					sensitive: false,
					nested: false,
				},
			],
		},
		returns: { exportName: 'ReturnModel', fields: [] },
	},
};

describe('the catalogue build', () => {
	it('reads every TypeScript source under the API, core, adapter and queue folders, tests left out', async () => {
		const files = (await readSources(root)).map((source) => `${source.layer} ${source.file}`);
		expect(files).toEqual([
			'api apps/api/src/orders/orders.controller.ts',
			'adapter packages/adapters-db-mongo/src/models/customer.model.ts',
			'adapter packages/adapters-db-mongo/src/models/order.model.ts',
			'queue packages/adapters-queue-bullmq/src/queue.ts',
			'core packages/core-domain/src/index.ts',
		]);
	});

	it('puts every collection, its links, indexes in words and what uses it in one document', async () => {
		const payload = buildCatalogue({
			...catalogue,
			repositoryRoot: root,
			nebula: JSON.parse(readFileSync(join(root, 'docs/_data/instruments/schema-nebula.json'), 'utf8')),
			sources: await readSources(root),
			openApi,
			scalarEntry: readFileSync(join(root, 'apps/developer-portal-scalar/src/main.ts'), 'utf8'),
			today: '2026-12-02',
		});
		expect(payload.generatedAt).toBe('2026-12-02');
		expect(payload.counts).toEqual({
			currentModels: 2,
			fields: 8,
			indexes: 1,
			links: 2,
			routes: 4,
			linkedRoutes: 2,
			jobs: 1,
			temporaryShapes: 0,
		});
		expect(payload.clusters).toEqual([{ id: 'commerce', label: 'Commerce', summary: 'Orders and customers.' }]);
		expect(payload.routes).toEqual([
			{
				method: 'GET',
				path: '/orders',
				operationId: 'listOrders',
				summary: 'List orders',
				href: '/api/reference/#tag/orders/GET/orders',
			},
			{
				method: 'GET',
				path: '/orders/customers',
				operationId: 'orderCustomers',
				href: '/api/reference/#tag/orders/GET/orders/customers',
			},
			{ method: 'GET', path: '/orders/hidden', operationId: 'hiddenOrders' },
			{ method: 'GET', path: '/orders/undocumented' },
		]);
		expect(payload.jobs).toEqual([{ name: 'Sweep.tick', schedule: 'every 1 min' }]);
		const [customers, orders] = payload.models;
		expect(orders).toMatchObject({
			model: 'Order',
			collection: 'orders',
			cluster: 'commerce',
			purpose: 'One order.',
			source: 'packages/adapters-db-mongo/src/models/order.model.ts',
			pointedAtBy: [],
			usedBy: { routes: [0, 2, 3, 1], jobs: [0] },
		});
		expect(orders?.fields.find((field) => field.path === 'userId')).toMatchObject({ pointsAt: ['customers'] });
		expect(orders?.fields.find((field) => field.path === 'customerId')).toMatchObject({ pointsAt: ['customers'] });
		expect(orders?.indexes[0]).toMatchObject({ kind: 'Finds', text: 'status, then created, newest first' });
		expect(customers?.fields.find((field) => field.path === 'guestId')).toMatchObject({
			pointsAtNote: 'Not one of ours: a guest browser',
		});
		expect(customers).toMatchObject({ pointedAtBy: ['orders'], usedBy: { routes: [1], jobs: [0] } });
	});

	it('marks what changed in each collection since the last release (C7)', async () => {
		const payload = buildCatalogue({
			...catalogue,
			comparison,
			repositoryRoot: root,
			nebula: JSON.parse(readFileSync(join(root, 'docs/_data/instruments/schema-nebula.json'), 'utf8')),
			sources: await readSources(root),
		});
		expect(payload.changes).toEqual({
			since: comparison.since,
			totals: { newCollections: 1, changedCollections: 1, sameCollections: 0, added: 3, removed: 1, changed: 1 },
			gone: ['returns'],
		});
		const [customers, orders] = payload.models;
		expect(customers?.changes).toEqual({ status: 'new' });
		expect(orders?.changes).toMatchObject({
			status: 'changed',
			added: ['customerId', 'createdAt', '_id'],
			removed: [{ path: 'total', type: 'Number' }],
			changed: [{ path: 'status', changes: [{ what: 'required', from: true, to: false }] }],
		});
		const plain = buildCatalogue({
			...catalogue,
			repositoryRoot: root,
			nebula: JSON.parse(readFileSync(join(root, 'docs/_data/instruments/schema-nebula.json'), 'utf8')),
			sources: await readSources(root),
		});
		expect(plain.changes).toBeNull();
		expect(plain.models[0]).not.toHaveProperty('changes');
	});

	it('lists routes without links when no OpenAPI document is given, and dates the build today', async () => {
		const payload = buildCatalogue({
			...catalogue,
			repositoryRoot: root,
			nebula: JSON.parse(readFileSync(join(root, 'docs/_data/instruments/schema-nebula.json'), 'utf8')),
			sources: await readSources(root),
		});
		expect(payload.generatedAt).toBe(todayInIndia());
		expect(payload.routes.map((route) => Object.keys(route))).toEqual(Array(4).fill(['method', 'path']));
		expect(payload.counts.linkedRoutes).toBe(0);
	});

	it('stops when the API reference uses its own link pattern', () => {
		expect(() =>
			buildCatalogue({
				...catalogue,
				repositoryRoot: root,
				nebula: {
					clusters: [{ id: 'commerce', label: 'Commerce' }],
					collections: [
						{ id: 'orders', cluster: 'commerce' },
						{ id: 'customers', cluster: 'commerce' },
					],
				},
				sources: [],
				openApi,
				scalarEntry: 'createApiReference({ pathRouting: { basePath: "/x" } })',
			}),
		).toThrow('apps/developer-portal-scalar/src/main.ts sets pathRouting');
	});

	it('describes every collection the real models write to, with every id field placed', () => {
		const payload = buildCatalogue({
			repositoryRoot: resolve(process.cwd(), '../..'),
			nebula: JSON.parse(
				readFileSync(resolve(process.cwd(), '../../docs/_data/instruments/schema-nebula.json'), 'utf8'),
			),
			sources: [],
		});
		const collections = new Set(
			Object.entries(modelExports as Record<string, unknown>)
				.filter(
					([name, value]) => name.endsWith('Model') && typeof value === 'function' && 'collection' in value,
				)
				.map(([, value]) => (value as { collection: { collectionName: string } }).collection.collectionName),
		);
		expect(payload.models.map((model) => model.collection).sort()).toEqual([...collections].sort());
		expect(Object.keys(COLLECTION_NOTES).sort()).toEqual([...collections].sort());

		// A copied value says beside its field how it follows its source, and a paper made of copies says it once.
		const wallet = payload.models.find((model) => model.collection === 'customerWallets');
		expect(wallet?.fields.find((field) => field.path === 'balancePaise')).toMatchObject({
			copied: ['copied from walletEntries, saved with its source'],
		});
		expect(wallet?.purpose).toBe(COLLECTION_NOTES.customerWallets);
		expect(payload.models.find((model) => model.collection === 'eDocuments')?.purpose).toBe(
			`${COLLECTION_NOTES.eDocuments} Copied from taxInvoices, gstRegistrations, kept as it was that day.`,
		);
	});
});

describe('the order of a collection’s routes', () => {
	const routes = [
		{ method: 'GET', path: '/admin/reports' },
		{ method: 'GET', path: '/admin/product-variants/{id}' },
		{ method: 'GET', path: '/admin/products/{id}/variants' },
		{ method: 'GET', path: '/admin/dashboard' },
		{ method: 'GET', path: '/admin/logs' },
	];

	it('puts routes named after the collection first, then its last word, then the narrowest', () => {
		expect(rankRoutes('productVariants', [0, 1, 2, 3], routes, [5, 9, 9, 2])).toEqual([1, 2, 3, 0]);
		expect(rankRoutes('categories', [0, 3], routes, [3, 3])).toEqual([0, 3]);
		expect(rankRoutes('auditLogs', [4, 0], routes, [1, 1])).toEqual([0, 4]);
	});
});

describe('running the build', () => {
	it('writes the page, its data and the theme, and says what it built', async () => {
		const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
		const output = join(root, 'out');
		const summary = await runFromCommandLine(
			['node', 'generate', '--output', output, '--openapi', join(root, 'openapi.json')],
			packageRoot,
			catalogue,
		);
		expect(summary).toBe(
			'Generated the MongoDB catalogue: 2 collections, 8 fields, 1 indexes, 2 links, 4 routes (2 linked to the API reference), 1 jobs',
		);
		expect(write).toHaveBeenLastCalledWith(`${summary}\n`);
		const written = JSON.parse(readFileSync(join(output, 'catalogue.json'), 'utf8')) as {
			counts: { routes: number };
		};
		expect(written.counts.routes).toBe(4);
		expect(readFileSync(join(output, 'nextgen-theme.css'), 'utf8')).toContain('--portal-canvas');
		expect(readFileSync(join(output, 'catalogue-view.js'), 'utf8')).toBe('/* */');

		const plain = await runFromCommandLine(['node', 'generate'], packageRoot, catalogue);
		expect(write).toHaveBeenLastCalledWith(`${plain}. No --openapi given, so routes are not linked\n`);
		expect(readFileSync(join(packageRoot, 'catalogue-dist/catalogue.json'), 'utf8')).toContain('"routes"');
		write.mockRestore();
	});

	it('adds the sandbox’s sample documents, from --samples or the file beside the page, and says how many', async () => {
		const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
		const exported = {
			database: 'saha_textile_sandbox',
			takenAt: '2026-12-03T10:00:00.000Z',
			collections: { orders: [{ _id: 'ord_1', orderNumber: 'ST-2510-000001', tokenHash: 'abc' }], customers: [] },
		};
		put('given-samples.json', JSON.stringify(exported));
		const output = join(root, 'with-samples');
		const summary = await runFromCommandLine(
			['node', 'generate', '--output', output, '--samples', join(root, 'given-samples.json')],
			packageRoot,
			catalogue,
		);
		expect(summary).toContain('1 jobs, sample documents for 1 collections');
		const written = JSON.parse(readFileSync(join(output, 'catalogue.json'), 'utf8')) as {
			samples: { database: string; takenAt: string };
			sourcePolicy: string;
			models: Array<{ collection: string; samples: unknown[] }>;
		};
		expect(written.samples).toEqual({ database: 'saha_textile_sandbox', takenAt: '2026-12-03T10:00:00.000Z' });
		expect(written.sourcePolicy).toContain('sample documents from the API sandbox’s demo data only');
		expect(written.models.find((model) => model.collection === 'orders')?.samples).toEqual([
			{ _id: 'ord_1', orderNumber: 'ST-2510-000001', tokenHash: '[hidden]' },
		]);
		expect(written.models.find((model) => model.collection === 'customers')?.samples).toEqual([]);

		put('packages/adapters-db-mongo/catalogue/sandbox-samples.json', JSON.stringify(exported));
		const beside = await runFromCommandLine(
			['node', 'generate', '--output', join(root, 'beside')],
			packageRoot,
			catalogue,
		);
		expect(beside).toContain('sample documents for 1 collections');
		rmSync(join(packageRoot, 'catalogue/sandbox-samples.json'));
		write.mockRestore();
	});

	it('says what the changes are counted from, and works them out from the code history when none is given', async () => {
		const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
		const summary = await runFromCommandLine(
			['node', 'generate', '--output', join(root, 'compared')],
			packageRoot,
			{
				...catalogue,
				comparison,
			},
		);
		expect(summary).toContain(
			'1 jobs, changes since production-20261220-090000-89abcdef (89abcdef): 1 new, 1 changed, 1 gone',
		);
		write.mockRestore();
		// This small repository has no git history, so working the changes out stops with git's own words.
		const { comparison: _left, ...withoutComparison } = catalogue;
		await expect(
			runFromCommandLine(
				['node', 'generate', '--output', join(root, 'uncompared')],
				packageRoot,
				withoutComparison,
			),
		).rejects.toThrow(/^git tag failed: fatal: not a git repository/);
	});

	it('stops when the page shell has lost its identity', async () => {
		put('packages/adapters-db-mongo/catalogue/index.html', '<title>Something else</title>');
		await expect(
			runFromCommandLine(['node', 'generate', '--output', join(root, 'bad')], packageRoot, catalogue),
		).rejects.toThrow('Generated catalogue shell is missing its Schema Observatory identity.');
	});
});

describe('the command line entry', () => {
	it('runs the build with the process arguments, and reports a failure in words', async () => {
		const run = vi.fn();
		vi.resetModules();
		vi.doMock('../scripts/catalogue/build', () => ({ runFromCommandLine: run }));
		const errors = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);

		run.mockRejectedValueOnce(new Error('The database catalogue is incomplete'));
		await import('../scripts/generate-catalogue.js');
		await vi.waitFor(() => expect(errors).toHaveBeenCalledWith('The database catalogue is incomplete\n'));
		expect(run).toHaveBeenCalledWith(process.argv);
		expect(process.exitCode).toBe(1);

		vi.resetModules();
		run.mockRejectedValueOnce('plain words');
		await import('../scripts/generate-catalogue.js');
		await vi.waitFor(() => expect(errors).toHaveBeenCalledWith('plain words\n'));

		vi.resetModules();
		run.mockResolvedValueOnce('done');
		await import('../scripts/generate-catalogue.js');
		expect(run).toHaveBeenCalledTimes(3);

		process.exitCode = 0;
		errors.mockRestore();
		vi.doUnmock('../scripts/catalogue/build');
	});
});

describe('the sample documents (C6)', () => {
	it('come only from a sandbox database, with every secret-looking field hidden again', () => {
		const set = readSampleExport(
			{
				database: 'saha_textile_sandbox',
				takenAt: '2026-12-03T10:00:00.000Z',
				collections: {
					adminUsers: [
						{ email: 'a@example.test', passwordHash: 'x', pin: '1234', nested: [{ apiKey: 'k' }, 3, null] },
					],
					empty: [],
					odd: 'not a list',
				},
			},
			'samples.json',
		);
		expect([...set.byCollection.keys()]).toEqual(['adminUsers']);
		expect(set.byCollection.get('adminUsers')).toEqual([
			{
				email: 'a@example.test',
				passwordHash: '[hidden]',
				pin: '[hidden]',
				nested: [{ apiKey: '[hidden]' }, 3, null],
			},
		]);
		expect(hideSecretFields('plain')).toBe('plain');
		const long = hideSecretFields({ lines: Array.from({ length: 13 }, (_, index) => index) }) as {
			lines: unknown[];
		};
		expect(long.lines).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, '… and 3 more']);
		expect(() =>
			readSampleExport({ database: 'saha_textile_local', takenAt: 'x', collections: {} }, 'samples.json'),
		).toThrow(
			'samples.json was exported from saha_textile_local; sample documents come only from a sandbox database',
		);
		for (const bad of [null, {}, { database: 'x_sandbox' }, { database: 'x_sandbox', takenAt: 'x' }]) {
			expect(() => readSampleExport(bad, 'samples.json')).toThrow('samples.json is not a sandbox:samples export');
		}
	});
});
