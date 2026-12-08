import * as ts from 'typescript';
import { describe, expect, it } from 'vitest';

import {
	cronWords,
	evaluateNumber,
	everyWords,
	routePath,
	type SourceInput,
	UsageGraph,
} from '../scripts/catalogue/api-usage';

/**
 * A small codebase in the shape of ours: an adapter package with Mongo repositories, a core package with a use case,
 * an API with controllers, services, module bindings and timers, a worker with job handlers, and the queue adapter
 * that schedules them.
 */
const ADAPTER = 'packages/adapters-db-mongo/src';
const API = 'apps/api/src';

const sources: SourceInput[] = [
	{
		layer: 'adapter',
		file: `${ADAPTER}/repositories/order.repository.ts`,
		text: `
import { OrderModel, AuditModel, COLLECTION_NAMES } from '../models/index';
const TABLE = { orders: OrderModel };
const LIMIT = 20;
export class MongoOrderRepository implements OrderRepository {
	async find(id) { return OrderModel.findById(id); }
	async save(order) { await this.audit(); return OrderModel.create(order); }
	private audit() { return AuditModel.create({}); }
	async byKind(kind) { return TABLE[kind].find().limit(LIMIT); }
	async lookup() { return [{ $lookup: { from: COLLECTION_NAMES.Payment } }, COLLECTION_NAMES.Unknown, LIMIT]; }
	count = async () => OrderModel.countDocuments();
	[Symbol.iterator]() {}
}
`,
	},
	{
		layer: 'adapter',
		file: `${ADAPTER}/repositories/cart.repository.ts`,
		text: `
import { CartModel, StockModel } from '../models/index';
class BaseRepository {
	constructor(private readonly model) {}
	all() { return this.model.find(); }
}
export class MongoCartRepository extends BaseRepository implements CartRepository, Generic<string> {
	constructor() { super(CartModel); }
	stock() { return StockModel.find(); }
}
export class MongoStockReader {
	private readonly reader = StockModel;
	private readonly handler = () => CartModel.find();
	read() { return this.reader.find(); }
}
export default class {}
`,
	},
	{
		layer: 'core',
		file: 'packages/core-domain/src/media/process.ts',
		text: `
export async function processMedia(deps, id) {
	await deps.assets.find(id);
	return deps.notes;
}
export const useStore = ({ store, ignored: [first] }, { unrelated }) => store.read();
@Controller('core-only')
export class NotARealController { @Get() get() { return 1; } }
`,
	},
	{
		layer: 'core',
		file: 'packages/core-domain/src/index.ts',
		text: `export * from './media/process';`,
	},
	{
		layer: 'adapter',
		file: `${ADAPTER}/repositories/media.repository.ts`,
		text: `
import { MediaModel, NoteModel } from '../models/index';
export class MongoMediaRepository implements MediaPort {
	find(id) { return MediaModel.findById(id); }
	notes() { return NoteModel.find(); }
}
`,
	},
	{
		layer: 'api',
		file: `${API}/infra/tokens.ts`,
		text: `export const ORDER_REPOSITORY = 'ORDER_REPOSITORY';`,
	},
	{
		layer: 'api',
		file: `${API}/infra/persistence.module.ts`,
		text: `
import { MongoOrderRepository, MongoCartRepository } from '@saha-textile/adapters-db-mongo';
const spread = {};
@Module({
	providers: [
		{ provide: ORDER_REPOSITORY, useClass: MongoOrderRepository },
		{ provide: ORDER_REPOSITORY, useExisting: MongoOrderRepository },
		{ provide: CART_REPOSITORY, useFactory: (book) => new CartWrapper(new MongoCartRepository(), new Unknown(), book) },
		{ provide: PLAIN, useValue: 3, useClass: 'notAClass' },
		{ ...spread, other: 1 },
	],
})
export class PersistenceModule {}
`,
	},
	{
		layer: 'api',
		file: `${API}/cart/cart-wrapper.ts`,
		text: `
export class CartWrapper implements CartRepository {
	constructor(private readonly inner: CartRepository, other, book) {}
	all() { return this.inner.all(); }
}
`,
	},
	{
		layer: 'api',
		file: `${API}/shared/helpers.ts`,
		text: `
export function shareAll(service) { return service.everything(); }
export const sumUp = (a, b) => a + b;
`,
	},
	{
		layer: 'api',
		file: `${API}/shared/index.ts`,
		text: `export * from './helpers';`,
	},
	{
		layer: 'api',
		file: `${API}/orders/orders.service.ts`,
		text: `
import { Inject, Injectable, Optional } from '@nestjs/common';
import { MongoMediaRepository, MongoStockReader } from '@saha-textile/adapters-db-mongo';
import { processMedia, useStore as runStore } from '@saha-textile/core-domain';
import { shareAll } from '../shared';
import { sumUp } from '../shared/helpers';
import * as everything from 'lodash';
import thing from './thing';
import './side-effect';

@Injectable()
export class OrdersService {
	private readonly media = new MongoMediaRepository();
	private readonly typed: MongoStockReader;
	private readonly literal = 3;
	private readonly late;
	[dynamic] = 1;
	private readonly quick = () => this.orders.find('1');

	constructor(
		@Inject(ORDER_REPOSITORY) private readonly orders: OrderRepository,
		@Inject(CartWrapper) private readonly carts: Pick<CartWrapper, 'all'>,
		@Inject(UNBOUND) private readonly unbound: ports.MediaPort,
		@Optional() private readonly maybe: MongoCartRepository | null,
		private readonly lists: MongoStockReader[],
		private readonly grouped: (MongoCartRepository),
		private readonly empty: Pick,
		private readonly nothing: string,
		@Inject private readonly bare: MongoMediaRepository,
		plain: MongoMediaRepository,
		{ destructured }: MongoMediaRepository,
	) {
		this.late = new MongoStockReader();
		this.counter = 1;
		other.thing = 2;
		this.late = new MongoStockReader();
	}

	list() { return this.orders.find('x'); }
	one(id) { return this.carts.all() ?? this.quick(); }
	save(order) { return this.orders.save(order); }
	everything() { return this.media.notes(); }
	shared() { return shareAll(this); }
	sum() { return sumUp(1, 2); }
	store() { return runStore({ store: this.typed }, {}); }
	media2() { return processMedia({ assets: this.unbound, notes: 1 }, 'id'); }
	callback() { return Promise.resolve().then(this.save); }
	handedOver() { return everything.map([1], this.media); }
	unknownThis() { return this.missing(); }
	property() { return this.literal; }
	viaGetter() { return this.repo.find('1'); }
	get repo() {
		const inner = () => { return this.unbound; };
		return this.orders;
	}
	viaThis() {
		const { orders, maybe: renamed } = this;
		return orders.find('1') && renamed.all();
	}
	maybeOne() { return this.maybe?.all(); }
	grouping() { return this.grouped.stock(); }
	stockList() { return this.lists.read(); }
	recursive() { return this.recursive(); }
	thingCall() { return thing(); }
}
`,
	},
	{
		layer: 'api',
		file: `${API}/orders/orders.controller.ts`,
		text: `
import { Controller, Delete, Get, Patch, Post, Put } from '@nestjs/common';
import { OrdersService } from './orders.service';

@ApiTags('orders')
@Controller('orders')
export class OrdersController {
	constructor(private readonly service: OrdersService) {}

	@Get()
	list() { return this.service.list(); }

	@Get(':id')
	@ApiOperation({ operationId: 'getOrder' })
	@Bare
	one(id) { return this.service.one(id); }

	@Post(['a', 'b/:x?'])
	many() { return this.service.shared(); }

	@Patch({ path: 'p' })
	patched() { return this.service.save({}); }

	@Put({ other: 1 })
	put() { return this.service.sum(); }

	@Delete(SOME_CONSTANT)
	gone() { return this.service.store(); }

	notARoute() { return this.service.list(); }
}

@Controller()
export class RootController {
	constructor(private readonly service: OrdersService) {}
	@All()
	all() { return this.service.media2(); }
	@Get('cb')
	cb() { return this.service.callback(); }
	@Get('handed')
	handed() { return this.service.handedOver(); }
	@Get('misc')
	misc() { return [this.service.unknownThis(), this.service.property(), this.service.viaGetter()]; }
	@Get('this')
	viaThis() { return this.service.viaThis(); }
	@Get('more')
	more() { return [this.service.maybeOne(), this.service.grouping(), this.service.stockList(), this.service.recursive(), this.service.thingCall()]; }
}

@Controller({ path: 'obj' })
export class ObjectController {
	@Get('x')
	x() { const service = this.service; return 1; }
	@Get('y')
	y = () => 2;
}

@Controller(['p1', 'p2'])
export class ArrayController {
	@Get()
	a() { return new OrdersService().list(); }
}

@Injectable()
export class NotAController {
	@Get() nope() { return 1; }
}
`,
	},
	{
		layer: 'api',
		file: `${API}/jobs/sweeps.ts`,
		text: `
import { OrdersService } from '../orders/orders.service';
const MINUTE = 60_000;
const LOOP = LOOP;
export class Sweeper {
	constructor(private readonly service: OrdersService) {}
	start() {
		this.timer = setInterval(() => void this.sweep(), 2 * MINUTE);
		setInterval(() => { this.sweep(); this.other(); }, UNKNOWN);
		setInterval(() => void helper());
		setInterval();
	}
	sweep() { return this.service.list(); }
	other() { return 1; }
}
setInterval(() => void this.sweep(), 1000);
export default class {
	start() { setInterval(() => void this.tick(), 1000); }
}
`,
	},
	{
		layer: 'api',
		file: `${API}/worker/worker.ts`,
		text: `
import { MongoMediaRepository, MongoOrderRepository } from '@saha-textile/adapters-db-mongo';
import { processMedia } from '@saha-textile/core-domain';
import { composeJobs } from './compose';

export const composeWorker = async () => {
	const assets = new MongoMediaRepository();
	const deps = { assets, notes: null };
	const jobs = composeJobs();
	let later;
	const { renamed } = { renamed: new MongoOrderRepository() };
	const handlers: MediaJobHandlers = {
		'process': async (job) => processMedia(deps, job.id),
		jobs: async () => jobs.run(),
		method() { return renamed.find('1'); },
		'quiet': () => 1,
		notAFunction: 3,
		[computed]: () => assets.notes(),
		shorthand,
	};
	const after = new MongoOrderRepository();
	return handlers;
};
const topLevel: OtherJobHandlers = { top: () => new MongoOrderRepository().find('1') };
const notHandlers: Record<string, number> = { x: 1 };
const handlersWithoutObject: MediaJobHandlers = makeHandlers();
`,
	},
	{
		layer: 'api',
		file: `${API}/worker/compose.ts`,
		text: `
import { MongoStockReader } from '@saha-textile/adapters-db-mongo';
export function composeJobs() {
	const reader = new MongoStockReader();
	return { run: async () => reader.read() };
}
`,
	},
	{
		layer: 'queue',
		file: 'packages/adapters-queue-bullmq/src/queue.ts',
		text: `
const TWO = 2 * 60_000;
export class Queue {
	async registerSchedules() {
		await this.queue.upsertJobScheduler('process', { every: TWO }, {});
		await this.queue.upsertJobScheduler('method', { pattern: '30 2 * * *', tz }, {});
		await this.queue.upsertJobScheduler('jobs', { every: SOMETHING, ...rest, pattern: 5 }, {});
		await this.queue.upsertJobScheduler(NAME, { every: 1000 });
		await this.queue.upsertJobScheduler('alone');
		await this.queue.upsertJobScheduler('notObject', 5);
		await this.queue.otherCall('x', { every: 1000 });
	}
}
`,
	},
	{
		layer: 'api',
		file: `${API}/extra/extra.ts`,
		text: `
import { MongoOrderRepository, MongoMediaRepository, MongoCartRepository } from '@saha-textile/adapters-db-mongo';
import { missingEverywhere } from '@saha-textile/core-domain';
import { shareAll } from '../shared';
import { OrdersService } from '../orders/orders.service';

let notSet;
const { pulled } = settings;
function localHelper(repo) { return repo.find('1'); }

abstract class Runner {
	abstract run(): void;
}

class BaseService {
	constructor(protected readonly orders: MongoOrderRepository, private readonly mystery: Mystery) {}
}

export class ChildService extends BaseService {
	constructor(private readonly media: MongoMediaRepository, private readonly service: OrdersService, private readonly maybe: MongoCartRepository | null, private readonly runner: Runner) {
		super();
	}
	inherited() { return this.orders.find('1'); }
	local() { return localHelper(this.orders); }
	shadowed(shareAll) { return shareAll(); }
	missing() { return missingEverywhere(this.orders); }
	wrapped() {
		const cast = (this.orders as MongoOrderRepository);
		return cast.find('1');
	}
	async awaited() { const media = await this.media; return media.notes(); }
	through() { const repo = this.service.repo; return repo.find('1'); }
	unknownNew() { const made = new Unknown(); const bare = new MongoMediaRepository; return made.run() && bare; }
	objects(flag) {
		const deps = { ...{ media: this.media }, extra: this.orders, method() {}, get other() { return 1; } };
		return deps.media.notes();
	}
	choices(flag) {
		const pick = flag ? this.orders : this.media;
		const either = this.maybe ?? this.media;
		const sum = flag + 1;
		return [pick.find('1'), either.all(), sum];
	}
	twice() { return [shareAll(this.media), shareAll(this.orders)]; }
	nested() {
		function innerHelper() { return 1; }
		const [first, , third] = this.media;
		const made = new CartWrapper(this.media, 1);
		const loose = { mystery, ...nothingKnown };
		this.runner.run();
		const { [key]: computed } = this;
		return innerHelper() + first + computed;
	}
}

@Controller('extra')
export class ExtraController {
	constructor(private readonly child: ChildService) {}
	@Get('inherited') a() { return this.child.inherited(); }
	@Get('local') b() { return this.child.local(); }
	@Get('shadowed') c() { return this.child.shadowed(); }
	@Get('missing') d() { return this.child.missing(); }
	@Get('wrapped') e() { return [this.child.wrapped(), this.child.awaited()]; }
	@Get('through') f() { return this.child.through(); }
	@Get('new') g() { return this.child.unknownNew(); }
	@Get('objects') h() { return this.child.objects(); }
	@Get('choices') i() { return this.child.choices(true); }
	@Get('twice') j() { return this.child.twice(); }
	@Get('nested') k() { return this.child.nested(); }
}
`,
	},
];

const models = new Map([
	['OrderModel', 'orders'],
	['CartModel', 'carts'],
	['AuditModel', 'auditLogs'],
	['StockModel', 'stock'],
	['MediaModel', 'mediaAssets'],
	['NoteModel', 'notes'],
]);
const named = new Map([['Payment', 'payments']]);

function routesByKey(graph: UsageGraph): Map<string, string[]> {
	return new Map(graph.routes().map((route) => [`${route.method} ${route.path}`, [...route.collections].sort()]));
}

describe('used by (C5): routes', () => {
	const graph = new UsageGraph(sources, models, named);
	const routes = routesByKey(graph);

	it('finds every route a controller in the API declares, with its full path', () => {
		expect([...routes.keys()].filter((key) => !key.includes('/extra/')).sort()).toEqual(
			[
				'ALL /',
				'DELETE /orders',
				'GET /cb',
				'GET /handed',
				'GET /misc',
				'GET /more',
				'GET /obj/x',
				'GET /obj/y',
				'GET /orders',
				'GET /orders/{id}',
				'GET /p1',
				'GET /p2',
				'GET /this',
				'PATCH /orders/p',
				'POST /orders/a',
				'POST /orders/b/{x}',
				'PUT /orders',
			].sort(),
		);
	});

	it('follows an injected port to the adapter its token is bound to', () => {
		expect(routes.get('GET /orders')).toEqual(['orders']);
		expect(routes.get('PATCH /orders/p')).toEqual(['auditLogs', 'orders']);
	});

	it('follows a class used as its own token, a wrapper made in a factory, and a field holding a function', () => {
		expect(routes.get('GET /orders/{id}')).toEqual(['carts', 'orders']);
	});

	it('counts a service handed whole to a helper as using everything it can reach', () => {
		expect(routes.get('POST /orders/a')).toContain('notes');
		expect(routes.get('POST /orders/a')).toEqual(routes.get('POST /orders/b/{x}'));
	});

	it('follows free functions in our files and packages, with what their parameters hold', () => {
		expect(routes.get('PUT /orders')).toEqual([]);
		expect(routes.get('DELETE /orders')).toEqual(['stock']);
		expect(routes.get('ALL /')).toEqual(['mediaAssets']);
	});

	it('follows methods handed on as callbacks, and values handed to code it cannot see', () => {
		expect(routes.get('GET /cb')).toEqual(['auditLogs', 'orders']);
		expect(routes.get('GET /handed')).toEqual(['mediaAssets', 'notes']);
	});

	it('reads getters, destructured `this`, optional and grouped types, and lists of a class', () => {
		expect(routes.get('GET /misc')).toEqual(['orders']);
		expect(routes.get('GET /this')).toEqual(['carts', 'orders']);
		expect(routes.get('GET /more')).toEqual(['carts', 'stock']);
	});

	it('counts what a constructor hands its base class and what fields hold', () => {
		const graphForCart = new UsageGraph(
			[
				...sources,
				{
					layer: 'api',
					file: `${API}/cart/cart.controller.ts`,
					text: `
@Controller('cart')
export class CartController {
	constructor(private readonly carts: MongoCartRepository, private readonly reader: MongoStockReader, private readonly orders: MongoOrderRepository) {}
	@Get() all() { return this.carts.all(); }
	@Get('read') read() { return this.reader.read(); }
	@Get('lookup') lookup() { return [this.orders.lookup(), this.orders.byKind('orders')]; }
	@Get('iterate') iterate() { return this.orders.count(); }
}
`,
				},
			],
			models,
			named,
		);
		const cart = routesByKey(graphForCart);
		expect(cart.get('GET /cart')).toEqual(['carts']);
		expect(cart.get('GET /cart/read')).toEqual(['stock']);
		expect(cart.get('GET /cart/lookup')).toEqual(['orders', 'payments']);
		expect(cart.get('GET /cart/iterate')).toEqual(['orders']);
	});

	it('leaves out routes and classes outside the API, and plain methods', () => {
		expect(routes.has('GET /core-only')).toBe(false);
		expect([...routes.keys()].some((key) => key.includes('nope'))).toBe(false);
		expect(routes.get('GET /obj/x')).toEqual([]);
		expect(routes.get('GET /p1')).toEqual(['orders']);
	});
});

describe('used by (C5): jobs', () => {
	const jobs = new UsageGraph(sources, models, named).jobs();
	const byName = new Map(
		jobs.map((job) => [job.name, { schedule: job.schedule, collections: [...job.collections].sort() }]),
	);

	it('finds timers in services, one job per method they call', () => {
		const sweeps = jobs.filter((job) => job.name === 'Sweeper.sweep');
		expect(sweeps.map((job) => job.schedule)).toEqual(['every 2 min', 'on a timer']);
		expect(sweeps.map((job) => [...job.collections])).toEqual([['orders'], ['orders']]);
		expect(byName.get('Sweeper.other')).toEqual({ schedule: 'on a timer', collections: [] });
		expect(jobs.some((job) => job.name.endsWith('.tick'))).toBe(false);
	});

	it('finds the worker handlers, with what the function around them set up and when they run', () => {
		expect(byName.get('process')).toEqual({ schedule: 'every 2 min', collections: ['mediaAssets'] });
		expect(byName.get('method')).toEqual({ schedule: '02:30 India time', collections: ['orders'] });
		expect(byName.get('jobs')).toEqual({ schedule: 'when queued', collections: ['stock'] });
		expect(byName.get('quiet')).toEqual({ schedule: 'when queued', collections: [] });
		expect(byName.get('top')).toEqual({ schedule: 'when queued', collections: ['orders'] });
		expect(byName.has('notAFunction')).toBe(false);
		expect(byName.has('shorthand')).toBe(false);
		expect(byName.has('x')).toBe(false);
	});
});

describe('used by (C5): words and numbers', () => {
	it('spells routes the way the OpenAPI document does', () => {
		expect(routePath('admin/orders', ':id')).toBe('/admin/orders/{id}');
		expect(routePath('/a/', '/b/:x?/')).toBe('/a/b/{x}');
		expect(routePath('', '')).toBe('/');
	});

	it('reads numbers from constants, with simple arithmetic', () => {
		const source = ts.createSourceFile(
			'n.ts',
			'const A = 2; const B = (A * 3) + 1 - 2 / 2; const C = A % 2; const D = D; const E = "x";',
			ts.ScriptTarget.Latest,
			true,
		);
		const constants = new Map<string, ts.Expression>();
		source.forEachChild(function visit(node) {
			if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
				constants.set(node.name.text, node.initializer);
			}
			ts.forEachChild(node, visit);
		});
		const read = (name: string) => evaluateNumber(ts.factory.createIdentifier(name), constants);
		expect(read('B')).toBe(6);
		expect(read('C')).toBeUndefined();
		expect(read('D')).toBeUndefined();
		expect(read('E')).toBeUndefined();
		expect(read('F')).toBeUndefined();
		expect(
			evaluateNumber(constants.get('B') as ts.Expression, new Map([['A', ts.factory.createStringLiteral('x')]])),
		).toBeUndefined();
	});

	it('says how often a job runs', () => {
		expect(everyWords(30_000)).toBe('every 30 s');
		expect(everyWords(120_000)).toBe('every 2 min');
		expect(everyWords(3_600_000)).toBe('every 1 hour');
		expect(everyWords(21_600_000)).toBe('every 6 hours');
	});

	it('says a cron pattern in India time, or gives it back when it is not a daily or weekly time', () => {
		expect(cronWords('30 2 * * *')).toBe('02:30 India time');
		expect(cronWords('0 4 * * 1')).toBe('Mondays 04:00 India time');
		expect(cronWords('0 4 * * 9')).toBe('cron 0 4 * * 9');
		expect(cronWords('0 4 * * 1-5')).toBe('cron 0 4 * * 1-5');
		expect(cronWords('*/5 * * * *')).toBe('cron */5 * * * *');
		expect(cronWords('0 */2 * * *')).toBe('cron 0 */2 * * *');
		expect(cronWords('0 4 1 * *')).toBe('cron 0 4 1 * *');
		expect(cronWords('0 4 * 1 *')).toBe('cron 0 4 * 1 *');
		expect(cronWords('0 4')).toBe('cron 0 4');
	});
});

describe('used by (C5): the less common shapes of code', () => {
	const routes = routesByKey(new UsageGraph(sources, models, named));

	it('reads properties a base class declares, local helpers and shadowed names', () => {
		expect(routes.get('GET /extra/inherited')).toEqual(['orders']);
		expect(routes.get('GET /extra/local')).toEqual(['orders']);
		expect(routes.get('GET /extra/shadowed')).toEqual([]);
		expect(routes.get('GET /extra/missing')).toEqual(['auditLogs', 'orders', 'payments']);
	});

	it('sees through casts, awaits, another class’s getter, spreads, choices and fallbacks', () => {
		expect(routes.get('GET /extra/wrapped')).toEqual(['notes', 'orders']);
		expect(routes.get('GET /extra/through')).toEqual(['orders']);
		expect(routes.get('GET /extra/new')).toEqual([]);
		expect(routes.get('GET /extra/objects')).toEqual(['notes']);
		expect(routes.get('GET /extra/choices')).toEqual(['carts', 'mediaAssets', 'orders']);
	});

	it('follows one helper given different services, and ignores names declared inside', () => {
		expect(routes.get('GET /extra/twice')).toEqual([]);
		expect(routes.get('GET /extra/nested')).toEqual([]);
	});
});
