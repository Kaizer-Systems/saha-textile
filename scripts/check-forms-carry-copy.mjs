#!/usr/bin/env node
/**
 * Two people open the same record, and both save. Without more, the second save writes its whole form over the first
 * one's: a permission that was taken away comes back, a new price is the old one again, and nobody is told. So a save that
 * writes over a record names the copy it was made from, and the API refuses an older one
 * (`refuseOlderCopy`, apps/api/src/common/coded-refusal.ts). The admin says "Someone else saved this first".
 *
 * This check reads every admin route that writes over a record: each PUT and PATCH, and each POST that
 * `scripts/adds-once.json` says writes over its record. What it takes (`packages/contracts`) has to name the copy, in one
 * of the fields of `COPY`, and has to ask for it: one that may be left out is a save that can forget it. A route that
 * doesn't stands in `scripts/forms-carry-copy.json`:
 *
 *   "routes"   the routes that need none, by reason; the reasons are written out under "reasons"
 *   "toDo"     the routes that still have to, by whose work it is. The list only gets shorter, and goes when it is empty
 *
 *   pnpm check:forms-carry-copy                      in `pnpm lint`: fails on a route that neither names its copy nor has
 *                                                    a reason, and on a line for a route that is gone or names its
 *                                                    copy by now
 *   node scripts/check-forms-carry-copy.mjs --list   every route it reads, with the field or the reason
 *
 * It reads that the copy is asked for, not that the service compares it: the replica-set tests do that, with two people
 * who open one record. No build is needed: the contracts are read from source.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { REGISTER as ADDS_ONCE } from './check-adds-once.mjs';
import { readRoutes } from './portal/route-inventory.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ts = createRequire(join(ROOT, 'package.json'))('typescript');

export const REGISTER = 'scripts/forms-carry-copy.json';
const CONTRACTS = 'packages/contracts/src';
/** What a save calls the copy it was made from. */
const COPY = new Set([
	'revision',
	'expectedRevision',
	'version',
	'expectedVersion',
	'expectedUpdatedAt',
	'expectedIds',
	'asRead',
]);
/** What makes a field one that may be left out. */
const LEFT_OUT = new Set(['optional', 'nullish', 'default', 'prefault', 'catch']);

/** The schemas of `packages/contracts`, each name with the expression it is made by. */
export function schemasIn(root) {
	const schemas = new Map();
	const read = (folder) => {
		for (const name of readdirSync(folder)) {
			const path = join(folder, name);
			if (statSync(path).isDirectory()) read(path);
			else if (/(?<!\.test)\.ts$/.test(name)) {
				const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
				for (const statement of source.statements)
					if (ts.isVariableStatement(statement))
						for (const { name: own, initializer } of statement.declarationList.declarations)
							if (ts.isIdentifier(own) && initializer) schemas.set(own.text, initializer);
			}
		}
	};
	read(join(root, CONTRACTS));
	return schemas;
}

/** The methods called on a schema, outermost first, and what the first one is called on. */
function callsOn(node) {
	const calls = [];
	let at = node;
	while (ts.isCallExpression(at) && ts.isPropertyAccessExpression(at.expression)) {
		calls.push({ name: at.expression.name.text, args: at.arguments });
		at = at.expression.expression;
	}
	return { calls, base: at };
}

/** The field that names the copy, and whether the save has to name it; null when there is none. */
export function copyIn(node, schemas, seen = new Set()) {
	if (ts.isIdentifier(node)) {
		const made = schemas.get(node.text);
		if (!made || seen.has(node.text)) return null;
		return copyIn(made, schemas, new Set([...seen, node.text]));
	}
	if (ts.isObjectLiteralExpression(node)) {
		for (const part of node.properties) {
			if (ts.isSpreadAssignment(part)) {
				const spread = copyIn(part.expression, schemas, seen);
				if (spread) return spread;
			}
			if (!ts.isPropertyAssignment(part) || !COPY.has(part.name.text)) continue;
			return {
				field: part.name.text,
				asked: !callsOn(part.initializer).calls.some(({ name }) => LEFT_OUT.has(name)),
			};
		}
		return null;
	}
	// `Something.shape` stands for its schema.
	if (ts.isPropertyAccessExpression(node)) return copyIn(node.expression, schemas, seen);
	if (!ts.isCallExpression(node)) return null;
	const found = [];
	if (ts.isPropertyAccessExpression(node.expression)) found.push(copyIn(node.expression.expression, schemas, seen));
	const called = ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text : '';
	const parts = node.arguments.flatMap((part) => (ts.isArrayLiteralExpression(part) ? [...part.elements] : [part]));
	if (called === 'union' || called === 'discriminatedUnion') {
		const each = parts.filter((part) => !ts.isStringLiteral(part)).map((part) => copyIn(part, schemas, seen));
		const named = each.find(Boolean);
		return named ? { ...named, asked: each.every((one) => one?.asked) } : null;
	}
	if (called === 'omit' && node.arguments[0]?.properties?.some((part) => COPY.has(part.name?.text))) return null;
	if (!['pick', 'omit', 'refine', 'superRefine', 'transform', 'default', 'describe'].includes(called))
		found.push(...parts.map((part) => copyIn(part, schemas, seen)));
	// What extends a schema comes after it, and takes the place of a field of the same name.
	const copy = found.findLast(Boolean) ?? null;
	return copy && called === 'partial' ? { ...copy, asked: false } : copy;
}

/** Every line of the register: the route, its reason, and whether it is still to do. */
function linesOf({ reasons = {}, routes = {}, toDo = {} }) {
	const lines = [];
	for (const [name, list] of Object.entries(routes))
		for (const route of list) lines.push({ route, reason: reasons[name] ?? '', name });
	for (const [who, list] of Object.entries(toDo))
		for (const route of list) lines.push({ route, reason: `to do: ${who}`, name: null });
	return lines;
}

/**
 * The admin's routes that write over a record, each with the copy it takes: `{ field, asked }`, or null. `over` is what
 * `scripts/adds-once.json` says writes over its record. A PUT or a PATCH writes over one also where it adds as well
 * (`@AddsOnce`, a list whose rows are new or old).
 */
export function savesIn(root, over) {
	const { routes, problems } = readRoutes(root);
	const schemas = schemasIn(root);
	const saves = new Map();
	for (const { method, path, takes } of routes) {
		const route = `${method} ${path}`;
		if (!path.startsWith('/admin/')) continue;
		if (method !== 'PUT' && method !== 'PATCH' && !over.has(route)) continue;
		const bodies = takes.filter(({ from, contract }) => from === 'Body' && schemas.has(contract));
		saves.set(route, bodies.map(({ contract }) => copyIn(schemas.get(contract), schemas)).find(Boolean) ?? null);
	}
	return { saves, problems };
}

/** What is wrong between the routes and the register: one sentence each. */
export function problemsIn(register, saves) {
	const found = [];
	const seen = new Set();
	for (const { route, reason, name } of linesOf(register)) {
		if (!saves.has(route)) found.push(`${route}: no such route writes over a record now. Take it off ${REGISTER}`);
		else if (saves.get(route)?.asked)
			found.push(`${route}: it asks for its copy (${saves.get(route).field}). Take it off ${REGISTER}`);
		else if (seen.has(route)) found.push(`${route}: it has two reasons`);
		else if (!reason.trim()) found.push(`${route}: the reason "${name}" isn't written out`);
		seen.add(route);
	}
	for (const name of Object.keys(register.reasons ?? {}))
		if (!register.routes?.[name]?.length) found.push(`the reason "${name}" is used by no route. Take it out`);
	for (const [route, copy] of saves) {
		if (copy?.asked || seen.has(route)) continue;
		found.push(
			copy
				? `${route}: its contents may leave out ${copy.field}, and the save is then taken as the newest. Ask for it`
				: `${route}: it writes over the record without saying which copy it was made from. Send expectedUpdatedAt and refuse an older one (refuseOlderCopy), or write its reason in ${REGISTER}`,
		);
	}
	return found;
}

export function main(argv, { root = ROOT, log = console.log, error = console.error } = {}) {
	const register = JSON.parse(readFileSync(join(root, REGISTER), 'utf8'));
	const { routes = {} } = JSON.parse(readFileSync(join(root, ADDS_ONCE), 'utf8'));
	const { saves, problems } = savesIn(root, new Set([...(routes.over ?? []), ...(routes.copy ?? [])]));
	if (argv.includes('--list')) {
		const reasons = new Map(linesOf(register).map(({ route, reason }) => [route, reason]));
		for (const [route, copy] of saves)
			log(`${route}\n    ${copy?.asked ? `names its copy: ${copy.field}` : (reasons.get(route) ?? 'NOTHING')}`);
		return 0;
	}
	problems.push(...problemsIn(register, saves));
	if (problems.length) {
		error(`check-forms-carry-copy: ${problems.length} problem(s)`);
		for (const problem of problems) error(`  ${problem}`);
		return 1;
	}
	const named = [...saves.values()].filter((copy) => copy?.asked).length;
	const toDo = Object.entries(register.toDo ?? {}).map(([who, list]) => `${list.length} ${who}`);
	log(
		`check-forms-carry-copy: OK (${saves.size} routes write over a record: ${named} name their copy, ${saves.size - named} with their reason${toDo.length ? `; still to do: ${toDo.join(', ')}` : ''})`,
	);
	return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
	process.exitCode = main(process.argv.slice(2));
