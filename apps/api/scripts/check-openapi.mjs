#!/usr/bin/env node
/**
 * Contract-stability guard for the generated OpenAPI document.
 *
 * Runs as part of `generate:openapi` rather than `pnpm lint`, because it reads the GENERATED
 * document and generating one costs a full Nest build. Putting it in lint would make every
 * lint run pay for a build; putting it here means the document cannot be produced without
 * being checked.
 *
 * What it protects, and why each rule earns its place:
 *
 * 1. **Every operation has an explicit `operationId`.** Nest derives one from the class and
 *    method name when none is given (`ProductsController_list`). That reads fine and is a
 *    trap: renaming a handler — a pure refactor with no contract meaning — silently renames
 *    the method on every generated client. Explicit ids decouple the published contract from
 *    internal naming.
 * 2. **No derived ids survive.** A new route added without `operationId` would otherwise pass
 *    rule 1 by accident, since Nest always fills something in.
 * 3. **Ids are unique.** Generators collide silently or overwrite; neither is discoverable
 *    from the document itself.
 * 4. **Ids are lowerCamelCase.** They become client method names.
 * 5. **Every operation is tagged, from the declared vocabulary only.** Tags become client
 *    namespaces, so a stray `catalogue` beside `catalog` is a second namespace nobody meant.
 * 6. **No bearer security scheme.** The API is cookie-authenticated; the guard that accepted
 *    `Authorization: Bearer` was retired in auth pass 4a, and `e2e/session-rotation.mjs`
 *    proves a bearer header authenticates nothing. Documenting one would send integrators
 *    down a path that cannot work.
 * 7. **Every operation says who may call it** (`security` and `x-saha-textile-access`, portal
 *    brief A3), so the reference never leaves a reader guessing which session a route needs.
 * 8. **Every tag sits in exactly one area** (`x-tagGroups`, brief A4), in the declared order.
 * 9. **Every `$ref` resolves.** A reference to a missing shape renders as an empty box.
 *
 * It also REPORTS, without failing, the operations whose answer is not described yet: answers are
 * added area by area with `@Returns(Contract)`. `--gaps` lists them by tag.
 *
 *   node scripts/check-openapi.mjs [document.json] [--gaps]
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const listGaps = process.argv.includes('--gaps');
const documentPath = resolve(
	process.argv.slice(2).find((argument) => !argument.startsWith('--')) ?? 'dist/openapi.json',
);

/** Mirrors `src/openapi-tags.ts`, in its order. Kept as a literal so the check needs no build output. */
const DECLARED_TAGS = [
	'auth',
	'storefront-account',
	'cart',
	'checkout',
	'wishlist',
	'reviews',
	'blog',
	'events',
	'stores',
	'privacy',
	'orders',
	'payments',
	'shipping',
	'customers',
	'promotions',
	'currency',
	'catalog',
	'media',
	'stock',
	'purchases',
	'accounts',
	'gst',
	'payroll',
	'insights',
	'settings',
	'staff',
	'languages',
	'mailboxes',
	'health',
	'operations',
];

/** Mirrors `API_TAG_GROUPS`: the areas, in the order the reference shows them (portal brief A4). */
const TAG_GROUPS = [
	'Shop',
	'Orders and payments',
	'Catalogue',
	'Accounts',
	'Insights',
	'Settings',
	'Health and operations',
];

const HTTP_METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'];
const LOWER_CAMEL_CASE = /^[a-z][A-Za-z0-9]*$/;
/** Nest's fallback shape: `SomeController_method`. */
const NEST_DERIVED_ID = /^[A-Z][A-Za-z0-9]*Controller_[A-Za-z0-9]+$/;

let failures = 0;
const fail = (message) => {
	console.error(`check-openapi: ${message}`);
	failures += 1;
};

let document;
try {
	document = JSON.parse(readFileSync(documentPath, 'utf8'));
} catch (error) {
	console.error(`check-openapi: could not read ${documentPath} — ${error.message}`);
	console.error('check-openapi: run `pnpm --filter @saha-textile/api generate:openapi` first.');
	process.exit(1);
}

const operations = [];
for (const [path, item] of Object.entries(document.paths ?? {})) {
	for (const [method, operation] of Object.entries(item)) {
		if (!HTTP_METHODS.includes(method)) continue;
		operations.push({ path, method, operation });
	}
}

if (operations.length === 0) fail('no operations found — wrong document?');

const byId = new Map();
for (const { path, method, operation } of operations) {
	const where = `${method.toUpperCase()} ${path}`;
	const id = operation.operationId;

	if (typeof id !== 'string' || id.length === 0) {
		fail(`${where} has no operationId`);
	} else {
		if (NEST_DERIVED_ID.test(id)) {
			fail(`${where} uses the framework-derived id "${id}" — give it an explicit @ApiOperation({ operationId })`);
		} else if (!LOWER_CAMEL_CASE.test(id)) {
			fail(`${where} operationId "${id}" is not lowerCamelCase`);
		}
		if (byId.has(id)) fail(`operationId "${id}" is used by both ${byId.get(id)} and ${where}`);
		else byId.set(id, where);
	}

	const tags = operation.tags ?? [];
	if (tags.length === 0) fail(`${where} has no tag`);
	for (const tag of tags) {
		if (!DECLARED_TAGS.includes(tag)) fail(`${where} uses undeclared tag "${tag}" — add it to src/openapi-tags.ts`);
	}
}

const schemes = document.components?.securitySchemes ?? {};
for (const [name, scheme] of Object.entries(schemes)) {
	if (scheme?.type === 'http' && String(scheme.scheme).toLowerCase() === 'bearer') {
		fail(`security scheme "${name}" documents bearer auth, which this API does not accept (auth pass 4a)`);
	}
}
if (Object.keys(schemes).length === 0) fail('no security scheme documented — the session cookie should be described');

/**
 * Every advertised server must be HTTPS.
 *
 * The document describes a session carried by `__Host-` cookies, and that prefix requires
 * `Secure` — so a plain-HTTP server entry advertises an endpoint that can be reached but never
 * authenticated. A reader following the document would get a 401 with nothing explaining it.
 */
for (const server of document.servers ?? []) {
	if (!String(server.url).startsWith('https://')) {
		fail(`server "${server.url}" is not HTTPS, so it cannot carry the __Host- session this document describes`);
	}
}

// Declared tag order is part of the contract: an undeclared-but-used tag would otherwise only
// surface per-operation, and a tag declared without description reads as an empty namespace.
for (const declared of document.tags ?? []) {
	if (!DECLARED_TAGS.includes(declared.name)) fail(`document declares undeclared tag "${declared.name}"`);
	if (!declared.description) fail(`declared tag "${declared.name}" has no description`);
	if (!declared['x-displayName']) fail(`declared tag "${declared.name}" has no x-displayName`);
}
const declaredOrder = (document.tags ?? []).map((tag) => tag.name).filter((name) => DECLARED_TAGS.includes(name));
if (declaredOrder.join() !== DECLARED_TAGS.filter((name) => declaredOrder.includes(name)).join()) {
	fail('the document declares its tags out of the order in src/openapi-tags.ts');
}

// Every tag in exactly one area, the areas in the approved order.
const groups = document['x-tagGroups'] ?? [];
if (groups.map((group) => group.name).join() !== TAG_GROUPS.join()) {
	fail(`x-tagGroups must be ${TAG_GROUPS.join(', ')}, in that order`);
}
const grouped = groups.flatMap((group) => group.tags ?? []);
for (const tag of DECLARED_TAGS) {
	const count = grouped.filter((name) => name === tag).length;
	if (count !== 1) fail(`tag "${tag}" is in ${count} areas of x-tagGroups — it belongs in exactly one`);
}
for (const tag of grouped) {
	if (!DECLARED_TAGS.includes(tag)) fail(`x-tagGroups names undeclared tag "${tag}"`);
}

// Who may call each operation.
const ACCESS = new Set(['required', 'optional', 'none', 'opsKey']);
for (const { path, method, operation } of operations) {
	const where = `${method.toUpperCase()} ${path}`;
	const access = operation['x-saha-textile-access'];
	if (!access || !ACCESS.has(access.signIn)) fail(`${where} does not say who may call it (x-saha-textile-access)`);
	if (!Array.isArray(operation.security)) fail(`${where} has no security requirement`);
	for (const requirement of operation.security ?? []) {
		for (const name of Object.keys(requirement)) {
			if (!schemes[name]) fail(`${where} names security scheme "${name}", which the document does not declare`);
		}
	}
}

// Every reference resolves.
const components = document.components?.schemas ?? {};
const refs = new Set();
const collect = (value) => {
	if (Array.isArray(value)) value.forEach(collect);
	else if (value && typeof value === 'object') {
		for (const [key, inner] of Object.entries(value)) {
			if (key === '$ref' && typeof inner === 'string') refs.add(inner);
			else collect(inner);
		}
	}
};
collect(document.paths);
collect(components);
for (const ref of refs) {
	const name = ref.replace('#/components/schemas/', '');
	if (!ref.startsWith('#/components/schemas/') || !components[name]) fail(`$ref ${ref} does not resolve`);
}

if (failures > 0) {
	console.error(`\ncheck-openapi: ${failures} problem(s) in ${documentPath}.`);
	process.exit(1);
}

// The report: answers not described yet, by tag (portal brief A2 — they close area by area).
const described = (operation) =>
	Object.entries(operation.responses ?? {}).some(([code, response]) => /^2/.test(code) && response?.content);
const gaps = operations.filter(({ operation }) => !described(operation));
const requests = operations.filter(({ operation }) => operation.requestBody || (operation.parameters ?? []).length);
console.log(
	`check-openapi: OK (${operations.length} operations across ${Object.keys(document.paths ?? {}).length} paths, ` +
		`${byId.size} unique explicit ids, ${DECLARED_TAGS.length} declared tags in ${TAG_GROUPS.length} areas, ` +
		`access on every operation, ${refs.size} references resolved, https servers, no bearer scheme)`,
);
console.log(
	`check-openapi: ${requests.length} operations describe their request; ` +
		`${operations.length - gaps.length} describe their answer, ${gaps.length} still don't (--gaps lists them).`,
);
if (listGaps) {
	const byTag = new Map();
	for (const { path, method, operation } of gaps) {
		const tag = operation.tags?.[0] ?? '(none)';
		byTag.set(tag, [...(byTag.get(tag) ?? []), `${method.toUpperCase()} ${path} (${operation.operationId})`]);
	}
	for (const tag of DECLARED_TAGS.filter((name) => byTag.has(name))) {
		console.log(`\n${tag}: ${byTag.get(tag).length} without an answer shape`);
		for (const line of byTag.get(tag)) console.log(`  ${line}`);
	}
}
