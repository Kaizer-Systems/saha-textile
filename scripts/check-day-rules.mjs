#!/usr/bin/env node
/**
 * Every day the API takes from a request is judged by a date rule (date rules, Part 9). The calendar on the screen can
 * be passed by, so the API's own check is the one that counts, and a route that forgot it would save money received next
 * year. This finds the days by itself: for each route that writes (POST, PUT, PATCH, DELETE) it asks the contracts of
 * its body, its query and its address which of their fields take a day, a day with a time, a month or a year, and wants
 * an answer for each in `scripts/day-rules.json`:
 *
 *   "routes"   the field's date rule (`"receivedOn": "payment.receivedOn"`), which judges it at once or, for a draft,
 *              when it is posted or goes live (`"<rule> or <rule>"` when what is sent decides which); `"refused: <code>"`, when the service itself takes only one it finds or
 *              works out and refuses any other with that code; or `"free: <reason>"`, with the reason written out under
 *              "reasons"
 *   "toDo"     the days that have no rule yet, by the part of the code whose work it is. The list only gets shorter,
 *              and goes when it is empty
 *
 *   pnpm check:day-rules                       in `pnpm lint`: fails on a day without an answer, on an answer for a day
 *                                              or a route that is gone, on a rule that doesn't exist, that no service
 *                                              asks for or that no route names, on a refusal the API doesn't have
 *   node scripts/check-day-rules.mjs --list    every route with its days and their answers
 *
 * It reads what a route takes, not what its service does with it: that the rule is asked for on this very route is the
 * service's own test. A time of day alone (opening hours) is no date. A plain text field can hold anything, so it counts
 * when it is named like a day (`paidOn`, `billDate`, `month`); the stamp of the version that was read (`expectedUpdatedAt`)
 * does not. The files a person uploads and the messages of a courier or a gateway are judged where they are read.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { blankComments, CONTROLLER_ROOT } from './api-controllers.mjs';
import { readRoutes } from './portal/route-inventory.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const REGISTER = 'scripts/day-rules.json';
const CONTRACTS = 'packages/contracts/dist/index.js';
const CORE_ROOT = 'packages/core-domain/src';
const FREE = 'free: ';
const REFUSED = 'refused: ';
const OR = ' or ';

// ---------------------------------------------------------------------------------------------------------------
// The days in a contract

/** A field takes a kind of date when it takes the first text and none of the others, which only look like one. */
const KINDS = {
	day: ['2026-05-11', 'abcd-ef-gh', '11-2026-05'],
	'day and time': ['2026-05-11T10:30:00.000Z', 'abcdefgh-ijkl-0123456789', 'Abcd-ef-ghTij:kl:mn.opqZ'],
	month: ['2026-05', 'abcd-ef', '05-2026'],
	year: ['2026-27', 'abcd-ef', '27-2026'],
};
/** A plain text field that says it holds a day. */
const NAMED = /(?:^|[.\]])(?:[\w$]*(?:On|Date|At|Day|Month|Until)|date|on|day|month)$/;
/** The stamp of the version that was read, sent back to be compared (`expectedUpdatedAt`): nobody's day. */
const STAMP = /(?:^|[.\]])expected\w*At$/;

const takes = (field, text) => {
	try {
		return field.safeParse(text).success;
	} catch {
		return false;
	}
};

/** The kind of date one text field takes, `text` for a plain one named like a day, or null. */
function kindOf(field, path) {
	if (STAMP.test(path)) return null;
	const kinds = Object.entries(KINDS).filter(
		([, [real, ...others]]) => takes(field, real) && !others.some((other) => takes(field, other)),
	);
	if (kinds.length) return kinds.map(([kind]) => kind).join(' or ');
	return NAMED.test(path) && takes(field, 'any words') ? 'text' : null;
}

/** Every date a contract takes, by its path (`payments[].paidOn`), with its kind. */
export function daysIn(schema) {
	const found = new Map();
	const walk = (field, path, above) => {
		const def = field?._zod?.def;
		// A contract that holds itself (a tree) was read on the way down.
		if (!def || above.includes(field)) return;
		const into = (child, at = path) => walk(child, at, [...above, field]);
		const under = (key) => (path ? `${path}.${key}` : key);
		if (def.type === 'object') for (const [key, child] of Object.entries(def.shape)) into(child, under(key));
		else if (def.type === 'array') into(def.element, `${path}[]`);
		else if (def.type === 'tuple') for (const child of def.items) into(child, `${path}[]`);
		else if (def.type === 'record') {
			into(def.keyType, `${path}{key}`);
			into(def.valueType, `${path}{}`);
		} else if (def.type === 'union') for (const child of def.options) into(child);
		else if (def.type === 'intersection') [def.left, def.right].forEach((child) => into(child));
		else if (def.type === 'pipe') into(def.in);
		else if (def.type === 'lazy') into(def.getter());
		else if (def.innerType) into(def.innerType);
		else {
			const kind = kindOf(field, path);
			if (kind) found.set(path, kind);
		}
	};
	walk(schema, '', []);
	return found;
}

/**
 * The dates a route takes: `paidOn` in its body, `?from` in its query, `:month` in its address. What can't be read is
 * a problem, so nothing is passed over quietly.
 */
export function daysOf(route, contracts) {
	const days = new Map();
	const problems = [];
	for (const { from, part, contract } of route.takes) {
		const mark = { Body: '', Query: '?', Param: ':' }[from];
		const name = (path) => mark + [part, path].filter(Boolean).join('.');
		if (!contract) {
			// One piece of the address or the query, taken as it came.
			if (part && NAMED.test(part)) days.set(name(''), 'text');
			if (!part) problems.push(`${route.method} ${route.path}: its ${from.toLowerCase()} names no contract`);
			continue;
		}
		const made = contracts[contract];
		const schema = typeof made === 'function' && !made._zod ? made() : made;
		if (!schema?._zod) {
			problems.push(`${route.method} ${route.path}: the contracts have no ${contract}`);
			continue;
		}
		for (const [path, kind] of daysIn(schema)) days.set(name(path), kind);
	}
	return { days, problems };
}

/** Every route that writes and takes a date. */
export function routesWithDays(root, contracts) {
	const { routes, problems } = readRoutes(root);
	const taken = new Map();
	for (const route of routes.filter(({ method }) => method !== 'GET')) {
		const found = daysOf(route, contracts);
		problems.push(...found.problems);
		if (found.days.size) taken.set(`${route.method} ${route.path}`, found.days);
	}
	return { taken, problems };
}

// ---------------------------------------------------------------------------------------------------------------
// The rules the API asks for

/** The code of a folder, file by file, without its comments and its tests; `apart` is a folder left out. */
function* codeIn(folder, apart = null) {
	for (const name of readdirSync(folder)) {
		const path = join(folder, name);
		if (path === apart) continue;
		if (statSync(path).isDirectory()) yield* codeIn(path, apart);
		else if (/\.ts$/.test(name) && !/\.(?:test|spec)\.ts$/.test(name))
			yield blankComments(readFileSync(path, 'utf8'));
	}
}

/**
 * The rules some service asks for by name (`checkDay(rules, 'payment.receivedOn', …)`), outside the date rules
 * themselves. A form with many days hands them over in a list, each with its rule (`field: 'employee.joinedOn'`): core
 * and the date rules' own records make such lists. A name in a type (`'a' | 'b'`) is no asking.
 */
export function rulesAsked(root, rules) {
	const asked = new Set();
	const api = join(root, CONTROLLER_ROOT);
	const records = join(api, 'date-rules');
	const look = (code, asks) => {
		for (const text of code) {
			const said = text.replace(/\|\s*'[^']*'|'[^']*'\s*\|/g, '');
			for (const rule of rules) if (said.includes(asks(rule))) asked.add(rule);
		}
	};
	look(codeIn(api, records), (rule) => `'${rule}'`);
	for (const folder of [records, join(root, CORE_ROOT)]) look(codeIn(folder), (rule) => `field: '${rule}'`);
	return asked;
}

/** The codes an answer names: one, or two when each end has its own (`refused: undo_in_future or …`). */
const codesOf = (given) => given.slice(REFUSED.length).split(OR);

/** The codes a written reason names, each in backticks. */
const codesIn = (reason) => [...reason.matchAll(/`(\w+)`/g)].map(([, code]) => code);

/** The refusals the register names, in its answers and its reasons, that the API and core really have. */
export function refusalsKnown(root, { routes = {}, reasons = {} }) {
	const codes = [
		...Object.values(routes)
			.flatMap((days) => Object.values(days))
			.filter((given) => given.startsWith(REFUSED))
			.flatMap(codesOf),
		...Object.values(reasons).flatMap(codesIn),
	];
	const known = new Set();
	if (codes.length)
		for (const folder of [join(root, CONTROLLER_ROOT), join(root, CORE_ROOT)])
			for (const text of codeIn(folder))
				for (const code of codes) if (new RegExp(`['"\`:]${code}\\b`).test(text)) known.add(code);
	return known;
}

// ---------------------------------------------------------------------------------------------------------------
// The register

const some = (days) => Object.entries(days ?? {});

/**
 * What is wrong between the days the routes take and the register: one sentence each.
 * `taken` route → its days; `rules` every date rule there is; `asked` those the services ask for; `refusals` the codes
 * the API answers with, of those the register names.
 */
export function problemsIn(register, taken, rules, asked, refusals = new Set()) {
	const { reasons = {}, unnamed = {}, routes = {}, toDo = {} } = register;
	const found = [];
	const answered = new Set();
	const named = new Set();
	const usedReasons = new Set();
	const at = (route, day) => `${route} ${day}`;
	const answer = (route, day) => {
		if (!taken.get(route)?.has(day))
			found.push(`${at(route, day)}: this route takes no such day now. Take it off ${REGISTER}`);
		else if (answered.has(at(route, day))) found.push(`${at(route, day)}: it has two answers`);
		answered.add(at(route, day));
	};
	for (const [route, days] of some(routes))
		for (const [day, given] of some(days)) {
			answer(route, day);
			if (given.startsWith(FREE)) {
				const reason = given.slice(FREE.length);
				usedReasons.add(reason);
				if (!reasons[reason]) found.push(`${at(route, day)}: the reason "${reason}" isn't written out`);
			} else if (given.startsWith(REFUSED)) {
				for (const code of codesOf(given))
					if (!refusals.has(code)) found.push(`${at(route, day)}: the API has no refusal "${code}"`);
			} else
				for (const rule of given.split(OR)) {
					named.add(rule);
					if (!rules.includes(rule)) found.push(`${at(route, day)}: there is no date rule "${rule}"`);
					else if (!asked.has(rule))
						found.push(`${at(route, day)}: no service asks for the date rule "${rule}"`);
				}
		}
	for (const { routes: waiting } of Object.values(toDo))
		for (const [route, days] of some(waiting)) for (const day of days) answer(route, day);
	for (const [route, days] of taken)
		for (const [day, kind] of days)
			if (!answered.has(at(route, day)))
				found.push(
					`${at(route, day)} (${kind}): no date rule judges it. Add a rule (contracts and core date-rules), ask for it in the service, and name it in ${REGISTER}`,
				);
	for (const rule of rules)
		if (named.has(rule) && unnamed[rule]) found.push(`"${rule}": a route names it now. Take it off "unnamed"`);
		else if (!named.has(rule) && !unnamed[rule])
			found.push(`"${rule}": no route in ${REGISTER} names this date rule. Name it where its day is taken`);
	for (const rule of Object.keys(unnamed))
		if (!rules.includes(rule)) found.push(`"${rule}": there is no such date rule. Take it off "unnamed"`);
	for (const [reason, text] of Object.entries(reasons)) {
		if (!usedReasons.has(reason)) found.push(`the reason "${reason}" is used by no day. Take it out`);
		for (const code of codesIn(text))
			if (!refusals.has(code)) found.push(`the reason "${reason}": the API has no refusal "${code}"`);
	}
	return found;
}

/** How many days are judged, refused by the service itself, free on purpose, and still to do, by whose work it is. */
export function counts(register) {
	const given = some(register.routes).flatMap(([, days]) => Object.values(days));
	const free = given.filter((text) => text.startsWith(FREE)).length;
	const refused = given.filter((text) => text.startsWith(REFUSED)).length;
	const toDo = some(register.toDo).map(([who, { routes }]) => [who, Object.values(routes).flat().length]);
	return { judged: given.length - free - refused, refused, free, toDo };
}

export async function main(argv, { root = ROOT, log = console.log, error = console.error } = {}) {
	const contracts = await import(pathToFileURL(join(root, CONTRACTS)).href).catch(() => null);
	if (!contracts) {
		error(`check-day-rules: ${CONTRACTS} isn't built. Run \`pnpm check:day-rules\`, which builds it first`);
		return 1;
	}
	const register = JSON.parse(readFileSync(join(root, REGISTER), 'utf8'));
	const { taken, problems } = routesWithDays(root, contracts);
	const rules = contracts.DATE_FIELD_IDS;
	if (argv.includes('--list')) {
		const waiting = new Map(
			some(register.toDo).flatMap(([who, { routes }]) =>
				some(routes).flatMap(([route, days]) => days.map((day) => [`${route} ${day}`, `to do: ${who}`])),
			),
		);
		for (const [route, days] of taken) {
			log(route);
			for (const [day, kind] of days)
				log(
					`    ${day} (${kind}): ${register.routes[route]?.[day] ?? waiting.get(`${route} ${day}`) ?? 'NOTHING'}`,
				);
		}
		return 0;
	}
	problems.push(...problemsIn(register, taken, rules, rulesAsked(root, rules), refusalsKnown(root, register)));
	if (problems.length) {
		error(`check-day-rules: ${problems.length} problem(s)`);
		for (const problem of problems) error(`  ${problem}`);
		return 1;
	}
	const { judged, refused, free, toDo } = counts(register);
	const left = toDo.map(([who, days]) => `${days} ${who}`).join(', ');
	log(
		`check-day-rules: OK (${taken.size} routes take a day: ${judged} judged by a date rule, ${refused} by the service itself, ${free} free on purpose${left ? `; still to do: ${left}` : ''})`,
	);
	return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
	process.exitCode = await main(process.argv.slice(2));
