/**
 * The API, the core and the store read together, as the checks of `scripts/` that follow calls need them: every call
 * written here with the functions it can run, a port's method leading to the store that implements it. It reads the code
 * only, nothing runs.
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
export function readCode(root = ROOT) {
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

	/** Whether a name stands for a model or a collection of the database: by what it is called, or by its type. */
	const isOfTheDatabase = (name) =>
		/(model|collection)\b/i.test(name.getText()) ||
		['Model', 'Collection'].includes(checker.getTypeAtLocation(name).symbol?.name);
	/** The store's own query a call makes, `reads` or `writes`; null for any other call. */
	const queryOf = (call) => {
		if (!fileOf(call).startsWith(`${STORE}/`) || !ts.isPropertyAccessExpression(call.expression)) return null;
		const method = call.expression.name.text;
		const kind = WRITES.has(method) ? 'writes' : READS.has(method) ? 'reads' : null;
		return kind && isOfTheDatabase(call.expression.expression) ? kind : null;
	};
	return { program, checker, ours, fileOf, lineOf, symbolAt, calls, targets, callers, functionIn, handedIn, queryOf };
}
