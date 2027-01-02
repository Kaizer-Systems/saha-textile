/**
 * Work written down in a step and handed over after it (the transactional outbox), for `check-saves-whole.mjs`.
 *
 * What another system does after a save, a job for the image worker say, can't be in the save's step. So a row that asks for
 * it is written in the step (`WaitingMessages.keep`) and handed over once the step is done (`WaitingMessages.send`); what a
 * stop leaves in between, a timed round hands over. That makes the hand-over no second save, but only where the code itself
 * shows all three:
 *
 *   1. a list of rows is written in a step, every one of them, with that step's own context;
 *   2. the step gives back that very list, itself or through the functions between;
 *   3. the hand-over is given it by its name, itself or through the functions between.
 *
 * Whatever can't be followed from end to end counts as a save, as it always did: a row made after the step, one never kept or
 * kept without the step's context, one handed over before the step, a loop over other rows, a list somebody may add to, and a
 * save written inside the call of the hand-over (`follows?.send(await save())` saves nothing when there is no `follows`).
 * One row kept by itself isn't followed either: such a place says its reason in `saves-not-whole.json`.
 */
import { each, isFunction, placeOf, ts } from './code-calls.mjs';

/** Writes a row down in the step it is given. */
export const KEEP = 'WaitingMessages.keep';
/** Hands a row over, after the step. */
export const SEND = 'WaitingMessages.send';

/** What a step hands the function it runs: its own context. */
const STEP = { step: true };
/** An argument that was left out. */
const LEFT_OUT = {};
/** Methods of a list that leave it as it is, and hand a function each row. */
const READING = new Set('map forEach flatMap some every'.split(' '));
/** Deeper than anybody writes: an object in an object in an object. */
const DEEPEST = 6;
const { SyntaxKind } = ts;

/** What stands in brackets, is awaited or only typed otherwise. */
const wraps = (node) =>
	ts.isParenthesizedExpression(node) ||
	ts.isAwaitExpression(node) ||
	ts.isAsExpression(node) ||
	ts.isSatisfiesExpression(node) ||
	ts.isNonNullExpression(node);
const bare = (node) => {
	let value = node;
	while (wraps(value)) value = value.expression;
	return value;
};
/** `rows`, `done.rows`: a name alone, in which nothing runs. */
const isName = (node) => ts.isIdentifier(node) || (ts.isPropertyAccessExpression(node) && isName(node.expression));
const isJoined = (node) =>
	ts.isBinaryExpression(node) &&
	[SyntaxKind.QuestionQuestionToken, SyntaxKind.BarBarToken, SyntaxKind.AmpersandAmpersandToken].includes(
		node.operatorToken.kind,
	);
const isAssignment = (node) =>
	ts.isBinaryExpression(node) &&
	node.operatorToken.kind >= SyntaxKind.FirstAssignment &&
	node.operatorToken.kind <= SyntaxKind.LastAssignment;
/** `rows.length = 0`, `delete rows[0]`, `rows.length--`. */
const isWritten = (node) =>
	isAssignment(node.parent) ||
	ts.isDeleteExpression(node.parent) ||
	ts.isPostfixUnaryExpression(node.parent) ||
	(ts.isPrefixUnaryExpression(node.parent) && node.parent.operator !== SyntaxKind.ExclamationToken);

/**
 * One answer for several parts. An answer is `true` (every row in it was kept in its step, or there is none), `false` (not
 * known to be), or the caller's own parameter it hangs on (`{ parameter, path }`).
 */
const together = (answers) => {
	if (!answers.length || answers.includes(false)) return false;
	const [first, ...others] = answers.filter((answer) => answer !== true);
	if (!first) return true;
	const same = (one) => one.parameter === first.parameter && one.path.join('.') === first.path.join('.');
	return others.every(same) ? first : false;
};

/**
 * `code` is what `readCode` answers; `wired` says which side of a condition the app takes when it only asks whether steps are
 * wired (`this.transactions ? … : …`).
 */
export function keptRows({ checker, symbolAt, targets, handedIn }, wired) {
	const isStep = (call) =>
		ts.isPropertyAccessExpression(call.expression) && call.expression.name.text === 'withTransaction';
	const valueOf = (name) =>
		ts.isShorthandPropertyAssignment(name.parent)
			? checker.getShorthandAssignmentValueSymbol(name.parent)
			: symbolAt(name);
	/** What a parameter was handed, in the function being read or in one round it. */
	const handed = (parameter, frame) => {
		for (let on = frame; on; on = on.outer) if (on.values.has(parameter)) return on.values.get(parameter);
		return null;
	};
	const frameOf = (fn, values, outer) => ({
		values: new Map(fn.parameters.map((parameter, index) => [parameter, values[index] ?? LEFT_OUT])),
		outer,
	});
	/** The functions an argument stands for; null for one that isn't known. */
	const functionsIn = (argument, frame) =>
		handedIn(argument).flatMap((fn) => {
			if (!ts.isParameter(fn)) return [{ fn, frame }];
			const known = handed(fn, frame);
			return known?.node ? functionsIn(known.node, known.frame) : [null];
		});

	/** What a function gives back, each `return` of its own. */
	const givenBack = (fn) => {
		if (!ts.isBlock(fn.body)) return [fn.body];
		const found = [];
		const walk = (node) => {
			if (isFunction(node)) return;
			if (ts.isReturnStatement(node) && node.expression) found.push(node.expression);
			ts.forEachChild(node, walk);
		};
		walk(fn.body);
		return found;
	};

	/** Calls being read: one that comes back to itself isn't followed. */
	const reading = new Set();
	/** What a call gives back at `path`: a step's own function, or the function called. */
	function ofCall(call, path, frame) {
		if (reading.has(call) || call.arguments.some(ts.isSpreadElement)) return false;
		reading.add(call);
		const step = isStep(call);
		const fns = step
			? functionsIn(call.arguments[0], frame)
			: targets
					.get(call)
					.flatMap((fn) => (ts.isParameter(fn) ? functionsIn(call.expression, frame) : [{ fn, frame }]));
		const values = step ? [STEP] : call.arguments.map((node) => ({ node, frame }));
		const answers = fns.map(
			(one) =>
				one !== null &&
				together(givenBack(one.fn).map((node) => ofValue(node, path, frameOf(one.fn, values, one.frame)))),
		);
		reading.delete(call);
		return together(answers);
	}

	function ofObject(object, [name, ...rest], frame) {
		// An object written here is no row that was kept.
		if (!name) return false;
		const at = object.properties.findLastIndex((property) => property.name?.getText() === name);
		if (at < 0 || object.properties.slice(at).some(ts.isSpreadAssignment)) return false;
		const property = object.properties[at];
		if (ts.isShorthandPropertyAssignment(property)) return ofName(property.name, rest, frame);
		return ts.isPropertyAssignment(property) && ofValue(property.initializer, rest, frame);
	}

	/** Whether every row in a value, or in what it holds at `path`, was kept in its step. */
	function ofValue(node, path, frame) {
		const value = bare(node);
		if (value.kind === SyntaxKind.NullKeyword) return true;
		if (ts.isIdentifier(value)) return ofName(value, path, frame);
		if (ts.isPropertyAccessExpression(value)) return ofValue(value.expression, [value.name.text, ...path], frame);
		if (ts.isCallExpression(value)) return ofCall(value, path, frame);
		if (ts.isObjectLiteralExpression(value)) return ofObject(value, path, frame);
		if (ts.isArrayLiteralExpression(value)) {
			const rows = value.elements.map((row) =>
				ofValue(ts.isSpreadElement(row) ? row.expression : row, [], frame),
			);
			return !rows.length || together(rows);
		}
		if (ts.isConditionalExpression(value)) {
			const side = wired(value.condition);
			const sides = { yes: [value.whenTrue], no: [value.whenFalse] }[side] ?? [value.whenTrue, value.whenFalse];
			return together(sides.map((one) => ofValue(one, path, frame)));
		}
		if (isJoined(value) && value.operatorToken.kind !== SyntaxKind.AmpersandAmpersandToken)
			return together([value.left, value.right].map((one) => ofValue(one, path, frame)));
		return false;
	}

	function ofName(name, path, frame) {
		if (name.text === 'undefined') return true;
		const symbol = valueOf(name);
		let on = symbol?.valueDeclaration;
		if (!on || !staysAsItIs(symbol, path, frame)) return false;
		if (!path.length && keptBefore(name, symbol, frame)) return true;
		const way = [...path];
		for (; ts.isBindingElement(on); on = on.parent.parent) {
			if (on.dotDotDotToken || on.initializer || ts.isArrayBindingPattern(on.parent)) return false;
			way.unshift((on.propertyName ?? on.name).getText());
		}
		if (ts.isParameter(on)) {
			if (on.initializer || on.dotDotDotToken) return false;
			const given = handed(on, frame);
			if (!given) return { parameter: on, path: way };
			return Boolean(given.node) && ofValue(given.node, way, given.frame);
		}
		if (!ts.isVariableDeclaration(on) || !(ts.getCombinedNodeFlags(on) & ts.NodeFlags.Const)) return false;
		if (ts.isForOfStatement(on.parent.parent))
			return !way.length && ofValue(on.parent.parent.expression, [], frame);
		return Boolean(on.initializer) && ofValue(on.initializer, way, frame);
	}

	/** Whether an argument is the context of the step that runs, handed on by name; `context ?? {}` is for no step at all. */
	function isItsContext(node, frame) {
		if (!node) return false;
		const value = bare(node);
		if (ts.isBinaryExpression(value) && value.operatorToken.kind === SyntaxKind.QuestionQuestionToken)
			return isItsContext(value.left, frame);
		const on = ts.isIdentifier(value) && valueOf(value)?.valueDeclaration;
		const given = on && ts.isParameter(on) && handed(on, frame);
		return given === STEP || Boolean(given?.node && isItsContext(given.node, given.frame));
	}

	/** `for (const row of rows) await waiting.keep(row, context)`, and nothing else in the loop: then all of them are kept. */
	function keepsAll(statement, symbol, frame) {
		if (!ts.isForOfStatement(statement) || !ts.isVariableDeclarationList(statement.initializer)) return false;
		if (!ts.isIdentifier(statement.expression) || valueOf(statement.expression) !== symbol) return false;
		const body = ts.isBlock(statement.statement) ? statement.statement.statements : [statement.statement];
		const awaited = body.length === 1 && ts.isExpressionStatement(body[0]) && body[0].expression;
		if (!awaited || !ts.isAwaitExpression(awaited) || !ts.isCallExpression(awaited.expression)) return false;
		const call = awaited.expression;
		const [row, context] = call.arguments;
		const found = targets.get(call);
		return (
			!ts.isOptionalChain(call) &&
			found.length > 0 &&
			found.every((fn) => placeOf(fn) === KEEP) &&
			ts.isIdentifier(row) &&
			valueOf(row)?.valueDeclaration === statement.initializer.declarations[0] &&
			isItsContext(context, frame)
		);
	}

	/** Whether the rows of a name were all kept on the way to where it stands, before it in the same block or in one round it. */
	function keptBefore(name, symbol, frame) {
		for (let up = name; up.parent && !isFunction(up); up = up.parent)
			if (ts.isBlock(up.parent)) {
				const before = up.parent.statements.slice(0, up.parent.statements.indexOf(up));
				if (before.some((statement) => keepsAll(statement, symbol, frame))) return true;
			}
		return false;
	}

	/** Names being looked through, each with the way to its rows: one that comes back to itself adds nothing. */
	const looking = [];
	/** Whether nothing but kept rows is ever added to what a name holds at `path`, and nothing of it changed, wherever it goes. */
	function staysAsItIs(symbol, path, frame) {
		const way = path.join('.');
		if (looking.some((one) => one.symbol === symbol && one.way === way)) return true;
		if (path.length > DEEPEST) return false;
		looking.push({ symbol, way });
		let scope = symbol.valueDeclaration;
		while (!isFunction(scope) && !ts.isSourceFile(scope)) scope = scope.parent;
		let asItIs = true;
		each(scope, (node) => {
			if (!asItIs || !ts.isIdentifier(node) || node.text !== symbol.name) return;
			if (node !== symbol.valueDeclaration.name && valueOf(node) === symbol)
				asItIs = isOnlyRead(node, path, frame);
		});
		looking.pop();
		return asItIs;
	}
	const nameStays = (name, path, frame) => ts.isIdentifier(name) && staysAsItIs(symbolAt(name), path, frame);

	function isOnlyRead(name, path, frame) {
		let node = name;
		const rest = [...path];
		while (rest.length && ts.isPropertyAccessExpression(node.parent)) {
			// Another part of the same object: not the rows.
			if (node.parent.name.text !== rest.shift()) return true;
			node = node.parent;
		}
		const over = node.parent;
		if (!rest.length && ts.isPropertyAccessExpression(over) && ts.isCallExpression(over.parent)) {
			if (over.parent.expression === over && over.name.text === 'push')
				return over.parent.arguments.every(
					(row) => ofValue(ts.isSpreadElement(row) ? row.expression : row, [], frame) === true,
				);
			if (over.parent.expression === over)
				return (
					READING.has(over.name.text) &&
					functionsIn(over.parent.arguments[0], frame).every(
						(one) =>
							one !== null &&
							one.fn.parameters.length < 3 &&
							one.fn.parameters.slice(0, 1).every(({ name: row }) => nameStays(row, [], frame)),
					)
				);
		}
		if (!rest.length && (ts.isPropertyAccessExpression(over) || ts.isElementAccessExpression(over))) {
			let part = over;
			while (ts.isPropertyAccessExpression(part.parent) || ts.isElementAccessExpression(part.parent))
				part = part.parent;
			// Read, or handed on as a value of its own; not written to, and no method of it called.
			const runs = ts.isCallExpression(part.parent) && part.parent.expression === part;
			return !isWritten(part) && !runs;
		}
		return goesWhere(node, rest, frame);
	}

	/** Whether the rows stay as they are where a value of them goes: given back, put into a new value, handed on, named anew. */
	function goesWhere(from, rest, frame) {
		let node = from;
		while (
			wraps(node.parent) ||
			isJoined(node.parent) ||
			(ts.isConditionalExpression(node.parent) && node.parent.condition !== node)
		)
			node = node.parent;
		const to = node.parent;
		if (ts.isCallExpression(to)) {
			const fns = targets.get(to);
			const at = to.arguments.indexOf(node);
			return (
				fns.length > 0 &&
				fns.every((fn) => {
					// The outbox itself changes no row.
					if ([KEEP, SEND].includes(placeOf(fn))) return true;
					const parameter = !ts.isParameter(fn) && fn.parameters[at];
					return Boolean(parameter) && nameStays(parameter.name, rest, frame);
				})
			);
		}
		if (ts.isVariableDeclaration(to)) {
			if (ts.isIdentifier(to.name)) return nameStays(to.name, rest, frame);
			if (!rest.length || !ts.isObjectBindingPattern(to.name)) return false;
			const part = to.name.elements.find((one) => (one.propertyName ?? one.name).getText() === rest[0]);
			if (part) return nameStays(part.name, rest.slice(1), frame);
			return !to.name.elements.some((one) => one.dotDotDotToken);
		}
		if (ts.isPropertyAssignment(to) || ts.isShorthandPropertyAssignment(to))
			return goesWhere(to.parent, [to.name.getText(), ...rest], frame);
		if (ts.isSpreadAssignment(to)) return goesWhere(to.parent, rest, frame);
		if (ts.isForOfStatement(to)) {
			const [row] = ts.isVariableDeclarationList(to.initializer) ? to.initializer.declarations : [];
			return Boolean(row) && nameStays(row.name, rest, frame);
		}
		return (
			ts.isReturnStatement(to) ||
			ts.isArrowFunction(to) ||
			ts.isSpreadElement(to) ||
			ts.isArrayLiteralExpression(to) ||
			ts.isIfStatement(to) ||
			ts.isConditionalExpression(to) ||
			(ts.isPrefixUnaryExpression(to) && !isWritten(node))
		);
	}

	return {
		/** What a name alone stands for. */
		ofRows: (node) => isName(node) && ofValue(node, [], null),
		/**
		 * What a hand-over is given for a parameter of the function it calls. Only a name counts: a save inside its brackets
		 * may never run, and nobody would see it.
		 */
		ofHandOver(call, { parameter, path }) {
			const argument = call.arguments[parameter.parent.parameters.indexOf(parameter)];
			if (!argument || call.arguments.some(ts.isSpreadElement)) return false;
			return isName(argument) && ofValue(argument, path, null);
		},
		together,
	};
}
