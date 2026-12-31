#!/usr/bin/env node
/**
 * Every save that adds something adds it once. Somebody presses Save twice, or again because the answer got lost on the
 * way, and there must be one supplier, one order, one payment. A route that adds says so with `@AddsOnce` (or
 * `@AddsEachOnce`), and its service adds inside `addingOnce(…)`, which keeps the form's once-only key in the record's own
 * database step. A new route that forgot it would add twice and nobody would notice, so each route that writes (POST, PUT,
 * PATCH) either carries the mark or stands in `scripts/adds-once.json` with why it needs none:
 *
 *   "routes"   the routes by reason; the reasons are written out under "reasons"
 *   "own"      a route with a reason of its own
 *   "toDo"     the routes that add and don't take the key yet, by the part of the code whose work it is. The list only
 *              gets shorter, and goes when it is empty
 *
 *   pnpm check:adds-once                       in `pnpm lint`: fails on a route with neither a mark nor a reason, or with
 *                                              both; on a line for a route that is gone; on a mark whose kind no service
 *                                              adds, and a kind added that no route is marked with; on a marked route
 *                                              that no test saves twice
 *   node scripts/check-adds-once.mjs --list    every route that writes, with its mark or its reason
 *
 * It reads that the mark and the step are there, not that they work: `savesOnce` (apps/api/test/accuracy/saves-once.ts)
 * sends each marked route twice, to two copies of the API at the same moment. The reason of a route comes from reading
 * its code, never from its name.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { blankComments, CONTROLLER_ROOT } from './api-controllers.mjs';
import { readRoutes } from './portal/route-inventory.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const REGISTER = 'scripts/adds-once.json';
const TESTS = 'apps/api/test';
const PAGES = ['apps/admin/src', 'apps/storefront/src'];
/** The one file that names a save apart from its form's others: `eachOnce`, `onceFor` and `onceStep` are what a page says. */
const NAMING = /\/core\/interceptors\/(?:once-saves|request-flags|once-key\.interceptor)\.ts$/;
const WRITES = new Set(['POST', 'PUT', 'PATCH']);

/** The files of a folder, tests included, each with its text. */
function* codeIn(folder) {
	for (const name of readdirSync(folder)) {
		const path = join(folder, name);
		if (statSync(path).isDirectory()) yield* codeIn(path);
		else if (name.endsWith('.ts')) yield { path, text: readFileSync(path, 'utf8') };
	}
}

const isTest = (path) => /\.(?:test|spec)\.ts$/.test(path);

/** The kinds the services add, each as the step names it: `addingOnce(this.transactions, 'supplier', …)`. */
export function kindsAdded(root) {
	const kinds = new Set();
	const own = join(root, CONTROLLER_ROOT, 'common', 'once');
	for (const { path, text } of codeIn(join(root, CONTROLLER_ROOT))) {
		if (isTest(path) || path.startsWith(own)) continue;
		for (const [, kind] of blankComments(text).matchAll(/\badding(?:Once|EachOnce)?\([^'"`;{}]*'(\w+)'/g))
			kinds.add(kind);
	}
	return kinds;
}

/** The routes a test saves twice: the cases of `savesOnce`, each with its `route`. */
export function routesSavedTwice(root) {
	const routes = new Set();
	for (const { path, text } of codeIn(join(root, TESTS)))
		if (isTest(path) && text.includes('savesOnce('))
			for (const [, route] of text.matchAll(/\broute: '((?:POST|PUT|PATCH) [^']+)'/g)) routes.add(route);
	return routes;
}

/** Pages that set a save's name themselves. The check of two items with one name, and what a name may be, stand in one place. */
export function namedByHand(root) {
	const found = [];
	for (const folder of PAGES)
		for (const { path, text } of codeIn(join(root, folder)))
			if (!isTest(path) && !NAMING.test(path) && /\bONCE_(?:ITEM|STEP)\b/.test(blankComments(text)))
				found.push(relative(root, path));
	return found;
}

/** Every line of the register: the route, its reason, and the reason's name where it has one. */
function linesOf({ reasons = {}, routes = {}, own = {}, toDo = {} }) {
	const lines = [];
	for (const [name, list] of Object.entries(routes))
		for (const route of list) lines.push({ route, name, reason: reasons[name] ?? '' });
	for (const [route, reason] of Object.entries(own)) lines.push({ route, name: null, reason });
	for (const [who, list] of Object.entries(toDo))
		for (const route of list) lines.push({ route, name: null, reason: `to do: ${who}` });
	return lines;
}

/**
 * What is wrong between the API's routes and the register: one sentence each. `writing` route → the kind it is marked
 * with, or null; `added` the kinds the services add; `tested` the routes a test saves twice.
 */
export function problemsIn(register, writing, added, tested) {
	const found = [];
	const seen = new Set();
	for (const { route, reason } of linesOf(register)) {
		if (!writing.has(route)) found.push(`${route}: the API has no such route now. Take it off ${REGISTER}`);
		else if (writing.get(route))
			found.push(`${route}: it is marked, so it needs no reason. Take it off ${REGISTER}`);
		else if (seen.has(route)) found.push(`${route}: it has two reasons`);
		else if (!reason.trim()) found.push(`${route}: its reason isn't written out`);
		seen.add(route);
	}
	for (const name of Object.keys(register.reasons ?? {}))
		if (!register.routes?.[name]?.length) found.push(`the reason "${name}" is used by no route. Take it out`);
	const marked = new Set();
	for (const [route, kind] of writing) {
		if (kind === null) {
			if (!seen.has(route))
				found.push(
					`${route}: pressed twice, does it add twice? Mark it @AddsOnce and add in addingOnce(…), or write its reason in ${REGISTER}`,
				);
			continue;
		}
		marked.add(kind);
		if (!added.has(kind))
			found.push(`${route}: it is marked '${kind}', and no service adds one with addingOnce(…)`);
		if (!tested.has(route)) found.push(`${route}: no test saves it twice. Give it a case in savesOnce(…)`);
	}
	for (const kind of added)
		if (!marked.has(kind))
			found.push(`'${kind}': a service adds one with addingOnce(…), and no route is marked with it`);
	return found;
}

/** Every route that writes, with the kind it is marked with, or null. */
export function writingRoutes(root) {
	const { routes, problems } = readRoutes(root);
	return {
		writing: new Map(
			routes
				.filter(({ method }) => WRITES.has(method))
				.map(({ method, path, addsOnce }) => [`${method} ${path}`, addsOnce]),
		),
		problems,
	};
}

export function main(argv, { root = ROOT, log = console.log, error = console.error } = {}) {
	const register = JSON.parse(readFileSync(join(root, REGISTER), 'utf8'));
	const { writing, problems } = writingRoutes(root);
	if (argv.includes('--list')) {
		const reasons = new Map(linesOf(register).map(({ route, reason }) => [route, reason]));
		for (const [route, kind] of writing)
			log(`${route}\n    ${kind ? `adds once: ${kind}` : (reasons.get(route) ?? 'NOTHING')}`);
		return 0;
	}
	problems.push(...problemsIn(register, writing, kindsAdded(root), routesSavedTwice(root)));
	for (const path of namedByHand(root))
		problems.push(
			`${path}: it names a save by itself. Say it with eachOnce, onceFor or onceStep (core/interceptors/once-saves.ts)`,
		);
	if (problems.length) {
		error(`check-adds-once: ${problems.length} problem(s)`);
		for (const problem of problems) error(`  ${problem}`);
		return 1;
	}
	const marked = [...writing.values()].filter(Boolean).length;
	const toDo = Object.entries(register.toDo ?? {}).map(([who, routes]) => `${routes.length} ${who}`);
	log(
		`check-adds-once: OK (${writing.size} routes write: ${marked} add once, ${writing.size - marked} with their reason${toDo.length ? `; still to do: ${toDo.join(', ')}` : ''})`,
	);
	return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
	process.exitCode = main(process.argv.slice(2));
