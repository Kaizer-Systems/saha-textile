#!/usr/bin/env node
/**
 * Any number of copies, any placement (droplet brief round 3, NCOPY-DESIGN §3.1). Every part must stay correct with
 * 1…N copies on one server or many, so code shapes that are only right while one copy runs are listed here:
 *
 *   timer           `setInterval`, or a `setTimeout` longer than 2 s, outside the lease registry
 *                   (`apps/api/src/infra/cluster/`): every copy would run it                                 F-LEASE
 *                   A `setTimeout` of any length whose callback reaches a write (followed through the file's own
 *                   functions): the write is lost when the copy stops first, so it belongs in the transaction or
 *                   on a queue
 *   hook            an `onApplicationBootstrap` / `onModuleInit` that does more than register with the job registry,
 *                   the start-up task registry or an in-process listener: every copy runs it at start       F-LEASE
 *   module-state    a top-level `let`/`var`, or a top-level Map, Set, array or object changed later           F-SIGNAL
 *   service-state   a class (API or adapter) changing a property outside its constructor, unless typed
 *                   `SignalledCache`, `ImmutableCache`, `SingleFlight` or a lease handle                      F-SIGNAL
 *   disk            a file or folder written at run time (no local disk: MongoDB, Redis or Spaces)            P7
 *   host            a fixed host or port (localhost, 127.0.0.1, ::1, `mongo:27017`, 6379, 7700…) outside the config
 *                   default files                                                F-MONGO-SEEDS / F-REDIS / F-MEILI / P8
 *   rate-limit      `@fastify/rate-limit` without a shared store, or a Map counting requests per window       F-LIMIT
 *   unkeyed-effect  an effect (Gmail import, refund, cancel, ledger post, card insert, coupon use, draft…) reached from a
 *                   timer or job handler in the same file with no key argument and outside a claim           F-CLAIM
 *   startup-task    a start-up task registered without `safeTwice` (keyed, versioned, lease or read)         F-LEASE
 *
 * The fix ids are NCOPY-DESIGN §2.3's (P7 and P8 are §2.1's principles 7 and 8, which have no fix row of their own).
 *
 *   pnpm check:single-copy                 `--strict`: exits 1 on any finding the allowlist does not hold (in
 *                                          `pnpm lint` and CI; the owner's pick R3-F a, "the check refuses")
 *   pnpm report:single-copy                report mode: prints every finding, writes REPORT, exits 0
 *   node scripts/check-single-copy.mjs --list     every finding, as JSON
 *   node scripts/check-single-copy.mjs --prune    allowlist entries nothing matches any more
 *
 * Files read: tracked and new (not ignored) files under `apps/api/src`, `apps/storefront/src` and `packages/<package>/src`,
 * parsed by TypeScript's compiler. Tests, test helpers, seeds, `scripts/` folders, the gateway simulator and the Release
 * Console (one per server by design) are out of scope. The storefront's browser code (`apps/storefront/src/app`, except
 * its `*.server.ts` files) is read for module state, disk and hosts only: its timers and component state live in each
 * visitor's browser, while a module's variables are shared by every request the page server draws.
 *
 * Known cases live in `scripts/single-copy-allowlist.json`: each entry's file, rule and symbol (`Class.member`, a
 * function or a variable), the fix id, the NCOPY id it belongs to, and either the builder moving it (`mover`) or why it
 * may stay (`reason`, with `maxStaleness` for a cache and `acceptedBy`). A finding matches an entry with the same file,
 * rule and symbol, one entry per finding, so edits elsewhere never trip it while a second timer in the same method does.
 * When a case is fixed, delete its entry (`--prune` lists them). The file's `ncopy` list names every problem of
 * NCOPY-DESIGN §1 and explains those the check cannot see in code; the report says which ones it found.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ts = createRequire(join(ROOT, 'package.json'))('typescript');
const K = ts.SyntaxKind;

export const ALLOWLIST = 'scripts/single-copy-allowlist.json';
export const REPORT = '.claude/droplet-build/single-copy-report.md';

/** Each rule's words and its fix id from NCOPY-DESIGN §2.3. */
export const RULES = {
	timer: { title: 'Timer outside the lease registry', fix: 'F-LEASE' },
	hook: { title: 'Start-up work in a lifecycle hook', fix: 'F-LEASE' },
	'module-state': { title: 'Module-level state that changes', fix: 'F-SIGNAL' },
	'service-state': { title: 'State a service changes after start', fix: 'F-SIGNAL' },
	disk: { title: 'Local disk written at run time', fix: 'P7' },
	host: { title: 'Fixed host or port', fix: 'P8' },
	'rate-limit': { title: 'Request limit counted in one copy', fix: 'F-LIMIT' },
	'unkeyed-effect': { title: 'Effect in a timed job without a claim or key', fix: 'F-CLAIM' },
	'startup-task': { title: 'Start-up task without safeTwice', fix: 'F-LEASE' },
};

const ALL = Object.keys(RULES);
const NOT_SERVICE = ALL.filter((rule) => rule !== 'service-state');
const SOURCE = /\.(ts|mts|cts|js|mjs|cjs)$/;
const SKIP = [
	/\.(spec|test)\.[cm]?[tj]s$/,
	/\.d\.[cm]?ts$/,
	/\/(test|tests|__tests__|testing|e2e|fixtures|scripts)\//,
	/\/test-setup\.[cm]?[tj]s$/,
	/\/src\/seed[-/]/,
	/^packages\/gateway-simulator\//,
	/^packages\/release-console-/,
];
/** Which rules read which files (first match wins). */
const AREAS = [
	{ path: /^apps\/storefront\/src\/app\/.+\.server\.[cm]?[tj]s$/, rules: NOT_SERVICE },
	{ path: /^apps\/storefront\/src\/app\//, rules: ['module-state', 'disk', 'host'] },
	{ path: /^apps\/storefront\/src\/server\//, rules: NOT_SERVICE },
	{ path: /^apps\/api\/src\//, rules: ALL },
	{ path: /^packages\/adapters-[^/]+\/src\//, rules: ALL },
	{ path: /^packages\/[^/]+\/src\//, rules: NOT_SERVICE },
];
/**
 * The cluster helpers' own folder (`apps/api/src/infra/cluster`): its timers and hooks are the mechanism every other copy
 * relies on, and its classes' state (job and task registries, the drain flag, the change stream's handle and listeners,
 * the shared limit's warning throttle) is per copy by design, which is where NCOPY-DESIGN §2.2 puts it (lead, 16 Dec).
 */
const CLUSTER = /^apps\/api\/src\/infra\/cluster\//;
const CLUSTER_RULES = new Set(['timer', 'hook', 'service-state']);
/** Config default files may name the local defaults the environment overrides. */
const CONFIG_DEFAULTS = /\/config\/|\/(config|app-config)\.[cm]?[tj]s$/;

/** The rules that read one file (none when it is out of scope). */
export function rulesFor(path) {
	if (!SOURCE.test(path) || SKIP.some((rule) => rule.test(path))) return [];
	const area = AREAS.find((candidate) => candidate.path.test(path));
	if (!area) return [];
	return area.rules.filter(
		(rule) => !(CLUSTER.test(path) && CLUSTER_RULES.has(rule)) && !(rule === 'host' && CONFIG_DEFAULTS.test(path)),
	);
}

const SHORT_TIMEOUT_MS = 2000;
/** Method names that only read, or only write a log line: every other call on something injected counts as a write. */
const READS =
	/^(get|find|list|read|load|count|has|is|exists|search|resolve|current|peek|log|warn|error|debug|verbose)([A-Z]|$)/;
/** Method names that write, on a receiver that is a store by its name (a repository, a model, a queue…). */
const WRITES =
	/^(save|set|insert|update|upsert|replace|delete|remove|create|append|write|store|put|push|enqueue|add|request|bump|mark|record|release|refresh|send|post|publish|claim|bulkWrite)([A-Z]|$)|^findOneAnd/;
const STORES = /(repo|repository|repositories|model|collection|queue|outbox|ledger|store|storage|service)\w*$/i;
/** How a start-up task is safe when every copy runs it (CONTRACTS.md §3.2): keyed, versioned, once per release, or a read. */
const SAFE_TWICE = new Set(['keyed', 'versioned', 'lease', 'read']);
const HOOKS = new Set(['onApplicationBootstrap', 'onModuleInit']);
/** What a lifecycle hook may do: register a job, a start-up task or an in-process listener, or write a log line. */
const REGISTERS =
	/(^|\.)(defineJob|defineStartupTask|registerStartupTask)$|\w*(jobs?|Jobs?|startup|tasks?|Tasks?)\.(register|define|add)$|\.(on|once|addListener|subscribe|watch|on[A-Z]\w*)$|\blogger\.(log|warn|error|debug|verbose)$/;
const CONTAINERS = /^(Map|Set|WeakMap|WeakSet|Array)$/;
const CONTAINER_TYPES = /^(Map|Set|WeakMap|WeakSet|Array)<|\[\]$/;
const MUTATORS = new Set([
	'set',
	'add',
	'delete',
	'clear',
	'push',
	'splice',
	'pop',
	'shift',
	'unshift',
	'sort',
	'reverse',
]);
const EXEMPT_TYPES = /\b(SignalledCache|ImmutableCache|SingleFlight|JobLease)\b/;
const DISK = new Set([
	'writeFile',
	'writeFileSync',
	'appendFile',
	'appendFileSync',
	'createWriteStream',
	'mkdtemp',
	'mkdtempSync',
	'mkdir',
	'mkdirSync',
	'tmpdir',
]);
/** Part-specific patterns first, so `mongodb://localhost:27017` reads as a MongoDB address. */
const HOSTS = [
	{ test: /\bmongo(db)?(-\d+)?:\d{2,5}\b|\b27017\b/, what: 'a MongoDB address', fix: 'F-MONGO-SEEDS' },
	{ test: /\bredis(-\d+)?:\d{2,5}\b|\b6379\b/, what: 'a Redis address', fix: 'F-REDIS' },
	{ test: /\bmeili(search)?(-\d+)?:\d{2,5}\b|\b7700\b/, what: 'a Meilisearch address', fix: 'F-MEILI' },
	{ test: /\b(api|storefront|admin)(-\d+)?:\d{2,5}\b/, what: 'an app part address', fix: 'P8' },
	{ test: /\blocalhost\b|\b127\.0\.0\.1\b|\[::1\]|(^|[^\w:])::1(?![\w:])/i, what: 'a local address', fix: 'P8' },
];
const PORTS = new Map([
	[27017, HOSTS[0]],
	[6379, HOSTS[1]],
	[7700, HOSTS[2]],
]);
const EFFECTS = new Set([
	'importMessage',
	'refundPayment',
	'cancelPaymentRequest',
	'insertCard',
	'recordUse',
	'saveDraft',
	'issueForOrder',
	'insertOne',
	'insertMany',
]);
const KEYED = /idempotenc|requestId|messageId|\bkey\b|[a-z]Key\b/;
const COUNTS = /^(count|hits|tries|attempts|calls|used)$/;
const TIMES = /^(start|since|until|time|window)|(At|Ms|Until|Start|Time)$/;

/** Every descendant of `node`, depth first in source order. */
function walk(node, visit) {
	ts.forEachChild(node, (child) => {
		visit(child);
		walk(child, visit);
	});
}

/** `x()` → x, `a.b.x()` → x; null for anything else (`a[b]()`, `f()()`). */
function calleeName(call) {
	const callee = call.expression;
	if (ts.isIdentifier(callee)) return callee.text;
	if (ts.isPropertyAccessExpression(callee)) return callee.name.text;
	return null;
}

const strip = (node) =>
	ts.isParenthesizedExpression(node) ||
	ts.isAsExpression(node) ||
	ts.isSatisfiesExpression(node) ||
	ts.isVoidExpression(node) ||
	ts.isAwaitExpression(node)
		? strip(node.expression)
		: node;

const firstLine = (node) => node.getText().split('\n')[0].trim();
const isFunction = (node) =>
	ts.isArrowFunction(node) ||
	ts.isFunctionExpression(node) ||
	ts.isFunctionDeclaration(node) ||
	ts.isMethodDeclaration(node) ||
	ts.isGetAccessor(node) ||
	ts.isSetAccessor(node);
const isAssignment = (node) =>
	ts.isBinaryExpression(node) &&
	node.operatorToken.kind >= K.FirstAssignment &&
	node.operatorToken.kind <= K.LastAssignment;
const isStep = (node) =>
	(ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
	(node.operator === K.PlusPlusToken || node.operator === K.MinusMinusToken);

/** The name a finding is filed under: `Class.member`, a function, a variable, `default` or `<module>`. */
export function symbolOf(node) {
	let member = null;
	let at = node;
	while (!ts.isSourceFile(at.parent)) {
		if (ts.isClassLike(at.parent)) {
			member = ts.isConstructorDeclaration(at)
				? 'constructor'
				: ts.isClassStaticBlockDeclaration(at)
					? 'static'
					: (at.name?.getText() ?? null);
		}
		at = at.parent;
	}
	if (ts.isClassDeclaration(at)) return [at.name?.text ?? 'default', member].filter(Boolean).join('.');
	if (ts.isFunctionDeclaration(at)) return at.name?.text ?? 'default';
	if (ts.isVariableStatement(at)) {
		const declarations = at.declarationList.declarations;
		const holding = declarations.find((one) => one.pos <= node.pos && node.end <= one.end) ?? declarations[0];
		return holding.name.getText();
	}
	return ts.isExportAssignment(at) ? 'default' : '<module>';
}

/** A number known in this file: a literal, a top-level `const` of one, or `*`, `+`, `-`, `/` of those. */
function evaluate(node, values) {
	if (ts.isNumericLiteral(node)) return Number(node.text);
	if (ts.isIdentifier(node)) return values.get(node.text);
	if (ts.isParenthesizedExpression(node)) return evaluate(node.expression, values);
	if (!ts.isBinaryExpression(node)) return undefined;
	const left = evaluate(node.left, values);
	const right = evaluate(node.right, values);
	if (left === undefined || right === undefined) return undefined;
	const apply = {
		[K.AsteriskToken]: () => left * right,
		[K.PlusToken]: () => left + right,
		[K.MinusToken]: () => left - right,
		[K.SlashToken]: () => left / right,
	}[node.operatorToken.kind];
	return apply?.();
}

function numericConstants(file) {
	const values = new Map();
	for (const statement of file.statements) {
		if (!ts.isVariableStatement(statement) || !(statement.declarationList.flags & ts.NodeFlags.Const)) continue;
		for (const declaration of statement.declarationList.declarations) {
			if (!ts.isIdentifier(declaration.name) || !declaration.initializer) continue;
			const value = evaluate(declaration.initializer, values);
			if (value !== undefined) values.set(declaration.name.text, value);
		}
	}
	return values;
}

/**
 * `setInterval(…)`, a BullMQ `upsertJobScheduler(…)` (one job per tick, but a long run overlaps the next, N-15), or
 * `setTimeout(…)` whose delay is not known to be 2 s or less: the detail, else null.
 */
function timerCall(node, constants) {
	if (!ts.isCallExpression(node)) return null;
	const name = calleeName(node);
	if (name === 'setInterval') return 'setInterval';
	if (name === 'upsertJobScheduler') return 'a BullMQ job scheduler: its runs can overlap';
	if (name !== 'setTimeout') return null;
	const delay = node.arguments[1];
	const ms = delay ? evaluate(delay, constants) : 0;
	return ms === undefined || ms > SHORT_TIMEOUT_MS ? `setTimeout, delay ${delay.getText()}` : null;
}

/** The names a class takes in its constructor and keeps (`private readonly orders: OrderRepository`): what it works on. */
function injected(node) {
	let at = node;
	while (!ts.isSourceFile(at) && !ts.isClassLike(at)) at = at.parent;
	if (!ts.isClassLike(at)) return new Set();
	const made = at.members.find((member) => ts.isConstructorDeclaration(member));
	return new Set(
		(made?.parameters ?? [])
			.filter((parameter) => (ts.getModifiers(parameter) ?? []).length > 0)
			.map((parameter) => parameter.name.getText()),
	);
}

/** The write a call makes (`this.orders.save`, `OrderModel.updateOne`…), else null. */
function writeOf(call) {
	const callee = call.expression;
	if (!ts.isPropertyAccessExpression(callee)) return null;
	const name = callee.name.text;
	const receiver = callee.expression;
	const own =
		ts.isPropertyAccessExpression(receiver) &&
		receiver.expression.kind === K.ThisKeyword &&
		injected(call).has(receiver.name.text);
	const store = STORES.test(receiver.getText()) && WRITES.test(name);
	return (own && !READS.test(name)) || store ? `${receiver.getText()}.${name}` : null;
}

/** The function a callback argument names: itself, a function of this file, `this.method` or `this.method.bind(…)`. */
function callbackBody(callback, functions) {
	if (isFunction(callback)) return callback;
	if (ts.isIdentifier(callback)) return functions.get(callback.text);
	const named =
		ts.isCallExpression(callback) && calleeName(callback) === 'bind' ? callback.expression.expression : callback;
	return ts.isPropertyAccessExpression(named) && named.expression.kind === K.ThisKeyword
		? functions.get(`${classNameOf(named)}.${named.name.text}`)
		: undefined;
}

/** Visits every call reached from `root` through functions of the same file, once each. */
function reachedCalls(root, functions, visit) {
	const seen = new Set();
	const queue = [root];
	while (queue.length) {
		const body = queue.shift();
		const owner = classNameOf(body);
		walk(body, (node) => {
			if (!ts.isCallExpression(node)) return;
			visit(node);
			const callee = node.expression;
			const target =
				ts.isPropertyAccessExpression(callee) && callee.expression.kind === K.ThisKeyword
					? `${owner}.${callee.name.text}`
					: ts.isIdentifier(callee)
						? callee.text
						: null;
			if (functions.has(target) && !seen.has(target)) {
				seen.add(target);
				queue.push(functions.get(target));
			}
		});
	}
}

/**
 * Every timer of the file with its detail: `timerCall`'s, and a `setTimeout` known to be 2 s or less whose callback
 * reaches a write. A short pause that only ends a wait, or only reads, is no finding.
 */
function timersOf(file, constants, functions) {
	const timers = new Map();
	walk(file, (node) => {
		const long = timerCall(node, constants);
		if (long) timers.set(node, long);
		if (long || !ts.isCallExpression(node) || calleeName(node) !== 'setTimeout' || !node.arguments[0]) return;
		const body = callbackBody(node.arguments[0], functions);
		let write = null;
		if (body) reachedCalls(body, functions, (call) => (write ??= writeOf(call)));
		if (write) timers.set(node, `setTimeout whose callback writes (${write}): lost when the copy stops first`);
	});
	return timers;
}

// --- module and class state ------------------------------------------------------------------------------------

function isContainer(initializer) {
	const value = strip(initializer);
	return (
		ts.isArrayLiteralExpression(value) ||
		ts.isObjectLiteralExpression(value) ||
		(ts.isNewExpression(value) && ts.isIdentifier(value.expression) && CONTAINERS.test(value.expression.text))
	);
}

/** Whether a binding name (plain or destructured) declares `name`. */
function binds(binding, name) {
	if (ts.isIdentifier(binding)) return binding.text === name;
	return binding.elements.some((element) => !ts.isOmittedExpression(element) && binds(element.name, name));
}

/** Whether `name` at `node` means a local (a parameter or a variable of a block inside `scope`), not the watched one. */
function shadowed(node, name, scope) {
	for (let at = node.parent; at !== scope; at = at.parent) {
		if (isFunction(at) && at.parameters.some((parameter) => binds(parameter.name, name))) return true;
		if (
			ts.isBlock(at) &&
			at.statements.some(
				(statement) =>
					ts.isVariableStatement(statement) &&
					statement.declarationList.declarations.some((declaration) => binds(declaration.name, name)),
			)
		) {
			return true;
		}
		const loop = ts.isForStatement(at) || ts.isForOfStatement(at) || ts.isForInStatement(at);
		const list = loop && at.initializer && ts.isVariableDeclarationList(at.initializer) ? at.initializer : null;
		if (list?.declarations.some((declaration) => binds(declaration.name, name))) return true;
		if (ts.isCatchClause(at) && at.variableDeclaration && binds(at.variableDeclaration.name, name)) return true;
	}
	return false;
}

/**
 * The target `node` changes, if any: `t.set(…)` and the other mutators, `t.p = …`, `t[k] = …`, `t.p++`, `delete t.p`,
 * `Object.assign(t, …)`. `target(expression)` says whether an expression is the thing watched.
 */
function changed(node, target) {
	const inner = (expression) =>
		(ts.isPropertyAccessExpression(expression) || ts.isElementAccessExpression(expression)) &&
		target(expression.expression);
	if (ts.isCallExpression(node)) {
		const callee = node.expression;
		if (ts.isPropertyAccessExpression(callee) && MUTATORS.has(callee.name.text) && target(callee.expression)) {
			return `.${callee.name.text}()`;
		}
		const first = node.arguments[0];
		return callee.getText() === 'Object.assign' && first && target(first) ? 'Object.assign()' : null;
	}
	if (isAssignment(node) && inner(node.left)) return 'a property set';
	if (isStep(node) && inner(node.operand)) return 'a property stepped';
	if (ts.isDeleteExpression(node) && inner(node.expression)) return 'a property deleted';
	return null;
}

function lineOf(node) {
	const file = node.getSourceFile();
	return file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
}

/**
 * The scopes that run once per process: the module, and the body of a page-server plugin (`server/plugins/*`, whose
 * default function Nitro calls once at start, so its variables live as long as the copy).
 */
function onceScopes(file) {
	const scopes = [{ scope: file, statements: file.statements, where: 'top-level', owner: null }];
	if (!/\/server\/plugins\//.test(file.fileName)) return scopes;
	for (const statement of file.statements) {
		if (ts.isFunctionDeclaration(statement) && statement.body && hasModifier(statement, K.DefaultKeyword)) {
			const owner = statement.name?.text ?? 'default';
			scopes.push({ scope: statement.body, statements: statement.body.statements, where: 'plugin', owner });
		}
	}
	return scopes;
}

function moduleState(file, add) {
	for (const { scope, statements, where, owner } of onceScopes(file)) {
		for (const statement of statements) {
			if (!ts.isVariableStatement(statement)) continue;
			const flags = statement.declarationList.flags;
			for (const declaration of statement.declarationList.declarations) {
				const symbol = owner ? `${owner}.${declaration.name.getText()}` : undefined;
				if (!(flags & ts.NodeFlags.Const)) {
					const kind = flags & ts.NodeFlags.Let ? 'let' : 'var';
					add('module-state', declaration, `${where} ${kind}`, undefined, symbol);
					continue;
				}
				if (
					!ts.isIdentifier(declaration.name) ||
					!declaration.initializer ||
					!isContainer(declaration.initializer)
				)
					continue;
				const name = declaration.name.text;
				let change = null;
				walk(scope, (node) => {
					const how =
						!change &&
						changed(node, (expression) => ts.isIdentifier(expression) && expression.text === name);
					if (how && !shadowed(node, name, scope)) change = `${how} at line ${lineOf(node)}`;
				});
				if (change)
					add('module-state', declaration, `${where} ${name} changes later (${change})`, undefined, symbol);
			}
		}
	}
}

const hasModifier = (node, kind) => (ts.getModifiers(node) ?? []).some((modifier) => modifier.kind === kind);
const textOf = (node) => (node ? node.getText() : '');

/** A property's facts: whether it holds a container and whether its type exempts it. */
function propertyFacts(node, type, initializer) {
	return {
		node,
		container: CONTAINER_TYPES.test(textOf(type)) || (initializer !== undefined && isContainer(initializer)),
		exempt: EXEMPT_TYPES.test(`${textOf(type)} ${textOf(initializer)}`),
	};
}

/** A timer handle being stored or cleared (the timer rule already lists the timer). */
function timerHandle(value) {
	const plain = strip(value);
	if (plain.kind === K.NullKeyword || (ts.isIdentifier(plain) && plain.text === 'undefined')) return true;
	return ts.isCallExpression(plain) && ['setInterval', 'setTimeout'].includes(calleeName(plain));
}

function classState(node, add) {
	const properties = new Map();
	for (const member of node.members) {
		if (ts.isPropertyDeclaration(member) && !ts.isComputedPropertyName(member.name)) {
			properties.set(member.name.text, propertyFacts(member, member.type, member.initializer));
		}
		if (!ts.isConstructorDeclaration(member)) continue;
		for (const parameter of member.parameters) {
			if (ts.isParameterPropertyDeclaration(parameter, member)) {
				properties.set(parameter.name.getText(), propertyFacts(parameter, parameter.type, undefined));
			}
		}
	}
	const className = node.name?.text;
	/** `this.x`, or `ClassName.x` for a static: the property's name, else null. */
	const own = (expression) =>
		ts.isPropertyAccessExpression(expression) &&
		(expression.expression.kind === K.ThisKeyword || expression.expression.getText() === className)
			? expression.name.text
			: null;
	const uses = new Map();
	const use = (name, entry) => {
		if (name !== null && properties.has(name)) uses.set(name, [...(uses.get(name) ?? []), entry]);
	};
	const visit = (inner, late) => {
		if (ts.isClassLike(inner)) return;
		const later = late || isFunction(inner);
		if (later) {
			if (isAssignment(inner)) use(own(inner.left), { node: inner, value: inner.right });
			if (isStep(inner)) use(own(inner.operand), { node: inner, value: inner });
			if (ts.isDeleteExpression(inner)) use(own(inner.expression), { node: inner, value: inner });
			let changedName = null;
			const how = changed(inner, (expression) => (changedName = own(expression)) !== null);
			if (how) use(changedName, { node: inner, change: how });
		}
		ts.forEachChild(inner, (child) => visit(child, later));
	};
	for (const member of node.members) {
		const late = !(
			ts.isConstructorDeclaration(member) ||
			ts.isPropertyDeclaration(member) ||
			ts.isClassStaticBlockDeclaration(member)
		);
		ts.forEachChild(member, (child) => visit(child, late));
	}
	for (const [name, entries] of uses) {
		const facts = properties.get(name);
		const counted = entries.filter((entry) => (entry.change ? facts.container : !timerHandle(entry.value)));
		if (facts.exempt || !counted.length) continue;
		const where = [...new Set(counted.map((entry) => `${symbolOf(entry.node)} (line ${lineOf(entry.node)})`))];
		// A constructor parameter property is filed under its own name, like a declared property.
		const symbol = symbolOf(facts.node).replace(/\.constructor$/, `.${name}`);
		add('service-state', facts.node, `${name} changes in ${where.join(', ')}`, undefined, symbol);
	}
}

// --- start-up work, limits, effects ----------------------------------------------------------------------------

function containsCall(node) {
	let found = ts.isCallExpression(node) || ts.isNewExpression(node);
	walk(node, (inner) => {
		found ||= ts.isCallExpression(inner) || ts.isNewExpression(inner);
	});
	return found;
}

/** The first statement that is more than a registration, a guard, a log line or a plain read, else null. */
function unregistered(statements) {
	for (const statement of statements) {
		const bad = ts.isBlock(statement)
			? unregistered(statement.statements)
			: ts.isTryStatement(statement)
				? unregistered(statement.tryBlock.statements)
				: ts.isIfStatement(statement)
					? unregistered([
							statement.thenStatement,
							...(statement.elseStatement ? [statement.elseStatement] : []),
						])
					: plainStatement(statement)
						? null
						: statement;
		if (bad) return bad;
	}
	return null;
}

function plainStatement(statement) {
	if (ts.isReturnStatement(statement)) return !statement.expression || !containsCall(statement.expression);
	if (ts.isEmptyStatement(statement)) return true;
	if (ts.isVariableStatement(statement)) return !containsCall(statement);
	if (!ts.isExpressionStatement(statement)) return false;
	const call = strip(statement.expression);
	// `this.jobs?.register(…)` or `this.startup?.register(…)` registers as surely as the plain call.
	return ts.isCallExpression(call) && REGISTERS.test(call.expression.getText().replaceAll('?.', '.'));
}

function hooks(file, add) {
	walk(file, (node) => {
		if (!ts.isMethodDeclaration(node) || !node.body || !HOOKS.has(node.name.getText())) return;
		const first = unregistered(node.body.statements);
		if (first) add('hook', first, `${node.name.getText()} runs ${firstLine(first)}`);
	});
}

/** The member names of a value type: an inline type, or an interface or type alias of this file. */
function memberNames(type, file) {
	let literal = type;
	if (ts.isTypeReferenceNode(type)) {
		const named = file.statements.find(
			(statement) =>
				(ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement)) &&
				statement.name.text === type.typeName.getText(),
		);
		literal = named && (ts.isInterfaceDeclaration(named) ? named : named.type);
	}
	return literal && 'members' in literal ? literal.members.map((member) => member.name?.getText() ?? '') : [];
}

function rateLimits(file, add) {
	const plugins = new Set();
	for (const statement of file.statements) {
		if (!ts.isImportDeclaration(statement) || statement.moduleSpecifier.text !== '@fastify/rate-limit') continue;
		const clause = statement.importClause;
		if (clause?.name) plugins.add(clause.name.text);
		if (clause?.namedBindings && ts.isNamespaceImport(clause.namedBindings))
			plugins.add(clause.namedBindings.name.text);
	}
	const counted = new Set();
	walk(file, (node) => {
		if (ts.isCallExpression(node) && calleeName(node) === 'register') {
			const [plugin, options] = node.arguments;
			const shared =
				options &&
				ts.isObjectLiteralExpression(options) &&
				options.properties.some((property) => /^(redis|store)$/.test(textOf(property.name)));
			if (plugin && ts.isIdentifier(plugin) && plugins.has(plugin.text) && !shared) {
				add('rate-limit', node, '@fastify/rate-limit counts in this copy only (no redis or store)');
			}
		}
		const map =
			(ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'Map') ||
			(ts.isTypeReferenceNode(node) && node.typeName.getText() === 'Map');
		const value = map ? node.typeArguments?.[1] : undefined;
		if (!value) return;
		const names = memberNames(value, file);
		const symbol = symbolOf(node);
		if (names.some((name) => COUNTS.test(name)) && names.some((name) => TIMES.test(name)) && !counted.has(symbol)) {
			counted.add(symbol);
			add('rate-limit', node, `a Map counting per window in this copy (${value.getText().replace(/\s+/g, ' ')})`);
		}
	});
}

function startupTasks(file, add) {
	walk(file, (node) => {
		if (!ts.isCallExpression(node)) return;
		const name = calleeName(node);
		const callee = node.expression;
		const registers =
			/^(define|register)Start(up|Up)Task$/.test(name ?? '') ||
			(ts.isPropertyAccessExpression(callee) &&
				/^(register|define|add)$/.test(name) &&
				/start-?up/i.test(callee.expression.getText()));
		if (!registers) return;
		const text = node.getText();
		// A literal value must be one of the four kinds (CONTRACTS.md §3.2); a value from elsewhere is taken as given.
		const kind = /\bsafeTwice\s*:\s*(['"`])(\w*)\1/.exec(text)?.[2];
		if (!/\bsafeTwice\b/.test(text) || (kind !== undefined && !SAFE_TWICE.has(kind))) {
			add(
				'startup-task',
				node,
				`safeTwice ${kind ? `'${kind}' is not` : 'missing: say'} keyed, versioned, lease or read`,
			);
		}
	});
}

/** What effect a call is (`importMessage`, `ledger.post`…), else null. */
function effectOf(call) {
	const name = calleeName(call);
	if (EFFECTS.has(name)) return name;
	if (!ts.isPropertyAccessExpression(call.expression)) return null;
	const receiver = call.expression.expression.getText();
	if (name === 'send' && /notif|mail|messag|sms|whatsapp/i.test(receiver)) return `${receiver}.send`;
	if (name === 'post' && /ledger/i.test(receiver)) return `${receiver}.post`;
	return name === 'create' && /^[A-Z]\w*Model$/.test(receiver) ? `${receiver}.create` : null;
}

const isClaim = (node) => ts.isCallExpression(node) && /^claim/i.test(calleeName(node) ?? '');

/** Inside a `claim…(…)` call, or after one in the same function. */
function claimed(call) {
	let nearest = null;
	for (let at = call.parent; !ts.isSourceFile(at); at = at.parent) {
		if (isClaim(at)) return true;
		nearest ??= isFunction(at) ? at : null;
	}
	let before = false;
	if (nearest) walk(nearest, (inner) => (before ||= isClaim(inner) && inner.end <= call.pos));
	return before;
}

/** Named functions of this file: `Class.method` and top-level functions or arrow constants. */
function functionsOf(file) {
	const functions = new Map();
	for (const statement of file.statements) {
		if (ts.isFunctionDeclaration(statement) && statement.name) functions.set(statement.name.text, statement);
		if (ts.isVariableStatement(statement)) {
			for (const declaration of statement.declarationList.declarations) {
				if (ts.isIdentifier(declaration.name) && declaration.initializer && isFunction(declaration.initializer))
					functions.set(declaration.name.text, declaration.initializer);
			}
		}
		if (!ts.isClassDeclaration(statement) || !statement.name) continue;
		for (const member of statement.members) {
			const body =
				ts.isMethodDeclaration(member) ||
				(ts.isPropertyDeclaration(member) && member.initializer && isFunction(member.initializer));
			if (body) functions.set(`${statement.name.text}.${member.name.getText()}`, member);
		}
	}
	return functions;
}

const classNameOf = (node) => {
	let at = node;
	while (!ts.isSourceFile(at) && !ts.isClassLike(at)) at = at.parent;
	return ts.isClassLike(at) ? at.name?.text : undefined;
};

/** The functions a timer or a job handler starts: `defineJob({ run })`, `…JobHandlers` members, timer callbacks. */
function jobRoots(file, timers) {
	const roots = [];
	walk(file, (node) => {
		if (timers.has(node) && node.arguments[0]) roots.push(node.arguments[0]);
		const handlers =
			ts.isCallExpression(node) && calleeName(node) === 'defineJob'
				? node.arguments[0]
				: ts.isVariableDeclaration(node) && /JobHandlers$/.test(textOf(node.type))
					? node.initializer
					: undefined;
		if (!handlers || !ts.isObjectLiteralExpression(handlers)) return;
		for (const property of handlers.properties) {
			const isRun = !ts.isCallExpression(node) || textOf(property.name) === 'run';
			const fn = ts.isPropertyAssignment(property) ? property.initializer : property;
			if (isRun && isFunction(fn)) roots.push(fn);
		}
	});
	return roots;
}

function effects(file, add, timers, functions) {
	const reported = new Set();
	for (const root of jobRoots(file, timers)) {
		const via = symbolOf(root);
		reachedCalls(root, functions, (node) => {
			const effect = effectOf(node);
			const keyed = node.arguments.some((argument) => KEYED.test(argument.getText()));
			if (effect && !keyed && !claimed(node) && !reported.has(node.pos)) {
				reported.add(node.pos);
				add('unkeyed-effect', node, `${effect} with no key, outside a claim, reached from ${via}`);
			}
		});
	}
}

// --- one file --------------------------------------------------------------------------------------------------

/** Every finding of one file: `{ file, line, rule, symbol, detail, fix, text }`, in line order. */
export function findingsIn(path, source, rules = rulesFor(path)) {
	if (!rules.length) return [];
	const kind = /\.[cm]?js$/.test(path) ? ts.ScriptKind.JS : ts.ScriptKind.TS;
	const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, kind);
	const lines = source.split('\n');
	const on = new Set(rules);
	const found = [];
	const add = (rule, node, detail, fix = RULES[rule].fix, symbol = symbolOf(node)) => {
		if (!on.has(rule)) return;
		const line = lineOf(node);
		found.push({ file: path, line, rule, symbol, detail, fix, text: lines[line - 1].trim() });
	};
	const functions = functionsOf(file);
	const timers = timersOf(file, numericConstants(file), functions);
	walk(file, (node) => {
		const timer = timers.get(node);
		// Each BullMQ scheduler is filed under its job name, so one method registering many lists each.
		const job = timer && calleeName(node) === 'upsertJobScheduler' && node.arguments[0];
		if (timer)
			add(
				'timer',
				node,
				timer,
				undefined,
				job ? `${symbolOf(node)}:${ts.isStringLiteralLike(job) ? job.text : job.getText()}` : undefined,
			);
		if (ts.isCallExpression(node) && DISK.has(calleeName(node))) add('disk', node, `${calleeName(node)}()`);
		const text = ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node) ? node.text : null;
		const host =
			text !== null
				? HOSTS.find((candidate) => candidate.test.test(text))
				: ts.isNumericLiteral(node)
					? PORTS.get(Number(node.text))
					: undefined;
		if (host) add('host', node, `${host.what}: ${firstLine(node).slice(0, 80)}`, host.fix);
	});
	hooks(file, add);
	moduleState(file, add);
	walk(file, (node) => {
		if (ts.isClassLike(node)) classState(node, add);
	});
	rateLimits(file, add);
	startupTasks(file, add);
	effects(file, add, timers, functions);
	return found.sort((a, b) => a.line - b.line || a.rule.localeCompare(b.rule));
}

// --- the repository, the allowlist and the report --------------------------------------------------------------

/** Tracked and new (not ignored) files in scope, read from `root`. */
export function scan(root = ROOT) {
	const listed = spawnSync(
		'git',
		['ls-files', '-z', '-co', '--exclude-standard', '--', 'apps/api/src', 'apps/storefront/src', 'packages'],
		{ cwd: root, encoding: 'utf8' },
	);
	if (listed.status !== 0) throw new Error(listed.stderr || 'git ls-files failed');
	return [...new Set(listed.stdout.split('\0'))]
		.filter((path) => path && rulesFor(path).length)
		.sort()
		.flatMap((path) => {
			let source;
			try {
				source = readFileSync(join(root, path), 'utf8');
			} catch {
				// Tracked but deleted in the working tree: nothing to read.
				return [];
			}
			return findingsIn(path, source);
		});
}

const keyOf = (item) => `${item.file}\u0000${item.rule}\u0000${item.symbol}`;

/** Each finding with the allowlist entry it matches (or null), and the entries nothing matches any more. */
export function compare(findings, entries) {
	const left = new Map();
	for (const entry of entries) left.set(keyOf(entry), [...(left.get(keyOf(entry)) ?? []), entry]);
	const matched = findings.map((finding) => ({ finding, entry: left.get(keyOf(finding))?.shift() ?? null }));
	return { matched, stale: [...left.values()].flat() };
}

/** new: not allowlisted; moving: a builder is fixing it; kept: allowed to stay, with its reason. */
export const statusOf = ({ entry }) => (!entry ? 'new' : entry.mover ? 'moving' : 'kept');

const ncopyIds = (entry) => [entry?.ncopy ?? []].flat();
const fixOf = ({ finding, entry }) => entry?.fix ?? finding.fix;
const cell = (text) => String(text).replaceAll('|', '\\|').replaceAll('\n', ' ');

function counts(matched) {
	const by = { new: 0, moving: 0, kept: 0 };
	for (const item of matched) by[statusOf(item)] += 1;
	return by;
}

/** One printed line per finding. */
export function line(item) {
	const { finding, entry } = item;
	const status = statusOf(item);
	const owner = entry ? ` (${[entry.mover, ...ncopyIds(entry)].filter(Boolean).join(', ') || 'kept'})` : '';
	return `  ${status.padEnd(6)} ${finding.file}:${finding.line} [${finding.rule}] ${finding.symbol}: ${finding.detail} → ${fixOf(item)}${owner}`;
}

/** The markdown report: totals, per rule, per builder, NCOPY §1 coverage, then every finding. */
export function renderReport({ matched, stale }, ncopy, now) {
	const total = counts(matched);
	const out = [
		'# Single-copy check report',
		'',
		`Written by \`pnpm report:single-copy\` (\`scripts/check-single-copy.mjs\`) at ${now.toISOString()}. Rules: ` +
			'NCOPY-DESIGN.md §3.1; fix ids: §2.3 (P7, P8: §2.1 principles). Allowlist: `scripts/single-copy-allowlist.json`.',
		'',
		'| | Count |',
		'| --- | --- |',
		`| Findings | ${matched.length} |`,
		`| New (not in the allowlist) | ${total.new} |`,
		`| Being moved (allowlisted with a builder) | ${total.moving} |`,
		`| Kept (allowlisted with a reason) | ${total.kept} |`,
		`| Allowlist entries that match nothing | ${stale.length} |`,
		'',
		'## By rule',
		'',
		'| Rule | What | Fix | New | Moving | Kept |',
		'| --- | --- | --- | --- | --- | --- |',
	];
	for (const [rule, { title, fix }] of Object.entries(RULES)) {
		const by = counts(matched.filter((item) => item.finding.rule === rule));
		out.push(`| ${rule} | ${title} | ${fix} | ${by.new} | ${by.moving} | ${by.kept} |`);
	}
	out.push('', '## By builder', '', '| Builder | Findings |', '| --- | --- |');
	const movers = new Map();
	for (const item of matched.filter((one) => statusOf(one) === 'moving')) {
		movers.set(item.entry.mover, (movers.get(item.entry.mover) ?? 0) + 1);
	}
	for (const [mover, count] of [...movers].sort()) out.push(`| ${mover} | ${count} |`);
	out.push(
		'',
		'## NCOPY-DESIGN §1 coverage',
		'',
		'Every problem of §1.1–1.3: where the check finds it, or why it cannot (not code, or a shape it does not read).',
		'',
		'| Id | Problem | Found at | Or explained |',
		'| --- | --- | --- | --- |',
	);
	for (const [id, { title, explained }] of Object.entries(ncopy)) {
		const at = [
			...new Set(
				matched
					.filter((item) => ncopyIds(item.entry).includes(id))
					.map(({ finding }) => `${finding.file}:${finding.line}`),
			),
		];
		const where = at.length ? at.join('<br>') : '';
		const why = explained ?? (at.length ? '' : '**not seen**: fixed, or explain it in the allowlist');
		out.push(`| ${id} | ${cell(title)} | ${where} | ${cell(why)} |`);
	}
	out.push('', '## Findings', '');
	for (const [rule, { title }] of Object.entries(RULES)) {
		const items = matched.filter((item) => item.finding.rule === rule);
		if (!items.length) continue;
		out.push(
			`### ${rule}: ${title}`,
			'',
			'| Status | File:line | Symbol | What | Fix | NCOPY | Builder or reason |',
			'| --- | --- | --- | --- | --- | --- | --- |',
		);
		for (const item of items) {
			const { finding, entry } = item;
			const who = entry?.mover ?? entry?.reason ?? '';
			out.push(
				`| ${statusOf(item)} | \`${finding.file}:${finding.line}\` | ${cell(finding.symbol)} | ${cell(finding.detail)} | ` +
					`${fixOf(item)} | ${ncopyIds(entry).join(', ')} | ${cell(who)} |`,
			);
		}
		out.push('');
	}
	if (stale.length) {
		out.push('## Allowlist entries that match nothing', '');
		for (const entry of stale) out.push(`- \`${entry.file}\` [${entry.rule}] ${entry.symbol}`);
		out.push('');
	}
	return `${out.join('\n')}\n`;
}

export function main(argv, root = ROOT, out = console, now = new Date()) {
	const findings = scan(root);
	if (argv.includes('--list')) {
		out.log(JSON.stringify(findings, null, '\t'));
		return 0;
	}
	const allowlist = JSON.parse(readFileSync(join(root, ALLOWLIST), 'utf8'));
	const result = compare(findings, allowlist.entries);
	if (argv.includes('--prune')) {
		for (const entry of result.stale)
			out.log(`no longer in the code: ${entry.file}:${entry.line} [${entry.rule}] ${entry.symbol}`);
		return 0;
	}
	const total = counts(result.matched);
	const summary =
		`${findings.length} findings: ${total.new} new, ${total.moving} being moved, ${total.kept} kept` +
		(result.stale.length ? `; ${result.stale.length} allowlist entries match nothing (--prune lists them)` : '');
	if (argv.includes('--strict')) {
		const fresh = result.matched.filter((item) => statusOf(item) === 'new');
		if (fresh.length) {
			out.error(
				'Single-copy shapes (NCOPY-DESIGN §3.1): this code is only right while one copy runs. Use the cluster ' +
					'helpers (apps/api/src/infra/cluster), or allowlist the case with its reason.',
			);
			for (const item of fresh) out.error(line(item));
			return 1;
		}
		out.log(`check-single-copy: OK (${summary})`);
		return 0;
	}
	const report = join(root, REPORT);
	mkdirSync(dirname(report), { recursive: true });
	writeFileSync(report, renderReport(result, allowlist.ncopy, now));
	out.log(`check-single-copy (report mode): ${summary}. Written to ${REPORT}.`);
	for (const item of result.matched) out.log(line(item));
	return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	process.exitCode = main(process.argv.slice(2));
}
