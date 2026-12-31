import 'reflect-metadata';

import {
	Body,
	Controller,
	Delete,
	Get,
	HttpCode,
	Module,
	Param,
	Patch,
	Post,
	Put,
	Query,
	UseGuards,
} from '@nestjs/common';
import { ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { ApiOperation, ApiTags, type OpenAPIObject } from '@nestjs/swagger';
import { SandboxSignInRequest, SandboxStatusResponse } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { Audience, IdentityProbe, Public, RequirePermissions, RequireRoles } from '../src/auth/session.guard';
import { AddsOnce } from '../src/common/once/adds-once.decorator';
import { Returns } from '../src/common/returns.decorator';
import { ZodValidationPipe } from '../src/common/zod-validation.pipe';
import { APP_CONFIG, loadConfig } from '../src/config/app-config';
import { completeDocument, createOpenApiDocument } from '../src/openapi';
import { accessBadges, accessSecurity, routeAccess } from '../src/openapi-access';
import { routeShapes } from '../src/openapi-routes';
import { SchemaBook } from '../src/openapi-shapes';
import { API_TAG_DESCRIPTIONS, API_TAG_GROUPS, API_TAGS } from '../src/openapi-tags';
import { SharedLimit } from '../src/infra/cluster/shared-limit';
import { OpsTokenGuard } from '../src/ops/ops-token.guard';

const Item = z.object({ name: z.string(), count: z.number().int().default(1) });
const Plain = z.object({ id: z.string(), at: z.iso.datetime() });
const Either = z.union([z.object({ a: z.string() }), z.object({ b: z.string() })]);
const NoRequired = z.object({
	q: z.string().optional().describe('Words to look for'),
	page: z.coerce.number().optional(),
});

/*
 * Test files are compiled without TypeScript's decorator syntax, so these classes take their
 * decorators the way the compiled controllers do: through Reflect.decorate.
 */
type Constructor = abstract new (...args: never[]) => unknown;

function route(
	target: Constructor,
	key: string,
	decorators: Array<MethodDecorator | ClassDecorator>,
	params: Array<[number, ParameterDecorator]> = [],
): void {
	const prototype = target.prototype as object;
	for (const [index, decorate] of params) decorate(prototype, key, index);
	const descriptor = Object.getOwnPropertyDescriptor(prototype, key) as PropertyDescriptor;
	Object.defineProperty(
		prototype,
		key,
		Reflect.decorate(decorators as MethodDecorator[], prototype, key, descriptor) as PropertyDescriptor,
	);
}
const classDecorate = (target: Constructor, decorators: ClassDecorator[]) =>
	Reflect.decorate(decorators, target as unknown as Parameters<ClassDecorator>[0]);

class BaseThings {
	inherited() {
		return null;
	}
}
route(BaseThings, 'inherited', [Get('inherited'), ApiOperation({ operationId: 'inheritedThing', summary: 'Base' })]);

class ThingsController extends BaseThings {
	get(_id: string, _query: unknown) {
		return null;
	}
	make(_body: unknown) {
		return null;
	}
	patch(_params: unknown, _note: unknown, _flag: unknown, _size: unknown) {
		return null;
	}
	put(_raw: unknown, _query: unknown) {
		return null;
	}
	remove(_params: unknown, _reason: unknown) {
		return null;
	}
	labelled() {
		return null;
	}
	get helper(): string {
		throw new Error('a getter is never read');
	}
	notARoute() {
		return null;
	}
}
route(
	ThingsController,
	'get',
	[
		Get(':id'),
		RequirePermissions('stock.index'),
		Returns(Plain),
		ApiOperation({ operationId: 'getThing', summary: 'One' }),
	],
	[
		[0, Param('id', new ZodValidationPipe(z.string().min(2)))],
		[1, Query(new ZodValidationPipe(NoRequired))],
	],
);
route(
	ThingsController,
	'make',
	[
		Post(),
		AddsOnce('supplier', () => null),
		Returns(Item, 201),
		ApiOperation({ operationId: 'makeThing', summary: 'Make one' }),
	],
	[[0, Body(new ZodValidationPipe(SandboxSignInRequest))]],
);
route(
	ThingsController,
	'patch',
	[Patch(':id'), RequireRoles('admin'), ApiOperation({ operationId: 'patchThing', summary: 'Change one' })],
	[
		[0, Param(new ZodValidationPipe(z.object({ id: z.string(), extra: z.string() })))],
		[1, Body('note', new ZodValidationPipe(z.string().optional()))],
		[2, Query('flag', new ZodValidationPipe(z.enum(['a', 'b']).optional()))],
		[3, Query('size', new ZodValidationPipe(z.enum(['s', 'm'])))],
	],
);
route(
	ThingsController,
	'put',
	[Put(':id'), ApiOperation({ operationId: 'putThing', summary: 'Replace one' })],
	[
		[0, Body()],
		[1, Query(new ZodValidationPipe(Either))],
	],
);
route(
	ThingsController,
	'remove',
	[
		Delete(':id'),
		HttpCode(204),
		UseGuards(OpsTokenGuard),
		ApiOperation({ operationId: 'removeThing', summary: 'Remove' }),
	],
	[
		[0, Param(new ZodValidationPipe(Either))],
		[1, Body('reason', new ZodValidationPipe(z.string()))],
	],
);
route(ThingsController, 'labelled', [
	Post('labelled'),
	Returns(SandboxStatusResponse),
	ApiOperation({ operationId: 'labelledThing', summary: 'Answers with a contract' }),
]);
classDecorate(ThingsController, [ApiTags(API_TAGS.stock), Audience('admin'), Controller('things')]);

class OpenController {
	me() {
		return null;
	}
	live() {
		return null;
	}
}
route(OpenController, 'me', [Get('me'), IdentityProbe(), ApiOperation({ operationId: 'whoIsThis', summary: 'Who' })]);
route(OpenController, 'live', [Get('live'), Public(), ApiOperation({ operationId: 'isLive', summary: 'Alive' })]);
classDecorate(OpenController, [ApiTags(API_TAGS.health), Controller('open')]);

class OpsLikeController {
	read() {
		return null;
	}
}
route(OpsLikeController, 'read', [Get(), ApiOperation({ operationId: 'opsLike', summary: 'Behind the key' })]);
classDecorate(OpsLikeController, [ApiTags(API_TAGS.operations), UseGuards(OpsTokenGuard), Controller('ops-like')]);

class DocumentTestModule {}
classDecorate(DocumentTestModule, [
	Module({
		controllers: [ThingsController, OpenController, OpsLikeController],
		providers: [
			{
				provide: APP_CONFIG,
				useValue: loadConfig({ JWT_ACCESS_SECRET: 'a'.repeat(32), JWT_REFRESH_SECRET: 'b'.repeat(32) }),
			},
			// The ops key's shared count (N-13); nothing here calls it.
			{
				provide: SharedLimit,
				useValue: { take: async () => ({ allowed: true, remaining: 60, retryAfterMs: 0 }) },
			},
		],
	}),
]);

type Operation = Record<string, unknown> & {
	parameters?: Array<Record<string, unknown>>;
	responses: Record<string, Record<string, unknown>>;
	requestBody?: { required: boolean; content: Record<string, { schema: Record<string, unknown> }> };
};

describe('the OpenAPI document', () => {
	let app: NestFastifyApplication;
	let document: OpenAPIObject;
	const op = (path: string, method: string) =>
		(document.paths[path] as unknown as Record<string, Operation>)[method] as Operation;

	beforeAll(async () => {
		app = await NestFactory.create<NestFastifyApplication>(DocumentTestModule, new FastifyAdapter(), {
			logger: false,
		});
		document = createOpenApiDocument(app, 'https://api.example.test');
	});

	afterAll(async () => {
		await app.close();
	});

	it('declares every tag with its title, grouped by area in the approved order', () => {
		expect(document.tags?.map((tag) => tag.name)).toEqual(API_TAG_DESCRIPTIONS.map((tag) => tag.name));
		expect(document.tags?.[0]).toMatchObject({ name: 'auth', 'x-displayName': 'Sign-in' });
		const groups = (document as unknown as { 'x-tagGroups': Array<{ name: string; tags: string[] }> })[
			'x-tagGroups'
		];
		expect(groups.map((group) => group.name)).toEqual([
			'Shop',
			'Orders and payments',
			'Catalogue',
			'Accounts',
			'Insights',
			'Settings',
			'Health and operations',
		]);
		expect(groups.flatMap((group) => group.tags).sort()).toEqual(Object.values(API_TAGS).sort());
		expect(API_TAG_GROUPS).toHaveLength(7);
		expect(document.servers).toEqual([{ url: 'https://api.example.test', description: 'Your computer' }]);
		expect(Object.keys(document.components?.securitySchemes ?? {})).toEqual([
			'sessionCookie',
			'adminSessionCookie',
		]);
	});

	it('describes a body from its contract, by the contract’s own name', () => {
		const make = op('/things', 'post');
		expect(make.requestBody).toEqual({
			required: true,
			content: { 'application/json': { schema: { $ref: '#/components/schemas/SandboxSignInRequest' } } },
		});
		expect(document.components?.schemas?.SandboxSignInRequest).toMatchObject({ type: 'object' });
	});

	it('spreads a query object into parameters, keeping descriptions and optional fields', () => {
		const get = op('/things/{id}', 'get');
		const names = get.parameters?.map((p) => `${String(p.in)}:${String(p.name)}:${String(p.required)}`);
		expect(names).toEqual(['path:id:true', 'query:q:false', 'query:page:false']);
		expect(get.parameters?.find((p) => p.name === 'q')).toMatchObject({ description: 'Words to look for' });
		expect(get.parameters?.find((p) => p.name === 'id')?.schema).toEqual({
			$ref: '#/components/schemas/getThingPathId',
		});
	});

	it('names single values, wraps a named body field, and keeps only path fields the path names', () => {
		const patch = op('/things/{id}', 'patch');
		expect(patch.parameters?.map((p) => `${String(p.in)}:${String(p.name)}:${String(p.required)}`)).toEqual([
			'path:id:true',
			'query:flag:false',
			'query:size:true',
		]);
		expect(patch.requestBody).toEqual({
			required: false,
			content: {
				'application/json': {
					schema: { type: 'object', properties: { note: { $ref: '#/components/schemas/patchThingBody' } } },
				},
			},
		});
		const remove = op('/things/{id}', 'delete');
		expect(remove.requestBody?.content['application/json']?.schema).toEqual({
			type: 'object',
			properties: { reason: { $ref: '#/components/schemas/removeThingBody' } },
			required: ['reason'],
		});
		// A path shape that is not an object stays one parameter, which no template names.
		expect(remove.parameters?.some((p) => p.name === 'path')).toBe(false);
	});

	it('keeps a query that is not an object as one exploded parameter', () => {
		expect(op('/things/{id}', 'put').parameters?.find((p) => p.in === 'query')).toEqual({
			name: 'query',
			in: 'query',
			required: false,
			style: 'form',
			explode: true,
			schema: { $ref: '#/components/schemas/putThingQuery' },
		});
	});

	it('describes answers named with @Returns, apart from what a request sends when they differ', () => {
		expect(op('/things', 'post').responses).toEqual({
			'201': {
				description: 'OK',
				content: { 'application/json': { schema: { $ref: '#/components/schemas/makeThingResponseOutput' } } },
			},
		});
		const schemas = document.components?.schemas as Record<string, { required?: string[]; properties?: object }>;
		expect(schemas.makeThingResponseOutput?.required).toEqual(['name', 'count']);
		expect(op('/things/{id}', 'get').responses['200']?.content).toEqual({
			'application/json': { schema: { $ref: '#/components/schemas/getThingResponse' } },
		});
		// A format says what an ISO time is; its checking pattern is left out.
		expect(JSON.stringify(schemas.getThingResponse)).not.toContain('pattern');
		expect(op('/things/labelled', 'post').responses['200']?.content).toBeDefined();
	});

	it('asks for the once-only key where a route adds something, and nowhere else', () => {
		const keys = (path: string, method: string) =>
			op(path, method).parameters?.filter((p) => p.in === 'header') ?? [];
		expect(keys('/things', 'post')).toEqual([
			expect.objectContaining({ name: 'idempotency-key', required: true, schema: { type: 'string' } }),
		]);
		expect([keys('/things/labelled', 'post'), keys('/things/{id}', 'patch')]).toEqual([[], []]);
	});

	it('says who may call each route: sign-in, audience, permissions and roles', () => {
		expect(op('/things/{id}', 'get')).toMatchObject({
			security: [{ adminSessionCookie: [] }],
			'x-badges': [
				{ name: 'Signed in · staff', position: 'after' },
				{ name: 'Permission stock.index', position: 'after' },
			],
			'x-saha-textile-access': {
				signIn: 'required',
				audience: 'admin',
				permissions: ['stock.index'],
				csrf: false,
			},
		});
		expect(op('/things/{id}', 'patch')['x-badges']).toEqual([
			{ name: 'Signed in · staff', position: 'after' },
			{ name: 'Role admin', position: 'after' },
		]);
		expect(op('/open/me', 'get')).toMatchObject({
			security: [{}, { sessionCookie: [] }],
			'x-badges': [{ name: 'Sign-in optional · shop', position: 'after' }],
		});
		expect(op('/open/live', 'get')).toMatchObject({
			security: [],
			'x-badges': [{ name: 'No sign-in', position: 'after' }],
		});
		expect(op('/ops-like', 'get')).toMatchObject({
			security: [],
			'x-badges': [{ name: 'Operations key', position: 'after' }],
		});
		expect(op('/things/{id}', 'delete')['x-saha-textile-access']).toMatchObject({ signIn: 'opsKey', csrf: true });
		expect(op('/things/inherited', 'get')).toBeDefined();
	});

	it('counts what it describes', () => {
		expect((document as unknown as Record<string, unknown>)['x-saha-textile-coverage']).toEqual({
			operations: 10,
			requestShapes: 5,
			uncheckedBodies: 1,
			responseShapes: 3,
		});
	});
});

describe('completeDocument on a document it did not generate', () => {
	it('does nothing without paths, and skips entries that are not operations of a known route', async () => {
		const app = await NestFactory.create<NestFastifyApplication>(DocumentTestModule, new FastifyAdapter(), {
			logger: false,
		});
		try {
			const empty = { openapi: '3.0.0', info: { title: 't', version: '1' } } as unknown as OpenAPIObject;
			expect(completeDocument(app, empty)).toEqual({
				operations: 0,
				requestShapes: 0,
				uncheckedBodies: 0,
				responseShapes: 0,
			});
			const document = {
				openapi: '3.0.0',
				info: { title: 't', version: '1' },
				components: { schemas: { Kept: { type: 'string' } } },
				paths: {
					'/things/labelled': {
						parameters: [],
						post: { operationId: 'labelledThing' },
					},
					'/unknown': { get: { operationId: 'notInTheApp', responses: {} } },
					'/things/{id}': {
						get: {
							operationId: 'getThing',
							parameters: [
								{ name: 'id', in: 'path', schema: { type: 'string' } },
								{ name: 'legacy', in: 'query' },
							],
						},
						put: { operationId: 'putThing' },
					},
					'/things': {
						post: {
							operationId: 'makeThing',
							responses: { '200': { description: 'Made' }, '400': { description: 'x', content: {} } },
						},
					},
				},
			} as unknown as OpenAPIObject;
			const coverage = completeDocument(app, document);
			expect(coverage.operations).toBe(4);
			const things = document.paths['/things/{id}'] as unknown as Record<string, Operation>;
			// A contract's description replaces the one guessed from the parameter, and the rest stay.
			expect(things.get?.parameters?.map((p) => p.name)).toEqual(['legacy', 'id', 'q', 'page']);
			expect(things.put?.responses).toBeUndefined();
			const labelled = (document.paths['/things/labelled'] as unknown as Record<string, Operation>).post;
			expect(labelled?.responses['200']).toMatchObject({ description: 'OK' });
			const make = (document.paths['/things'] as unknown as Record<string, Operation>).post;
			expect(Object.keys(make?.responses ?? {})).toEqual(['201', '400']);
			expect(document.components?.schemas?.Kept).toEqual({ type: 'string' });
		} finally {
			await app.close();
		}
	});
});

describe('route reading', () => {
	it('takes a parameter without pipes as unchecked, and a method without route metadata as taking nothing', () => {
		class Bare {
			read() {
				return null;
			}
			write() {
				return null;
			}
		}
		Reflect.defineMetadata(
			ROUTE_ARGS_METADATA,
			{ '3:0': { index: 0 }, '4:1': { index: 1, pipes: [] } },
			Bare,
			'write',
		);
		expect(routeShapes({ controller: Bare, handler: Bare.prototype.read })).toEqual({
			uncheckedBody: false,
			query: [],
			params: [],
		});
		expect(routeShapes({ controller: Bare, handler: Bare.prototype.write }).uncheckedBody).toBe(true);
	});

	it('reads access from the same metadata the guards read', () => {
		class Shop {
			add() {
				return null;
			}
		}
		const access = routeAccess({ controller: Shop, handler: Shop.prototype.add }, 'POST');
		expect(access).toEqual({ signIn: 'required', audience: 'storefront', permissions: [], roles: [], csrf: true });
		expect(accessSecurity(access)).toEqual([{ sessionCookie: [] }]);
		expect(accessSecurity({ ...access, signIn: 'none' })).toEqual([]);
		expect(accessBadges({ ...access, signIn: 'none' })).toEqual([{ name: 'No sign-in', position: 'after' }]);
	});

	it('words a need met by any one of several codes (AC A)', () => {
		class Month {
			read() {
				return null;
			}
		}
		RequirePermissions(['attendance.index', 'attendance.export'], 'accounts.index')(
			Month.prototype,
			'read',
			Object.getOwnPropertyDescriptor(Month.prototype, 'read') as PropertyDescriptor,
		);
		const access = routeAccess({ controller: Month, handler: Month.prototype.read }, 'GET');
		expect(access.permissions).toEqual(['attendance.index or attendance.export', 'accounts.index']);
		expect(accessBadges(access).map((badge) => badge.name)).toContain(
			'Permission attendance.index or attendance.export',
		);
	});
});

describe('SchemaBook', () => {
	const Inner = z.object({ size: z.number().default(1) });
	const Outer = z.object({ inner: Inner, list: z.array(z.object({ x: z.string() })) });
	const Same = z.object({ label: z.string(), big: z.number().int() });
	const Holder = z.object({ same: Same });

	it('publishes an answer twice only where it differs, directly or through a shape inside it', () => {
		const book = new SchemaBook({ Inner, Outer, Same, Holder, notASchema: 42 });
		const outer = book.responseRef(Outer, 'unused');
		const holder = book.responseRef(Holder, 'unused');
		book.requestRef(Outer, 'unused');
		const { schemas, answer } = book.components();
		expect(answer(outer)).toEqual({ $ref: '#/components/schemas/OuterOutput' });
		expect(answer(holder)).toEqual({ $ref: '#/components/schemas/Holder' });
		expect(Object.keys(schemas)).toEqual(['Holder', 'Inner', 'InnerOutput', 'Outer', 'OuterOutput', 'Same']);
		expect(schemas.OuterOutput).toMatchObject({
			properties: { inner: { $ref: '#/components/schemas/InnerOutput' } },
		});
		expect(schemas.Same).toEqual({
			type: 'object',
			properties: { label: { type: 'string' }, big: { type: 'integer' } },
			required: ['label', 'big'],
		});
		expect(SchemaBook.optional(Inner.optional())).toBe(true);
		expect(SchemaBook.optional(Inner)).toBe(false);
	});

	it('reuses a known name and gives an unknown schema the fallback', () => {
		const book = new SchemaBook({ Same });
		expect(book.name(Same, 'other')).toBe('Same');
		const local = z.object({ a: z.string() });
		expect(book.name(local, 'localBody')).toBe('localBody');
		expect(book.name(local, 'again')).toBe('localBody');
		expect(book.requestShape(Holder, 'holderQuery')).toMatchObject({ type: 'object' });
	});
});
