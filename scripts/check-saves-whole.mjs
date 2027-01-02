#!/usr/bin/env node
/**
 * An operation is saved whole or not at all.
 *
 * What one press, one job's turn or one request saves in several places (two records, a record and its line in the edit
 * log, a value and its copy) belongs in one step, `withTransaction`. Outside a step a server that stops between two saves
 * leaves the first without the second, for good.
 *
 * This check reads the API, the core and the store, and works out for every function how many saves one way through it
 * makes: a step counts as one save however much is saved in it, and so does one query of the store outside a step. It
 * follows the calls through services, the core's ports and the functions handed on. Of an `if` and its `else` the longer
 * one counts, and what stands after a `return` doesn't. Two kinds are found, each where the two saves meet:
 *
 *   several   two saves or more on one way through a function that can run outside a step
 *   each      one save, made again for each row of a list, outside a step; named where the list is gone through
 *
 * What to do about a finding: one step round all of it (`TransactionManagerPort.withTransaction`, or `SettingsLog.step`
 * for a setting and its line), with the step handed on to every store method. A mail, a payment or a file can't be in a
 * step: it is a queued job written in the step, or it is claimed first and carries a key.
 *
 * Rows written in a step and handed over after it are no second save, where the code shows that they are the very rows the
 * step kept (`kept-rows.mjs`). A function that only hands on what it is given counts where it is given anything else.
 *
 * A place that is right as it is stands in `scripts/saves-not-whole.json` with its reason. The places older than this check
 * stand there under `toDo`, by the part of the code whose work they are, each with how often it saves: that list only gets
 * shorter. A new place is refused, and so is an older one that saves more often than it did. An entry that nothing matches
 * any more fails too.
 *
 *   pnpm check:saves-whole                     exits 1 on a finding the list doesn't hold (in `pnpm lint`)
 *   node scripts/check-saves-whole.mjs --tidy  takes what was repaired off `toDo`; it never adds to it
 *   node scripts/check-saves-whole.mjs --all   every place found, listed or not, as JSON
 *
 * It reads the code only. A function kept in a field of an object that is handed on is read as one that runs by itself.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { CONSOLE, each, isFunction, placeOf, readCode, ROOT, SHOP, ts } from './code-calls.mjs';
import { keptRows, SEND } from './kept-rows.mjs';

export const LIST = 'scripts/saves-not-whole.json';
export const CONSOLE_LIST = 'scripts/console-saves-not-whole.json';
/** What is read, each with the list of its places, how its findings are headed and what puts them in one step. */
const CODES = [
	{
		code: SHOP,
		list: LIST,
		head: 'Saves whole',
		step: 'Put one step round them (`withTransaction`, or `SettingsLog.step` for a setting and its line in the edit log) and hand\nit on to the store.',
	},
	{
		code: CONSOLE,
		list: CONSOLE_LIST,
		head: 'Saves whole in the Release Console',
		step: 'Put one step round them (`ConsoleStore.step`), with the line in the audit log in it.',
	},
];

/** Array methods that run the function they are given once for each row. */
const FOR_EACH_ROW = new Set('map flatMap forEach filter some every find findIndex reduce sort from'.split(' '));
/** Those of them that run it for every row, each once, with the row first. */
const EVERY_ROW = new Set(['map', 'flatMap', 'forEach']);
/** What takes a function to run it later, by itself: an event, a timer. */
const LATER = new Set('on once addListener addEventListener setTimeout setInterval setImmediate nextTick'.split(' '));
/** `if (context)`: with a step handed in, everything is in that step. */
const HAS_STEP = /^(context|ctx|session|transaction)(\?\.session)?$/;
/** `this.transactions ? … : …`: the app always wires it, only a service made by hand in a test has none. */
const HAS_STEPS = /^(this\.)?transactions$/;

const sideOf = (condition, words) => {
	const text = condition.getText();
	if (words.test(text)) return 'yes';
	return text.startsWith('!') && words.test(text.slice(1)) ? 'no' : null;
};
/** The side of a condition on which a step was handed in: all of it is in that step. */
const stepSide = (condition) => sideOf(condition, HAS_STEP);
/** The side of a condition that never saves outside a step: a step was handed in, or no steps are wired at all. */
const leftOut = (condition) => stepSide(condition) ?? { yes: 'no', no: 'yes' }[sideOf(condition, HAS_STEPS)] ?? null;

const NONE = [];
/** The longer of two ways; a way that isn't there is null. */
const longer = (a, b) => (!a ? b : !b || weigh(a) >= weigh(b) ? a : b);
const weigh = (saves) => saves.reduce((sum, save) => sum + (save.many ? 2 : 1), 0);
const then = (a, b) => (a && b ? [...a, ...b] : null);

/**
 * How every operation of the code saves. `places`: where one way through a function saves twice or more outside a step.
 * What the functions of `byItself` save stands for itself (a counter, a lease, a list made at its first reading) and
 * counts for nobody who calls them; `used` are those of them that save at all. `once` and `inStep` count the operations
 * (a route, a job, a command) that save one record, and that save everything in one step.
 */
export function readSaves(root = ROOT, byItself = [], which = SHOP) {
	const code = readCode(root, which);
	const { checker, ours, fileOf, lineOf, calls, targets, callers, handedIn, queryOf, isStep } = code;
	const { ofHandOver, ofRows, together: answerOf } = keptRows(code, (condition) => sideOf(condition, HAS_STEPS));
	const at = (node) => `${fileOf(node)}:${lineOf(node)}`;
	const nameOf = (call) =>
		ts.isPropertyAccessExpression(call.expression) ? call.expression.name.text : call.expression.getText();

	/** Everything a function calls itself, the functions written inside it left out. */
	const ownCalls = new Map();
	const callsIn = (fn) => {
		if (!ownCalls.has(fn)) {
			const found = [];
			const walk = (node) => {
				if (isFunction(node)) return;
				if (ts.isCallExpression(node)) found.push(node);
				ts.forEachChild(node, walk);
			};
			ts.forEachChild(fn.body, walk);
			if (ts.isCallExpression(fn.body)) found.push(fn.body);
			ownCalls.set(fn, [...new Set(found)]);
		}
		return ownCalls.get(fn);
	};
	/** What a call hands on: functions written here, and the caller's own parameters. */
	const given = (call) => call.arguments.flatMap((argument) => handedIn(argument));

	const alone = new Set(byItself);
	const used = new Set();
	const standsAlone = (fn) => !ts.isParameter(fn) && alone.has(placeOf(fn));

	// Which functions save anything at all, in a step or out of it; a parameter does when one of its callers hands in
	// such a function. Worked out from the queries upwards.
	const saves = new Set();
	const rising = [];
	const rise = (node) => {
		if (node && !saves.has(node)) {
			saves.add(node);
			rising.push(node);
		}
	};
	const holding = new Map();
	for (const call of calls) {
		let up = call.parent;
		while (up && !isFunction(up)) up = up.parent;
		holding.set(call, up);
		if (queryOf(call) === 'writes') rise(up);
	}
	const handers = new Map();
	for (const call of calls) for (const fn of given(call)) handers.set(fn, [...(handers.get(fn) ?? []), call]);
	while (rising.length) {
		const fn = rising.shift();
		if (standsAlone(fn)) {
			used.add(placeOf(fn));
			continue;
		}
		for (const call of callers.get(fn) ?? []) rise(holding.get(call));
		for (const call of handers.get(fn) ?? []) {
			const known = targets.get(call);
			// Run by something that isn't written here (a list, a step): it runs where it is handed on.
			if (!known.length) rise(holding.get(call));
			for (const target of known) {
				if (ts.isParameter(target)) continue;
				call.arguments.forEach((argument, index) => {
					if (handedIn(argument).includes(fn)) rise(target.parameters[index]);
				});
			}
		}
	}

	/** One save a call makes, as its caller sees it; `below`, when the rows it is made for are gone through further down. */
	const oneSave = (call, what, many = false, below = false, rows = null) => [{ call, what, many, below, rows }];
	const labelOf = (target) => (ts.isParameter(target) ? `${target.name.getText()}()` : placeOf(target));

	const known = new Map();
	const NOWHERE = { back: NONE, longest: NONE };
	/**
	 * The longest way through a function, as the calls on it that save outside a step: `back` of those that come back to
	 * who called it, `longest` of all, the refusals too. What a refusal saves (its own line, a counted try) is the last
	 * thing of the operation, so it isn't added to what the caller would do next.
	 */
	function ways(fn) {
		if (known.has(fn)) return known.get(fn);
		known.set(fn, NOWHERE);
		let found = NOWHERE;
		if (saves.has(fn) || callsIn(fn).some((call) => given(call).some((one) => saves.has(one)))) {
			const { go, end, out } = ts.isBlock(fn.body) ? through(fn.body) : goesOn(ofExpression(fn.body));
			const back = longer(go, end);
			found = { back: back ?? NONE, longest: longer(back, out) ?? NONE };
		}
		known.set(fn, found);
		return found;
	}
	const wayThrough = (fn) => ways(fn).back;

	/** Which of a function's parameters is handed something that saves by this call. */
	const handedTo = (target, call, does) =>
		new Map(target.parameters.map((parameter, index) => [parameter, handedIn(call.arguments[index]).some(does)]));

	/**
	 * What a function hands over of what it is given itself, when it saves nothing else, however it is gone through: the
	 * parameters its rows come in by. Null for any other function.
	 */
	const relays = new Map();
	function handedOnBy(fn) {
		if (placeOf(fn) === SEND) return [{ parameter: fn.parameters[0], path: [] }];
		if (!relays.has(fn)) {
			// Nothing is known of one that calls itself.
			relays.set(fn, null);
			const all = callsIn(fn).flatMap((call) => ofCall(call));
			if (all.every(({ rows }) => rows?.parameter.parent === fn))
				relays.set(
					fn,
					all.map(({ rows }) => rows),
				);
		}
		return relays.get(fn);
	}
	/** Whether everybody who calls a function hands it kept rows, or hands on what they are handed themselves. */
	const asked = new Set();
	function alwaysKept(fn, rows) {
		if (rows.parameter.parent !== fn || asked.has(fn) || handers.has(fn) || !callers.has(fn)) return false;
		asked.add(fn);
		const kept = callers.get(fn).every((call) => isKept(call, ofHandOver(call, rows)));
		asked.delete(fn);
		return kept;
	}
	const isKept = (call, rows) => rows === true || (rows !== false && alwaysKept(holding.get(call), rows));
	/**
	 * The rows a call hands over: `true`, they were kept in their step; the parameter they come in by, where not everybody
	 * hands in such rows; `false`, anything else, a save.
	 */
	function handsOver(call, target) {
		const rows = handedOnBy(target);
		const over = Boolean(rows) && answerOf(rows.map((one) => ofHandOver(call, one)));
		return isKept(call, over) || over;
	}
	/** The same of a list gone through, whose function hands over each of its rows. */
	function handsOverEach(call, handed) {
		const row = handed.length === 1 && EVERY_ROW.has(nameOf(call)) && handed[0].parameters?.[0];
		const own = Boolean(row) && handedOnBy(handed[0]);
		if (!own || !own.every(({ parameter, path }) => parameter === row && !path.length)) return false;
		const over = ofRows(call.expression.expression);
		return isKept(call, over) || over;
	}

	/** What one call saves outside a step: nothing, or once (`many`: once for each row). */
	function ofCall(call) {
		const first = [call.expression, ...call.arguments].flatMap((part) => ofExpression(part));
		const handed = given(call).filter((fn) => saves.has(fn));
		if (isStep(call)) return handed.length ? [...first, ...oneSave(call, 'a step')] : first;
		if (queryOf(call) === 'writes') return [...first, ...oneSave(call, `${placeOf(call)} (its query)`)];
		const found = targets.get(call);
		if (!found.length) {
			const name = nameOf(call);
			if (LATER.has(name)) return first;
			const rows = handed.map((fn) => (ts.isParameter(fn) ? oneSave(call, labelOf(fn)) : wayThrough(fn)));
			const way = rows.find((saved) => saved.length);
			if (!way) return first;
			const here = FOR_EACH_ROW.has(name);
			const over = handsOverEach(call, handed);
			if (over === true) return first;
			return [...first, ...oneSave(call, way[0].what, here || way[0].many, !here, over || null)];
		}
		for (const target of found) {
			if (ts.isParameter(target)) {
				if (saves.has(target)) return [...first, ...oneSave(call, labelOf(target))];
				continue;
			}
			if (standsAlone(target)) continue;
			const own = handedTo(target, call, (fn) => saves.has(fn));
			const way = wayThrough(target).filter((save) => reallySaves(save.call, own));
			const over = way.length > 0 && handsOver(call, target);
			if (way.length && over !== true)
				return [
					...first,
					// The rows of what this call hands on are its own; those of a function it only calls are named there.
					...oneSave(
						call,
						labelOf(target),
						way.some(({ many }) => many) && way.length === 1,
						!handed.length,
						over || null,
					),
				];
		}
		return first;
	}

	/**
	 * Whether a call saves, `handed` saying it for the parameters of the function it stands in: a helper that runs what it
	 * is given saves for the callers whose function saves, and not for the others.
	 */
	function reallySaves(call, handed, met = new Set()) {
		const does = (fn) => (ts.isParameter(fn) ? (handed.get(fn) ?? saves.has(fn)) : saves.has(fn));
		if (queryOf(call) === 'writes') return true;
		const found = targets.get(call);
		if (!found.length) return given(call).some(does);
		return found.some((target) => {
			if (ts.isParameter(target)) return does(target);
			if (met.has(target) || standsAlone(target)) return false;
			const own = handedTo(target, call, does);
			return wayThrough(target).some((save) => reallySaves(save.call, own, new Set([...met, target])));
		});
	}

	/** The store's own methods a call's saves end in: which records they are. */
	function recordsOf(call, met = new Set()) {
		if (queryOf(call) === 'writes') return [placeOf(call)];
		if (met.has(call)) return NONE;
		met.add(call);
		const fns = [...given(call), ...targets.get(call)].filter(
			(fn) => !ts.isParameter(fn) && saves.has(fn) && !standsAlone(fn),
		);
		const inner = fns.flatMap((fn) => (isStep(call) ? callsIn(fn) : wayThrough(fn).map((save) => save.call)));
		return [...new Set(inner.flatMap((one) => recordsOf(one, met)))];
	}

	/** The saves of an expression, in the order it is worked out. */
	function ofExpression(node) {
		if (!node || isFunction(node) || ts.isTypeNode(node)) return NONE;
		if (ts.isCallExpression(node)) return ofCall(node);
		if (ts.isConditionalExpression(node))
			return [
				...ofExpression(node.condition),
				...chosen(node.condition, node.whenTrue, node.whenFalse, ofExpression),
			];
		const found = [];
		ts.forEachChild(node, (child) => void found.push(...ofExpression(child)));
		return found;
	}

	/** Of the two sides of a condition the longer one; where a step is handed in, the side without it. */
	function chosen(condition, yes, no, of) {
		const side = leftOut(condition);
		if (side) return of(side === 'yes' ? no : yes);
		return longer(of(yes), of(no));
	}

	const goesOn = (saved) => ({ go: saved, end: null, out: null });
	const again = (saved) => saved && saved.map((save) => ({ ...save, many: true, below: false }));

	/**
	 * The longest way through a statement that goes on after it (`go`), the longest that ends the function in it (`end`),
	 * and the longest that refuses there (`out`).
	 */
	function through(node) {
		if (!node) return goesOn(NONE);
		if (ts.isBlock(node) || ts.isCaseOrDefaultClause(node)) {
			let way = goesOn(node.expression ? ofExpression(node.expression) : NONE);
			for (const statement of node.statements) {
				if (!way.go) break;
				const next = through(statement);
				way = {
					go: then(way.go, next.go),
					end: longer(way.end, then(way.go, next.end)),
					out: longer(way.out, then(way.go, next.out)),
				};
			}
			return way;
		}
		if (ts.isReturnStatement(node)) return { go: null, end: ofExpression(node.expression), out: null };
		if (ts.isThrowStatement(node)) return { go: null, end: null, out: ofExpression(node.expression) };
		if (ts.isIfStatement(node)) {
			const asked = ofExpression(node.expression);
			const [yes, no] = [through(node.thenStatement), through(node.elseStatement)];
			// With a step handed in everything is in that step: only the other side can be outside.
			const side = leftOut(node.expression);
			const sides = side ? [side === 'yes' ? no : yes] : [yes, no];
			return {
				go: then(asked, sides.map(({ go }) => go).reduce(longer, null)),
				end: then(asked, sides.map(({ end }) => end).reduce(longer, null)),
				out: then(asked, sides.map(({ out }) => out).reduce(longer, null)),
			};
		}
		if (ts.isIterationStatement(node, false)) {
			const head = [node.initializer, node.expression, node.condition].flatMap((part) => ofExpression(part));
			const body = through(node.statement);
			// A turn that goes on comes again; one that always ends the function doesn't.
			const turns = again(body.go) ?? NONE;
			const last = (way) => way && [...head, ...turns, ...way];
			return { go: last(NONE), end: last(body.end), out: last(body.out) };
		}
		if (ts.isSwitchStatement(node)) {
			const asked = ofExpression(node.expression);
			const sides = node.caseBlock.clauses.map(through);
			return {
				go: then(asked, sides.map(({ go }) => go).reduce(longer, NONE)),
				end: then(asked, sides.map(({ end }) => end).reduce(longer, null)),
				out: then(asked, sides.map(({ out }) => out).reduce(longer, null)),
			};
		}
		if (ts.isTryStatement(node)) {
			const tried = through(node.tryBlock);
			// The save that failed is the last one tried: it isn't there. What the block refuses itself is caught as well.
			const failed = longer((longer(tried.go, tried.end) ?? NONE).slice(0, -1), tried.out);
			const caught = node.catchClause ? through(node.catchClause.block) : { go: null, end: null, out: NONE };
			const last = through(node.finallyBlock);
			const go = longer(tried.go, then(failed, caught.go));
			const end = longer(tried.end, then(failed, caught.end));
			const out = then(failed, caught.out);
			return {
				go: then(go, last.go),
				end: longer(then(end, last.go), then(go, last.end)),
				out: longer(then(out, last.go), then(go, last.out)),
			};
		}
		if (ts.isLabeledStatement(node)) return through(node.statement);
		return goesOn(ofExpression(node));
	}

	// What can run outside a step, breadth first from what nobody here calls: a route, a job, a command, a release step.
	const outside = new Map();
	const waiting = [];
	/** Whether a function is always given a step: a parameter of the step's own type that can't be left out. */
	const givenStep = (fn) =>
		fn.parameters.some((parameter) => checker.getTypeAtLocation(parameter).symbol?.name === 'TransactionContext');
	const enter = (fn, from) => {
		if (outside.has(fn) || givenStep(fn)) return;
		outside.set(fn, from);
		waiting.push(fn);
	};
	const functions = [];
	for (const file of ours) each(file, (node) => void (isFunction(node) && functions.push(node)));
	const handedOn = new Set(calls.flatMap((call) => given(call)));
	const isRoute = (fn) => ts.canHaveDecorators(fn) && Boolean(ts.getDecorators(fn)?.length);
	const start = (fn) => !callers.has(fn) && !handedOn.has(fn);
	for (const fn of functions) if (start(fn) || isRoute(fn)) enter(fn, null);
	const enterCall = (call, from) => {
		const step = { call, from };
		if (isStep(call) || neverOutside(call)) return;
		const found = targets.get(call);
		for (const target of found) if (!ts.isParameter(target)) enter(target, step);
		call.arguments.forEach((argument, index) => {
			for (const fn of handedIn(argument)) {
				if (ts.isParameter(fn)) continue;
				if (!found.length || found.some((target) => runsOutside(target, index))) enter(fn, step);
			}
		});
	};
	/** Whether a function runs what it is handed as this argument outside a step, itself or by handing it on. */
	const asking = new Set();
	const runsOutside = (target, index) => {
		if (ts.isParameter(target)) return true;
		const parameter = target.parameters[index];
		if (!parameter || asking.has(parameter)) return false;
		asking.add(parameter);
		let runs = false;
		each(target.body, (node) => {
			if (runs || !ts.isCallExpression(node) || neverOutside(node)) return;
			if (targets.get(node).includes(parameter)) runs = !inStep(node, target);
			node.arguments.forEach((argument, position) => {
				if (runs || !handedIn(argument).includes(parameter) || isStep(node) || inStep(node, target)) return;
				const found = targets.get(node);
				runs = !found.length || found.some((one) => runsOutside(one, position));
			});
		});
		asking.delete(parameter);
		return runs;
	};
	/**
	 * Whether a place never runs outside a step: under `if (context)`, after `if (!context) return`, or where no steps are
	 * wired.
	 */
	const neverOutside = (node) => {
		for (let up = node; up.parent && !isFunction(up); up = up.parent) {
			const over = up.parent;
			if (ts.isIfStatement(over) && up !== over.expression) {
				const side = leftOut(over.expression);
				if (side && up === (side === 'yes' ? over.thenStatement : over.elseStatement)) return true;
			}
			if (ts.isConditionalExpression(over) && up !== over.condition) {
				const side = leftOut(over.condition);
				if (side && up === (side === 'yes' ? over.whenTrue : over.whenFalse)) return true;
			}
			if (ts.isBlock(over))
				for (const before of over.statements) {
					if (before === up) break;
					if (ts.isIfStatement(before) && stepSide(before.expression) === 'no' && !through(before).go)
						return true;
				}
		}
		return false;
	};
	/** Whether a place stands in a function that `within` hands to a step. */
	const inStep = (node, within) => {
		for (let up = node.parent; up && up !== within; up = up.parent)
			if (isFunction(up) && (handers.get(up) ?? []).some((call) => isStep(call))) return true;
		return false;
	};
	for (const file of ours)
		each(file, (node) => {
			if (ts.isCallExpression(node) && !holding.get(node)) enterCall(node, null);
		});
	while (waiting.length) {
		const fn = waiting.shift();
		for (const call of callsIn(fn)) enterCall(call, fn);
	}

	const wayTo = (fn) => {
		const steps = [];
		for (let on = fn; on && steps.length < 20;) {
			const from = outside.get(on);
			steps.push(`${placeOf(on)} (${at(on)})`);
			on = from?.from;
		}
		return steps.reverse();
	};
	const places = new Map();
	for (const fn of outside.keys()) {
		if (!saves.has(fn)) continue;
		const way = ways(fn).longest;
		const kind = way.length > 1 ? 'several' : way[0]?.many && !way[0].below ? 'each' : null;
		// A function written inside another is part of it: its saves count where it runs, and are named there.
		if (!kind) continue;
		const by = placeOf(fn);
		const place = {
			kind,
			by,
			at: at(fn),
			saves: way.map(({ call, what, many }) => ({
				what,
				at: at(call),
				...(many ? { many } : {}),
				records: recordsOf(call),
			})),
			way: wayTo(fn),
		};
		const before = places.get(`${kind} ${by}`);
		if (!before || before.saves.length < place.saves.length) places.set(`${kind} ${by}`, place);
	}

	/** Whether the one save of a call is a step, here or further down. */
	const inOneStep = (call, met = new Set()) => {
		if (isStep(call)) return true;
		if (met.has(call)) return false;
		met.add(call);
		const fns = [...targets.get(call), ...given(call)].filter((fn) => !ts.isParameter(fn));
		return fns.some((fn) => wayThrough(fn).some((save) => inOneStep(save.call, met)));
	};
	const single = [...outside.keys()].filter((fn) => start(fn) || isRoute(fn)).map((fn) => ways(fn).longest);
	const [together, once] = [true, false].map(
		(step) => single.filter((way) => way.length === 1 && !way[0].many && inOneStep(way[0].call) === step).length,
	);
	return {
		places: [...places.values()].sort((a, b) => (`${a.by} ${a.kind}` < `${b.by} ${b.kind}` ? -1 : 1)),
		used,
		once,
		inStep: together,
	};
}

/** The older places still to be repaired, each as `kind name` with how often it saves. */
const olderPlaces = (toDo) =>
	new Map(
		Object.values(toDo).flatMap(({ several = {}, each: rows = [] }) => [
			...Object.entries(several).map(([by, saves]) => [`several ${by}`, saves]),
			...rows.map((by) => [`each ${by}`, 1]),
		]),
	);

/** What the list doesn't hold, what saves more often than the list says, and what of the list nothing matches any more. */
export function compare(places, { byItself = [], several = [], each: rows = [], toDo = {} }, used = new Set()) {
	const listed = [
		...several.flatMap((entry) => entry.in.map((by) => `several ${by}`)),
		...rows.flatMap((entry) => entry.in.map((by) => `each ${by}`)),
	];
	const older = olderPlaces(toDo);
	const nameOf = ({ kind, by }) => `${kind} ${by}`;
	const found = new Set(places.map(nameOf));
	return {
		refused: places.filter((place) => !listed.includes(nameOf(place)) && !older.has(nameOf(place))),
		grown: places.filter((place) => place.saves.length > (older.get(nameOf(place)) ?? Infinity)),
		stale: [
			...[...listed, ...older.keys()].filter((name) => !found.has(name)),
			...byItself.flatMap((entry) => entry.in).filter((name) => !used.has(name)),
		],
		unexplained: [...byItself, ...several, ...rows].filter(({ reason }) => !reason || reason.length < 30),
		older: older.size,
	};
}

/** `toDo` without what was repaired, a place that saves less often now with its new number. It never gets longer. */
export function tidied(places, toDo = {}) {
	const now = new Map(places.map(({ kind, by, saves }) => [`${kind} ${by}`, saves.length]));
	return Object.fromEntries(
		Object.entries(toDo)
			.map(([part, { several = {}, each: rows = [] }]) => [
				part,
				{
					several: Object.fromEntries(
						Object.entries(several)
							.filter(([by]) => now.has(`several ${by}`))
							.map(([by, saves]) => [by, Math.min(saves, now.get(`several ${by}`))]),
					),
					each: rows.filter((by) => now.has(`each ${by}`)),
				},
			])
			.filter(([, { several, each: rows }]) => Object.keys(several).length || rows.length),
	);
}

/** The words for a finding. */
export const line = (place) =>
	[
		place.kind === 'several'
			? `${place.at}  ${place.by} saves ${place.saves.length} times, each by itself:`
			: `${place.at}  ${place.by} saves once for each row, each by itself:`,
		...place.saves.map(({ what, at, many }) => `    ${at}  ${what}${many ? ', for each row' : ''}`),
		`    the way: ${place.way.join(' > ')}`,
	].join('\n');

const listAt = (root, file) => JSON.parse(readFileSync(join(root, file), 'utf8'));
/** The saves that stand for themselves, by name. */
const aloneIn = ({ byItself = [] }) => byItself.flatMap((entry) => entry.in);

/** One code read and held against its list; true when something of it is wrong. */
function checked({ code, list: file, head, step }, argv, root, say) {
	const list = listAt(root, file);
	const { places, used, once, inStep } = readSaves(root, aloneIn(list), code);
	if (argv.includes('--tidy')) {
		const toDo = tidied(places, list.toDo);
		writeFileSync(join(root, file), `${JSON.stringify({ ...list, toDo }, null, '\t')}\n`);
		say(
			`${file}: ${olderPlaces(list.toDo ?? {}).size - olderPlaces(toDo).size} repaired places taken off \`toDo\`.`,
		);
		return false;
	}
	const { refused, grown, stale, unexplained, older } = compare(places, list, used);
	for (const place of [...refused, ...grown]) say(line(place));
	if (grown.length)
		say(`\n${grown.length} older saved less often than now: what was added belongs in one step with the rest.`);
	if (refused.length)
		say(
			[
				'',
				`${refused.length} new. A server that stops between two of these saves leaves the first without the second.`,
				`${step} What another system does is a queued job written in the step,`,
				`or is claimed first and carries a key. Where a stop loses nothing, name the place in ${file} and say why in plain words.`,
			].join('\n'),
		);
	for (const name of stale)
		say(`${file}: ${name} is not found any more. Take it off the list (\`--tidy\` does it for \`toDo\`).`);
	for (const entry of unexplained) say(`${file}: say why for ${entry.in.join(', ')}.`);
	const wrong = refused.length + grown.length + stale.length + unexplained.length;
	if (!wrong)
		say(
			`${head}: ${once} operations save one record, ${inStep} everything in one step; ${places.length - older} functions save in more than one, each with its reason, and ${older} older ones are still to be repaired.`,
		);
	return wrong > 0;
}

export function main(argv = process.argv.slice(2), root = ROOT, say = console.log) {
	const here = CODES.filter(({ code }) => code.folders.some((folder) => existsSync(join(root, folder))));
	if (argv.includes('--all')) {
		say(
			JSON.stringify(
				here.flatMap(({ code, list }) => readSaves(root, aloneIn(listAt(root, list)), code).places),
				null,
				'\t',
			),
		);
		return 0;
	}
	return here.map((one) => checked(one, argv, root, say)).some(Boolean) ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main();
