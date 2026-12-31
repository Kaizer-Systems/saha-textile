#!/usr/bin/env node
/**
 * What a step decides on is read in that step, and what it saves is saved in it.
 *
 * A step (`withTransaction`) is saved whole or not at all, and the database runs it again when another step changed a row
 * it writes. Both hold only for what is read and written with the step's own session. A store method that reads without
 * it shows the rows as they are outside: without what the step has just written, and with nothing to stop somebody else
 * from changing them before the step is saved. A store method that writes without it stays written when the step is
 * undone.
 *
 * This check starts at every `withTransaction` of the API and follows the calls, through services, the core's ports and
 * the functions handed on, to the store methods of `packages/adapters-db-mongo`. It lists each place in a step that
 * calls a store method whose query carries no session, and each that sends two queries on the session at once:
 *
 *   reads     the rows are read outside the step
 *   writes    the rows are saved outside the step, and again each time the step runs again
 *   together  a `Promise.all` or `allSettled` of which two parts, or each row of a list, ask with the step's session: it
 *             takes one operation at a time, and MongoDB promises nothing for two
 *
 * What to do about a finding: put the step on the store method's query, `.session(sessionFrom(context) ?? null)` on a
 * read and `{ session: sessionFrom(context) }` on a write (`sessionFrom` finds the running step by itself when no context
 * is given), and await the reads of a step one after the other, never in a `Promise.all` (for a list, `readEach` of
 * `apps/api/src/infra`). `apps/api/test/no-parallel-session-operations.test.ts` refuses the same where one file shows it,
 * in a step's own callback or beside a context; this check follows the calls. A read in the step guards a rule only
 * together with a write the other step makes too: the same row, a unique key or a turn (`CashRepository.takeTurns`).
 *
 * A place where it is right as it is stands in `scripts/reads-outside-steps.json` with its reason: `everywhere` for facts
 * no step decides against somebody else (who is asking, a setting, the company's details), `places` for a store method
 * that may be called outside the step only where it is named, `together` for a place whose parts never meet on the
 * session. An entry that nothing matches any more fails too.
 *
 *   pnpm check:steps-read-inside                    exits 1 on a finding the list doesn't hold (in `pnpm lint`)
 *   node scripts/check-steps-read-inside.mjs --all  every place found, listed or not, as JSON
 *
 * It reads the code only. A query built by a helper that hands the session on in a way it can't follow is listed as if it
 * carried none; the database tests of a repair show what a step really sees.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ts = createRequire(join(ROOT, 'package.json'))('typescript');

export const LIST = 'scripts/reads-outside-steps.json';
const API = 'apps/api/src';
const CORE = 'packages/core-domain/src';
const STORE = 'packages/adapters-db-mongo/src';

const READS = new Set(
	'find findOne findById countDocuments estimatedDocumentCount distinct aggregate exists'.split(' '),
);
const WRITES = new Set(
	`create insertMany insertOne bulkWrite bulkSave updateOne updateMany replaceOne findOneAndUpdate findByIdAndUpdate
	findOneAndReplace findOneAndDelete findByIdAndDelete deleteOne deleteMany`.split(/\s+/),
);
/**
 * `session: x`, `{ session }`, `.session(x)`, or whatever asks for the running step by itself (`sessionFrom()`, with or
 * without a context); a sign-in's own session (`sessionId`, `...session`) is none.
 */
const CARRIES = /(?<![.\w])session\s*(:|,|\})|\.session\(|\bsessionFrom\(/;

const isFunction = (node) => ts.isFunctionLike(node) && Boolean(node.body);
const each = (node, visit) => {
	visit(node);
	ts.forEachChild(node, (child) => each(child, visit));
};

/** Every `.ts` file below a folder, tests left out. */
function filesBelow(root, dir) {
	if (!existsSync(join(root, dir))) return [];
	return readdirSync(join(root, dir))
		.sort()
		.flatMap((name) => {
			const path = `${dir}/${name}`;
			if (statSync(join(root, path)).isDirectory()) return filesBelow(root, path);
			return name.endsWith('.ts') && !/\.(test|spec|d)\.ts$/.test(name) ? [path] : [];
		});
}

/** The API, the core and the store read together, with the API's own settings and every package read from its source. */
function programFor(root) {
	const config = ts.getParsedCommandLineOfConfigFile(
		join(root, 'apps/api/tsconfig.json'),
		{},
		{ ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => undefined },
	);
	const paths = {};
	for (const name of readdirSync(join(root, 'packages'))) {
		const index = join(root, 'packages', name, 'src/index.ts');
		if (existsSync(index)) paths[`@saha-textile/${name}`] = [index];
	}
	const { rootDir: _rootDir, ...options } = config?.options ?? {};
	return ts.createProgram(
		[API, CORE, STORE].flatMap((dir) => filesBelow(root, dir)).map((file) => join(root, file)),
		{ ...options, noEmit: true, skipLibCheck: true, composite: false, incremental: false, paths },
	);
}

/** `Class.method`, `Class.method` for a function inside it, or a plain function's own name. */
function placeOf(node) {
	let own = '';
	let owner = '';
	for (let up = node; up; up = up.parent) {
		if (ts.isConstructorDeclaration(up)) own = 'constructor';
		else if (isFunction(up)) {
			const named = ts.isArrowFunction(up) || ts.isFunctionExpression(up) ? up.parent : up;
			if (named?.name && ts.isIdentifier(named.name)) own = named.name.text;
		}
		if (ts.isClassLike(up)) owner = up.name?.text ?? '';
	}
	return [owner, own].filter(Boolean).join('.') || 'the file itself';
}

/** Every place in a step that calls a store method whose query carries no session, or that asks twice at once with it. */
export function placesOutside(root = ROOT) {
	const program = programFor(root);
	const checker = program.getTypeChecker();
	const fileOf = (node) => relative(root, node.getSourceFile().fileName);
	const lineOf = (node) => node.getSourceFile().getLineAndCharacterOfPosition(node.getStart()).line + 1;
	// Everything written here, the other packages the API imports included; what is installed is left out.
	const ours = program
		.getSourceFiles()
		.filter((file) => /^(apps|packages)\/[^/]+\/src\//.test(relative(root, file.fileName)));
	const symbolAt = (node) => {
		const symbol = checker.getSymbolAtLocation(node);
		return symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
	};

	const calls = [];
	const classes = [];
	/** The names of all functions written here: a call of anything else leads nowhere. */
	const names = new Set();
	for (const file of ours)
		each(file, (node) => {
			if (ts.isCallExpression(node)) calls.push(node);
			if (ts.isClassLike(node)) classes.push(node);
			if (node.name && ts.isIdentifier(node.name)) names.add(node.name.text);
		});

	// A port's method leads to the store that implements it, and a class's to those that extend it.
	const implementers = new Map();
	const above = (type, seen = new Set()) => {
		if (!type.symbol || seen.has(type.symbol)) return seen;
		seen.add(type.symbol);
		for (const declaration of type.symbol.declarations ?? [])
			for (const clause of declaration.heritageClauses ?? [])
				for (const named of clause.types) above(checker.getTypeAtLocation(named), seen);
		return seen;
	};
	for (const node of classes) {
		const type = checker.getTypeAtLocation(node);
		for (const symbol of above(type))
			if (symbol !== type.symbol) implementers.set(symbol, [...(implementers.get(symbol) ?? []), node]);
	}

	const functionIn = (declaration) => {
		if (isFunction(declaration)) return declaration;
		return declaration.initializer && isFunction(declaration.initializer) ? declaration.initializer : null;
	};
	/** The functions a call can run: the one named, or each that implements it; a parameter stands for what is handed in. */
	const calledBy = (call) => {
		const callee = ts.isPropertyAccessExpression(call.expression) ? call.expression.name : call.expression;
		if (!ts.isIdentifier(callee) || !names.has(callee.text)) return [];
		const symbol = symbolAt(callee);
		return (symbol?.declarations ?? []).flatMap((declaration) => {
			if (ts.isParameter(declaration)) return [declaration];
			const own = functionIn(declaration);
			const owner = declaration.parent;
			const others =
				owner && (ts.isInterfaceDeclaration(owner) || ts.isClassLike(owner))
					? (implementers.get(owner.symbol) ?? []).flatMap((node) =>
							node.members.filter((member) => member.name?.getText() === symbol.name).map(functionIn),
						)
					: [];
			return [own, ...others].filter(Boolean);
		});
	};
	const targets = new Map(calls.map((call) => [call, calledBy(call)]));
	const callers = new Map();
	for (const [call, found] of targets) for (const fn of found) callers.set(fn, [...(callers.get(fn) ?? []), call]);

	/** The store's own queries: those without a session, and those that carry the step's. */
	const bare = new Map();
	const carried = new Set();
	for (const call of calls) {
		if (!fileOf(call).startsWith(`${STORE}/`) || !ts.isPropertyAccessExpression(call.expression)) continue;
		const method = call.expression.name.text;
		const kind = WRITES.has(method) ? 'writes' : READS.has(method) ? 'reads' : null;
		if (!kind || !/Model\b|[cC]ollection\b|^this\.model\b/.test(call.expression.expression.getText())) continue;
		let whole = call;
		while (
			(ts.isPropertyAccessExpression(whole.parent) || ts.isCallExpression(whole.parent)) &&
			whole.parent.expression === whole
		)
			whole = whole.parent;
		// Options handed over in a variable, or made by a short function of the store's own, are read where they are made.
		const options = [];
		for (const argument of call.arguments)
			each(argument, (node) => {
				const made = ts.isIdentifier(node) && symbolAt(node)?.declarations?.[0];
				if (made && (ts.isVariableDeclaration(made) || isFunction(made))) options.push(made.getText());
			});
		if ([whole.getText(), ...options.filter((text) => text.length < 400)].some((text) => CARRIES.test(text)))
			carried.add(call);
		else bare.set(call, { kind, at: `${fileOf(call)}:${lineOf(call)}` });
	}

	// Everything that can run in a step, breadth first, each with the way it was reached.
	const inside = new Map();
	const waiting = [];
	const enter = (fn, from) => {
		if (inside.has(fn)) return;
		inside.set(fn, from);
		waiting.push(fn);
	};
	const handedIn = (argument) => {
		if (!argument) return [];
		if (isFunction(argument)) return [argument];
		if (ts.isCallExpression(argument) && argument.expression.getText().endsWith('.bind'))
			return handedIn(argument.expression.expression);
		if (!ts.isIdentifier(argument) && !ts.isPropertyAccessExpression(argument)) return [];
		const symbol = symbolAt(ts.isIdentifier(argument) ? argument : argument.name);
		return (symbol?.declarations ?? []).flatMap((d) => (ts.isParameter(d) ? [d] : [functionIn(d)].filter(Boolean)));
	};
	// A function handed to the step itself runs in it whoever calls, and with it every caller's own function it is
	// given. One that a function runs outside of that counts for the callers that are in a step.
	const always = new Set();
	const taken = new Set();
	const sometimes = new Map();
	const seen = new Set();
	const hand = (parameter, from, onlySeen) => {
		const index = parameter.parent.parameters.indexOf(parameter);
		for (const call of callers.get(parameter.parent) ?? []) {
			if (onlySeen && !seen.has(call)) continue;
			for (const given of handedIn(call.arguments[index])) {
				const step = { call, from };
				if (!ts.isParameter(given)) {
					if (!onlySeen) always.add(given);
					enter(given, step);
				} else if (onlySeen) {
					if (!sometimes.has(given)) sometimes.set(given, step);
				} else take(given, step);
			}
		}
	};
	function take(parameter, from) {
		if (taken.has(parameter)) return;
		taken.add(parameter);
		hand(parameter, from, false);
	}
	const run = (call, parameter, from) => {
		for (let up = call.parent; up && up !== parameter.parent; up = up.parent)
			if (always.has(up)) return take(parameter, from);
		if (!sometimes.has(parameter)) sometimes.set(parameter, from);
	};
	for (const call of calls) {
		if (!ts.isPropertyAccessExpression(call.expression) || call.expression.name.text !== 'withTransaction')
			continue;
		for (const given of handedIn(call.arguments[0])) {
			if (ts.isParameter(given)) take(given, { call, from: null });
			else {
				always.add(given);
				enter(given, { call, from: null });
			}
		}
	}
	for (;;) {
		if (!waiting.length) for (const [parameter, from] of [...sometimes]) hand(parameter, from, true);
		const fn = waiting.shift();
		if (!fn) break;
		each(fn.body, (node) => {
			if (!ts.isCallExpression(node)) return;
			seen.add(node);
			for (const target of targets.get(node)) {
				if (ts.isParameter(target)) run(node, target, { call: node, from: fn });
				else enter(target, { call: node, from: fn });
			}
		});
	}

	/** The queries without a session one store method runs, itself or through the store's own helpers. */
	const queriesOf = (fn, met = new Set()) => {
		if (met.has(fn)) return [];
		met.add(fn);
		const found = [];
		each(fn.body, (node) => {
			if (!ts.isCallExpression(node)) return;
			if (bare.has(node)) found.push(bare.get(node));
			for (const target of targets.get(node))
				if (!ts.isParameter(target) && fileOf(target).startsWith(`${STORE}/`))
					found.push(...queriesOf(target, met));
		});
		return found;
	};
	const wayTo = (fn) => {
		const steps = [];
		for (let at = fn; at && steps.length < 20;) {
			const from = inside.get(at) ?? at;
			steps.push(`${placeOf(from.call)} (${fileOf(from.call)}:${lineOf(from.call)})`);
			at = from.from;
		}
		return steps.reverse();
	};
	const found = new Map();
	for (const fn of inside.keys())
		each(fn.body, (call) => {
			if (!ts.isCallExpression(call) || fileOf(call).startsWith(`${STORE}/`)) return;
			for (const target of targets.get(call)) {
				if (ts.isParameter(target) || !fileOf(target).startsWith(`${STORE}/`)) continue;
				for (const { kind, at } of queriesOf(target)) {
					const [store, by] = [placeOf(target), placeOf(call)];
					const key = `${kind} ${store} ${by}`;
					if (!found.has(key))
						found.set(key, {
							kind,
							store,
							by,
							at: `${fileOf(call)}:${lineOf(call)}`,
							query: at,
							way: wayTo(fn),
						});
				}
			}
		});

	// Each function that asks with the step's session, itself or through what it calls, with the query it reaches first.
	const joins = new Map();
	const upwards = [...carried].map((call) => [call, placeOf(call)]);
	for (const [call, query] of upwards)
		for (let up = call.parent; up; up = up.parent) {
			if (!isFunction(up) || joins.has(up)) continue;
			joins.set(up, query);
			for (const caller of callers.get(up) ?? []) upwards.push([caller, query]);
		}
	/** The queries on the step's session that a part of a `Promise.all` leads to. */
	const asked = (part) => {
		const queries = new Set();
		each(part, (node) => {
			if (!ts.isCallExpression(node)) return;
			if (carried.has(node)) queries.add(placeOf(node));
			for (const fn of [...targets.get(node), ...node.arguments.flatMap(handedIn)])
				if (joins.has(fn)) queries.add(joins.get(fn));
		});
		return [...queries];
	};
	for (const fn of inside.keys())
		each(fn.body, (node) => {
			if (!ts.isCallExpression(node) || !/^Promise\.(all|allSettled)$/.test(node.expression.getText())) return;
			let [parts] = node.arguments;
			if (ts.isIdentifier(parts)) parts = symbolAt(parts)?.declarations?.[0]?.initializer ?? parts;
			const rows = ts.isArrayLiteralExpression(parts) ? [...parts.elements] : [parts];
			const joining = rows.map((part) => [part, asked(part)]).filter(([, queries]) => queries.length);
			// A list is asked for each of its rows; a part named by itself is asked once.
			const many = joining.some(([part]) => part === parts || ts.isSpreadElement(part));
			if (joining.length < 2 && !many) return;
			const by = placeOf(node);
			const store = [...new Set(joining.flatMap(([, queries]) => queries))].join(' and ');
			found.set(`together ${by}`, {
				kind: 'together',
				store,
				by,
				at: `${fileOf(node)}:${lineOf(node)}`,
				way: wayTo(fn),
			});
		});
	return [...found.values()].sort((a, b) =>
		`${a.store} ${a.by} ${a.kind}` < `${b.store} ${b.by} ${b.kind}` ? -1 : 1,
	);
}

/** What the list doesn't hold, and what of the list nothing matches any more. */
export function compare(places, { everywhere = [], places: named = [], together = [] }) {
	const used = new Set();
	const listed = ({ kind, store, by }) => {
		if (kind === 'together') {
			used.add(`together|${by}`);
			return together.some((entry) => entry.in.includes(by));
		}
		const reasons = [
			...everywhere.filter((entry) => entry.store.includes(store)).map((entry) => `${entry.reason}|${store}`),
			...named
				.filter((entry) => entry.store === store && entry.in.includes(by))
				.map((entry) => `${entry.reason}|${store}|${by}`),
		];
		for (const reason of reasons) used.add(reason);
		return reasons.length > 0;
	};
	const refused = places.filter((place) => !listed(place));
	const stale = [
		...everywhere.flatMap(({ store, reason }) =>
			store.filter((name) => !used.has(`${reason}|${name}`)).map((name) => name),
		),
		...named.flatMap(({ store, reason, in: places_ }) =>
			places_.filter((by) => !used.has(`${reason}|${store}|${by}`)).map((by) => `${store} in ${by}`),
		),
		...together.flatMap((entry) => entry.in.filter((by) => !used.has(`together|${by}`))),
	];
	const unexplained = [...everywhere, ...named, ...together].filter(({ reason }) => !reason || reason.length < 30);
	return { refused, stale, unexplained };
}

const SAYS = {
	reads: (place) => `${place.by} reads ${place.store} outside the step it runs in.`,
	writes: (place) =>
		`${place.by} saves with ${place.store} outside the step it runs in: it stays when the step is undone, and is saved again when the step runs again.`,
	together: (place) =>
		`${place.by} asks for ${place.store} side by side in a step, whose session takes one at a time.`,
};

/** The words for a finding. */
export const line = (place) =>
	[
		`${place.at}  ${SAYS[place.kind](place)}`,
		...(place.query ? [`    the query: ${place.query}`] : []),
		`    the way:   ${place.way.join(' > ')}`,
	].join('\n');

export function main(argv = process.argv.slice(2), root = ROOT, say = console.log) {
	const places = placesOutside(root);
	if (argv.includes('--all')) {
		say(JSON.stringify(places, null, '\t'));
		return 0;
	}
	const { refused, stale, unexplained } = compare(places, JSON.parse(readFileSync(join(root, LIST), 'utf8')));
	for (const place of refused) say(line(place));
	if (refused.length)
		say(
			[
				'',
				`${refused.length} new. Outside its step another person's save at the same moment is not seen, nor what the step itself has just saved.`,
				'Put the step on the query: `.session(sessionFrom(context) ?? null)` on a read, `{ session: sessionFrom(context) }` on a',
				'write, and await the reads of a step one after the other (`readEach` for a list). Where nothing can be lost, name the',
				`place in ${LIST} and say why in plain words.`,
			].join('\n'),
		);
	for (const name of stale) say(`${LIST}: ${name} is not found any more. Take it off the list.`);
	for (const entry of unexplained) say(`${LIST}: say why for ${[entry.store ?? entry.in].flat().join(', ')}.`);
	const wrong = refused.length + stale.length + unexplained.length;
	if (!wrong)
		say(
			`Steps read inside: ${places.length} places read or save outside a step, or side by side in one, each with its reason.`,
		);
	return wrong ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main();
