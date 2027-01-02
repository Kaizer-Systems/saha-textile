/**
 * The API, the core and the store read together, as the checks of `scripts/` that follow calls need them: every call
 * written here with the functions it can run, a port's method leading to the store that implements it. The Release
 * Console's own API is a code of its own, read the same way. It reads the code only, nothing runs.
 */
import { existsSync, readdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const ts = createRequire(join(ROOT, 'package.json'))('typescript');

export const API = 'apps/api/src';
export const CORE = 'packages/core-domain/src';
export const STORE = 'packages/adapters-db-mongo/src';

export const READS = new Set(
	'find findOne findById countDocuments estimatedDocumentCount distinct aggregate exists'.split(' '),
);
export const WRITES = new Set(
	`create insertMany insertOne bulkWrite bulkSave updateOne updateMany replaceOne findOneAndUpdate findByIdAndUpdate
	findOneAndReplace findOneAndDelete findByIdAndDelete deleteOne deleteMany`.split(/\s+/),
);

/** What the Release Console's database is told to change; a table that is made is no save. */
const CHANGES = /(^|;)\s*(INSERT|UPDATE|DELETE|REPLACE)\b/i;
/** What a name stands for: what it was given where it was written. */
const givenTo = (node, symbolAt) => {
	const named = ts.isPropertyAccessExpression(node) ? node.name : node;
	return ts.isIdentifier(named) ? (symbolAt(named)?.declarations ?? []).map((one) => one.initializer) : [];
};
/** An SQL text, written there or kept under a name, a part of it put in by its name too. */
const sqlOf = (node, symbolAt) => {
	if (!node) return '';
	if (ts.isStringLiteralLike(node)) return node.text;
	if (ts.isTemplateExpression(node))
		return node.templateSpans.reduce(
			(text, { expression, literal }) => text + sqlOf(expression, symbolAt) + literal.text,
			node.head.text,
		);
	return givenTo(node, symbolAt)
		.map((one) => sqlOf(one, symbolAt))
		.join(';');
};
/** The SQL of a prepared statement, prepared there or kept under a name. */
const preparedSql = (node, symbolAt) => {
	if (!node) return '';
	if (ts.isCallExpression(node))
		return ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'prepare'
			? sqlOf(node.arguments[0], symbolAt)
			: '';
	return givenTo(node, symbolAt)
		.map((one) => preparedSql(one, symbolAt))
		.join(';');
};

/** Whether a name stands for a model or a collection of the database: by what it is called, or by its type. */
const isOfTheDatabase = (name, checker) =>
	/(model|collection)\b/i.test(name.getText()) ||
	['Model', 'Collection'].includes(checker.getTypeAtLocation(name).symbol?.name);

/**
 * A code read together: its folders, whose compiler settings it has, which of its calls is a query of its database
 * (`reads` or `writes`, null for any other call), and which puts all that is saved in it into one step.
 */
export const SHOP = {
	folders: [API, CORE, STORE],
	settings: 'apps/api/tsconfig.json',
	queryOf(call, { fileOf, checker }) {
		if (!fileOf(call).startsWith(`${STORE}/`) || !ts.isPropertyAccessExpression(call.expression)) return null;
		const method = call.expression.name.text;
		const kind = WRITES.has(method) ? 'writes' : READS.has(method) ? 'reads' : null;
		return kind && isOfTheDatabase(call.expression.expression, checker) ? kind : null;
	},
	isStep: (call) => ts.isPropertyAccessExpression(call.expression) && call.expression.name.text === 'withTransaction',
};
export const CONSOLE = {
	folders: ['apps/release-console-api/src'],
	settings: 'apps/release-console-api/tsconfig.json',
	queryOf(call, { symbolAt }) {
		if (!ts.isPropertyAccessExpression(call.expression)) return null;
		const { name, expression: on } = call.expression;
		if (name.text === 'exec') return CHANGES.test(sqlOf(call.arguments[0], symbolAt)) ? 'writes' : null;
		if (!['run', 'get', 'all'].includes(name.text)) return null;
		return CHANGES.test(preparedSql(on, symbolAt)) ? 'writes' : null;
	},
	isStep: (_call, found) =>
		found.some((fn) => !ts.isParameter(fn) && ['oneStep', 'ConsoleStore.step'].includes(placeOf(fn))),
};

export const isFunction = (node) => ts.isFunctionLike(node) && Boolean(node.body);
export const each = (node, visit) => {
	visit(node);
	ts.forEachChild(node, (child) => each(child, visit));
};

/** Every `.ts` file below a folder, tests left out. */
export function filesBelow(root, dir) {
	if (!existsSync(join(root, dir))) return [];
	return readdirSync(join(root, dir))
		.sort()
		.flatMap((name) => {
			const path = `${dir}/${name}`;
			if (statSync(join(root, path)).isDirectory()) return filesBelow(root, path);
			return name.endsWith('.ts') && !/\.(test|spec|fixture|d)\.ts$/.test(name) ? [path] : [];
		});
}

/** The folders of a code read together, with its own settings and every package read from its source. */
function programFor(root, { folders, settings }) {
	const config = ts.getParsedCommandLineOfConfigFile(
		join(root, settings),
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
		folders.flatMap((dir) => filesBelow(root, dir)).map((file) => join(root, file)),
		{ ...options, noEmit: true, skipLibCheck: true, composite: false, incremental: false, paths },
	);
}

/** `Class.method`, `Class.method` for a function inside it, or a plain function's own name. */
export function placeOf(node) {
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

/** What the code calls: see the top of this file. */
export function readCode(root = ROOT, code = SHOP) {
	const program = programFor(root, code);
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

	/** The functions an argument hands on: written there, named, bound, or the caller's own parameter. */
	const handedIn = (argument) => {
		if (!argument) return [];
		if (isFunction(argument)) return [argument];
		if (ts.isCallExpression(argument) && argument.expression.getText().endsWith('.bind'))
			return handedIn(argument.expression.expression);
		if (!ts.isIdentifier(argument) && !ts.isPropertyAccessExpression(argument)) return [];
		const symbol = symbolAt(ts.isIdentifier(argument) ? argument : argument.name);
		return (symbol?.declarations ?? []).flatMap((d) => (ts.isParameter(d) ? [d] : [functionIn(d)].filter(Boolean)));
	};

	return {
		program,
		checker,
		ours,
		fileOf,
		lineOf,
		symbolAt,
		calls,
		targets,
		callers,
		functionIn,
		handedIn,
		queryOf: (call) => code.queryOf(call, { fileOf, symbolAt, checker }),
		isStep: (call) => code.isStep(call, targets.get(call)),
	};
}
