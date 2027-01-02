import { type INestApplication } from '@nestjs/common';
import { DocumentBuilder, type OpenAPIObject, SwaggerModule } from '@nestjs/swagger';
import { ONCE_KEY_HEADER } from '@saha-textile/contracts';

import { ADDS_ONCE_KEY } from './common/once/adds-once.decorator';
import { accessBadges, accessSecurity, ADMIN_SESSION_SCHEME, routeAccess, SHOP_SESSION_SCHEME } from './openapi-access';
import { type RouteHandler, routeHandlers, routeShapes, type RouteShapes } from './openapi-routes';
import { type JsonSchema, SchemaBook } from './openapi-shapes';
import { API_TAG_DESCRIPTIONS, API_TAG_GROUPS } from './openapi-tags';

/**
 * The local server the document advertises.
 *
 * HTTPS, and `localhost` rather than `127.0.0.1`, because this document describes a session
 * carried by `__Host-`-prefixed cookies. That prefix requires `Secure`, so a plain-HTTP origin can
 * never send one — and the prefix also forbids a `Domain` attribute, which host-locks the cookie,
 * so a reader signed in at `localhost` would not have it sent to `127.0.0.1` either. The previous
 * value failed on both counts: Scalar's "Test Request" could reach the API and still never
 * authenticate, with nothing on screen explaining why.
 *
 * Matches `.claude/launch.json` and the storefront's `apiUrl`, so the address in the docs is the
 * address everything else uses.
 */
const DEFAULT_DOCUMENTATION_SERVER = 'https://localhost:4000';

const HTTP_METHODS = new Set(['get', 'put', 'post', 'delete', 'patch', 'options', 'head', 'trace']);

/** What the document says about how complete it is (`x-saha-textile-coverage`). */
export interface DocumentCoverage {
	operations: number;
	/** Operations whose request (body, query or path) is described from its contract. */
	requestShapes: number;
	/** Operations that take a body no contract pipe checks, so it can't be described. */
	uncheckedBodies: number;
	/** Operations whose answer is described with `@Returns`. */
	responseShapes: number;
}

type Operation = Record<string, unknown> & {
	operationId?: string;
	parameters?: Array<Record<string, unknown>>;
	responses?: Record<string, Record<string, unknown>>;
};

interface Found {
	path: string;
	method: string;
	operation: Operation;
	route: RouteHandler;
	shapes: RouteShapes;
}

const capitalised = (word: string) => `${word.charAt(0).toUpperCase()}${word.slice(1)}`;

/** The field names a path template names (`/orders/{id}` names `id`). */
const pathNames = (path: string) => new Set([...path.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]));

/** Replaces or adds parameters by place and name, so a contract's description wins over a guessed one. */
function mergeParameters(operation: Operation, added: Array<Record<string, unknown>>): void {
	const key = (parameter: Record<string, unknown>) => `${String(parameter.in)}:${String(parameter.name)}`;
	const replaced = new Set(added.map(key));
	operation.parameters = [...(operation.parameters ?? []).filter((p) => !replaced.has(key(p))), ...added];
}

/** One parameter per field of an object shape; anything else stays one object-valued parameter. */
function spread(shape: JsonSchema, place: 'query' | 'path', ref: () => JsonSchema): Array<Record<string, unknown>> {
	const properties = shape.properties as Record<string, JsonSchema> | undefined;
	if (shape.type !== 'object' || !properties) {
		return [{ name: place, in: place, required: place === 'path', style: 'form', explode: true, schema: ref() }];
	}
	const required = new Set((shape.required as string[] | undefined) ?? []);
	return Object.entries(properties).map(([name, schema]) => ({
		name,
		in: place,
		required: place === 'path' || required.has(name),
		...(typeof schema.description === 'string' ? { description: schema.description } : {}),
		schema,
	}));
}

/** Every operation in the document with the controller method behind it. */
function found(document: OpenAPIObject, handlers: Map<string, RouteHandler>): Found[] {
	const all: Found[] = [];
	for (const [path, item] of Object.entries(document.paths)) {
		for (const [method, value] of Object.entries(item as Record<string, unknown>)) {
			const operation = value as Operation;
			const route = HTTP_METHODS.has(method) ? handlers.get(String(operation.operationId)) : undefined;
			if (route) all.push({ path, method, operation, route, shapes: routeShapes(route) });
		}
	}
	return all;
}

/** Names every schema first, so the shapes are written once, with every name known. */
function nameShapes(book: SchemaBook, operations: Found[]): void {
	for (const { operation, shapes } of operations) {
		const id = String(operation.operationId);
		if (shapes.body) book.name(shapes.body.schema, `${id}Body`);
		for (const input of shapes.query) book.name(input.schema, `${id}Query${capitalised(input.name ?? '')}`);
		for (const input of shapes.params) book.name(input.schema, `${id}Path${capitalised(input.name ?? '')}`);
		if (shapes.returns) book.name(shapes.returns.schema, `${id}Response`);
	}
}

/** The request body, query and path parameters, from the contracts that check them. */
function describeRequest(book: SchemaBook, { path, operation, shapes }: Found): boolean {
	const id = String(operation.operationId);
	const { body } = shapes;
	if (body) {
		const ref = book.requestRef(body.schema, `${id}Body`);
		const schema = body.name
			? {
					type: 'object',
					properties: { [body.name]: ref },
					...(SchemaBook.optional(body.schema) ? {} : { required: [body.name] }),
				}
			: ref;
		operation.requestBody = {
			required: !SchemaBook.optional(body.schema),
			content: { 'application/json': { schema } },
		};
	}
	// Path parameters first, as a reader expects them, then the query.
	const parameters: Array<Record<string, unknown>> = [];
	const named = pathNames(path);
	for (const input of shapes.params) {
		const fallback = `${id}Path${capitalised(input.name ?? '')}`;
		const values = input.name
			? [{ name: input.name, in: 'path', required: true, schema: book.requestRef(input.schema, fallback) }]
			: spread(book.requestShape(input.schema, fallback), 'path', () => book.requestRef(input.schema, fallback));
		parameters.push(...values.filter((parameter) => named.has(String(parameter.name))));
	}
	for (const input of shapes.query) {
		const fallback = `${id}Query${capitalised(input.name ?? '')}`;
		parameters.push(
			...(input.name
				? [
						{
							name: input.name,
							in: 'query',
							required: !SchemaBook.optional(input.schema),
							schema: book.requestRef(input.schema, fallback),
						},
					]
				: spread(book.requestShape(input.schema, fallback), 'query', () =>
						book.requestRef(input.schema, fallback),
					)),
		);
	}
	if (parameters.length > 0) mergeParameters(operation, parameters);
	return Boolean(body) || shapes.query.length > 0 || shapes.params.length > 0;
}

/** The once-only key a route that adds something asks for (`@AddsOnce`): no contract names it, as it is no part of the body. */
function describeOnceKey({ operation, route }: Found): void {
	if (!Reflect.getMetadata(ADDS_ONCE_KEY, route.handler)) return;
	mergeParameters(operation, [
		{
			name: ONCE_KEY_HEADER,
			in: 'header',
			required: true,
			description:
				'A new UUID in double quotes for each save, the same one when that save is sent again: it then adds nothing and answers as the first time.',
			schema: { type: 'string' },
		},
	]);
}

/** The answer's shape, from `@Returns`, under its success status. */
function describeResponse(book: SchemaBook, { operation, shapes }: Found): boolean {
	if (!shapes.returns) return false;
	const status = String(shapes.returns.status);
	const responses = (operation.responses ??= {});
	// Nest guesses one bare default (200, or 201 for a POST); a route that says otherwise replaces it.
	for (const [code, response] of Object.entries(responses)) {
		if (code !== status && !response.content) delete responses[code];
	}
	responses[status] = {
		description: String(responses[status]?.description || 'OK'),
		content: {
			'application/json': {
				schema: book.responseRef(shapes.returns.schema, `${String(operation.operationId)}Response`),
			},
		},
	};
	return true;
}

/**
 * Fills the generated document from the code that already exists (portal brief A2–A4), so it can
 * never drift from the API:
 *
 * - each request from the contract its `ZodValidationPipe` checks, and each answer a route names
 *   with `@Returns`;
 * - the once-only key a route that adds something asks for (`@AddsOnce`);
 * - each operation's access (sign-in, audience, permissions) as its security requirement, as
 *   badges Scalar shows by the title, and as `x-saha-textile-access`;
 * - the tags grouped by area (`x-tagGroups`), with the title each tag shows.
 */
export function completeDocument(app: INestApplication, document: OpenAPIObject): DocumentCoverage {
	const operations = Object.keys(document.paths ?? {}).length > 0 ? found(document, routeHandlers(app)) : [];
	const book = new SchemaBook();
	nameShapes(book, operations);
	const coverage: DocumentCoverage = {
		operations: operations.length,
		requestShapes: 0,
		uncheckedBodies: 0,
		responseShapes: 0,
	};
	for (const entry of operations) {
		if (describeRequest(book, entry)) coverage.requestShapes += 1;
		if (entry.shapes.uncheckedBody) coverage.uncheckedBodies += 1;
		describeOnceKey(entry);
		if (describeResponse(book, entry)) coverage.responseShapes += 1;
		const access = routeAccess(entry.route, entry.method);
		entry.operation.security = accessSecurity(access);
		entry.operation['x-badges'] = accessBadges(access);
		entry.operation['x-saha-textile-access'] = access;
	}
	const { schemas, answer } = book.components();
	for (const { operation } of operations) {
		for (const response of Object.values(operation.responses ?? {})) {
			if (response.content) response.content = answer(response.content as JsonSchema);
		}
	}
	document.components = { ...document.components, schemas: { ...document.components?.schemas, ...schemas } };
	return coverage;
}

export function createOpenApiDocument(app: INestApplication, serverUrl = DEFAULT_DOCUMENTATION_SERVER): OpenAPIObject {
	const builder = new DocumentBuilder()
		.setTitle('Saha Textile API')
		.setDescription(
			[
				'The API behind the Saha Textile shop and admin.',
				'Each request is described from the contract that checks it, each operation names who may call it (sign-in, shop or admin, permissions), and answers are described area by area.',
				'Every request goes through the same checks as in the shop: sign-in, CSRF, permissions, ownership, validation and rate limits.',
			].join(' '),
		)
		// 0.2.0: tags name areas (portal brief A4), which renames namespaces for generated clients.
		.setVersion('0.2.0')
		.addServer(serverUrl, 'Your computer')
		/**
		 * Cookie, not bearer. The document previously advertised `addBearerAuth()`, which
		 * described an authentication method this API does not accept — the guard that read
		 * `Authorization: Bearer` was retired in auth pass 4a, and `e2e/session-rotation.mjs`
		 * asserts that a valid access token offered as a bearer header authenticates nothing.
		 * A contract that documents a scheme the server rejects sends every integrator down a
		 * path that cannot work.
		 */
		.addCookieAuth(
			'st_access',
			{
				type: 'apiKey',
				in: 'cookie',
				name: 'st_access',
				description: [
					"The shop session: an httpOnly cookie set by the API's sign-in routes. It is never returned in a response body and cannot be read by client script.",
					'Served as `__Host-st_access` wherever the response is HTTPS with no pinned cookie domain.',
					'Unsafe methods additionally require the double-submit token from `GET /auth/csrf` in the `x-csrf-token` header.',
				].join(' '),
			},
			SHOP_SESSION_SCHEME,
		)
		.addCookieAuth(
			'st_admin_access',
			{
				type: 'apiKey',
				in: 'cookie',
				name: 'st_admin_access',
				description: [
					'The admin session: its own httpOnly cookie, so a shop session in the same browser never stands in for it.',
					'Served as `__Host-st_admin_access` on HTTPS.',
					'Unsafe methods additionally require the token from `GET /auth/admin/csrf` in the `x-csrf-token` header.',
				].join(' '),
			},
			ADMIN_SESSION_SCHEME,
		);

	const document = SwaggerModule.createDocument(app, builder.build());
	// Declared here in the area order, each with the title the reference shows (`x-displayName`).
	document.tags = API_TAG_DESCRIPTIONS.map(({ name, displayName, description }) => ({
		name,
		description,
		'x-displayName': displayName,
	}));
	const coverage = completeDocument(app, document);
	return Object.assign(document, {
		'x-tagGroups': API_TAG_GROUPS.map((group) => ({ name: group.name, tags: [...group.tags] })),
		'x-saha-textile-contract-status': 'generated',
		'x-saha-textile-coverage': coverage,
		'x-saha-textile-test-request-policy':
			'Normal CORS, authentication, CSRF, authorization, ownership, and rate-limit controls always apply.',
	});
}
