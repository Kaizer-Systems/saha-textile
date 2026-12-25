#!/usr/bin/env node
/**
 * Every field a database query filters on is a field its model declares.
 *
 * The Mongo connection turns Mongoose's `strictQuery` on (`packages/adapters-db-mongo/src/connection.ts`). A filter on a
 * path the model's schema does not declare is then taken out of the query without a word, so `find({ typo: 1 })` reads
 * every document and `deleteMany({ typo: 1 })` deletes every document. This check reads every query in the Mongo
 * adapter and asks Mongoose itself, with the model's own schema, whether each filter key would be kept:
 *
 *   dropped           a filter key Mongoose takes out: the query matches more than it says
 *   unreadable        a filter the check cannot read to its keys (built somewhere it cannot follow, or a computed key)
 *   unknown-model     a query on a model the check cannot name (a model passed in as a value)
 *   builder           a filter written with the query builder (`.where('path')`, `.or([...])`): not read by this check
 *
 * How a query is read. TypeScript's compiler finds each call of a query method (`find`, `findOne`,
 * `findOneAndUpdate`, `updateOne`, `updateMany`, `deleteOne`, `deleteMany`, `countDocuments`, `distinct`, `exists`,
 * `replaceOne`, `where` and the rest of `METHODS`) whose receiver is a Mongoose model, and follows the filter argument to
 * the object literals it is made of: through variables and the properties assigned to them later, spreads, `? :`,
 * `$or` / `$and` / `$nor` lists, `$elemMatch`, a helper's `return`, and a function's callers when the filter is a
 * parameter. Each key is then cast by Mongoose (`Model.find({ [key]: { $exists: true } }).cast()`) with `strictQuery` on,
 * so nested paths, arrays of subdocuments, Mixed and Map fields, discriminators, `_id` and timestamps are judged exactly
 * as they are at run time.
 *
 * What is never dropped, and so never listed:
 *   - a path of a schema that sets `strictQuery: false` itself. A list or part with a schema of its own must say it too:
 *     Mongoose casts `lines.sku` with the lines' schema, whatever the model's says;
 *   - a query that says so where it is written: `.setOptions({ strictQuery: false })` or `{ strictQuery: false }` in its
 *     options (a deliberate free-form path);
 *   - an aggregation's `$match` (Mongoose sends a pipeline as written) and a `bulkWrite` filter (cast with the schema's
 *     own setting, never the connection's). The check's test pins both facts, so a Mongoose release that changes them
 *     fails there.
 *
 *   pnpm check:query-fields                       exits 1 on any finding the allowlist does not hold (in `pnpm lint`)
 *   node scripts/check-query-fields.mjs --list    every finding and every allowlisted one, as JSON
 *   node scripts/check-query-fields.mjs --sites   every query read: file, line, model, method and the keys cast
 *   node scripts/check-query-fields.mjs --writes  report only: fields a write names that a strict schema does not
 *                                                 declare (Mongoose leaves them out of the saved document), and fields
 *                                                 a model's document type names that its schema does not declare
 *   node scripts/check-query-fields.mjs --prune   allowlist entries nothing matches any more
 *
 * Files read: tracked and new (not ignored) `.ts` files under `packages/adapters-db-mongo/src` and
 * `packages/adapters-db-mongo/scripts` (no other workspace holds a model), tests left out. The models are loaded from
 * source (through the adapter's own `tsx`), so the adapter's dependencies must be built first: the `pnpm` script does
 * that through Turborepo's cache.
 *
 * A finding that cannot be fixed in code is listed in `scripts/query-fields-allowlist.json` with its file, the function
 * it is in, the model, the rule, the key (for `dropped`) and the reason it may stay. One entry holds one finding.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ts = createRequire(join(ROOT, 'package.json'))('typescript');
const K = ts.SyntaxKind;

export const PACKAGE = 'packages/adapters-db-mongo';
export const ALLOWLIST = 'scripts/query-fields-allowlist.json';
export const RULES = {
	dropped: 'A filter key the schema does not declare (Mongoose drops it)',
	unreadable: 'A filter the check cannot read',
	'unknown-model': 'A query on a model the check cannot name',
	builder: 'A filter written with the query builder',
};

/** Query methods by name: where the filter, the update and the options sit in the arguments. */
export const METHODS = {
	find: { filter: 0, options: 2 },
	findOne: { filter: 0, options: 2 },
	findOneAndUpdate: { filter: 0, update: 1, options: 2 },
	findOneAndDelete: { filter: 0, options: 1 },
	findOneAndReplace: { filter: 0, options: 2 },
	findByIdAndUpdate: { update: 1, options: 2 },
	updateOne: { filter: 0, update: 1, options: 2 },
	updateMany: { filter: 0, update: 1, options: 2 },
	replaceOne: { filter: 0, options: 2 },
	deleteOne: { filter: 0, options: 1 },
	deleteMany: { filter: 0, options: 1 },
	countDocuments: { filter: 0, options: 1 },
	distinct: { filter: 1, options: 2 },
	exists: { filter: 0 },
	where: { filter: 0 },
};
/** Query-builder methods that add to a filter; on a query they are not read (rule `builder`). */
const BUILDER = new Set([
	'where',
	'or',
	'nor',
	'and',
	'equals',
	'gt',
	'gte',
	'lt',
	'lte',
	'ne',
	'in',
	'nin',
	'all',
	'regex',
	'size',
	'mod',
	'elemMatch',
	'merge',
	'setQuery',
	'find',
	'findOne',
	'countDocuments',
	'deleteOne',
	'deleteMany',
	'updateOne',
	'updateMany',
	'findOneAndUpdate',
	'findOneAndDelete',
	'findOneAndReplace',
	'replaceOne',
	'distinct',
]);
const LOGICAL = new Set(['$or', '$and', '$nor']);
const UPDATE_OPERATORS = new Set([
	'$set',
	'$setOnInsert',
	'$unset',
	'$inc',
	'$mul',
	'$min',
	'$max',
	'$push',
	'$addToSet',
	'$pull',
	'$pullAll',
	'$pop',
	'$rename',
	'$currentDate',
]);
/**
 * Lists of `{ model, path }` a query walks, asking each model for its own path (`owner.model.countDocuments({ [owner.path]: id })`).
 * Such a query cannot be read where it is written, so each entry of the list is cast instead, and the query's own
 * `unknown-model` finding (at `site`) is answered by that.
 */
export const REGISTRIES = [
	{
		file: `${PACKAGE}/src/repositories/media-owner-registry.ts`,
		name: 'MEDIA_OWNER_REGISTRY',
		method: 'countDocuments',
		site: {
			file: `${PACKAGE}/src/repositories/media.repository.ts`,
			symbol: 'MongoMediaAssetRepository.countReferences',
		},
	},
];
const SKIP = [/\.(spec|test)\.[cm]?ts$/, /\.d\.[cm]?ts$/];
const SCOPE = [`${PACKAGE}/src/`, `${PACKAGE}/scripts/`];
const MAX_DEPTH = 12;
const MAX_ENUMERATED_KEYS = 60;
/** How many callers deep a model taken as a parameter is followed, and how many chains of callers are read for one query. */
const MAX_CALLERS = 3;
const MAX_CONTEXTS = 400;
/** A part of a computed key that can be any string (a locale): read only as a whole segment of a longer path. */
const OPEN = '\u0000';
/** What stands for an open part when Mongoose is asked about the path. */
const ANY_SEGMENT = 'zz9';
const LIST_WALKS = new Set(['map', 'flatMap', 'forEach', 'filter', 'some', 'every', 'find']);

/* ------------------------------------------------------------------------------------------------ the models */

/**
 * Every Mongoose model the adapter's model files export, loaded from source. `byBinding` is keyed by
 * `<absolute file>#<export name>`, so the name a query uses is matched to the model it was declared as.
 */
export function loadModels(root = ROOT, registries = REGISTRIES) {
	const lists = [];
	const packageRoot = join(root, PACKAGE);
	const requireFromPackage = createRequire(join(packageRoot, 'package.json'));
	let unregister;
	try {
		unregister = requireFromPackage('tsx/cjs/api').register();
	} catch (error) {
		throw new Error(`cannot load tsx from ${PACKAGE} (run pnpm install): ${error.message}`);
	}
	const mongoose = requireFromPackage('mongoose');
	const byBinding = new Map();
	const listed = spawnSync('git', ['ls-files', '-co', '--exclude-standard', '--', `${PACKAGE}/src/models`], {
		cwd: root,
		encoding: 'utf8',
		maxBuffer: 64 * 1024 * 1024,
	});
	if (listed.status !== 0) throw new Error(listed.stderr || 'git ls-files failed');
	const files = listed.stdout
		.split('\n')
		.filter((path) => path.endsWith('.ts') && !SKIP.some((rule) => rule.test(path)))
		.filter((path) => existsSync(join(root, path)));
	try {
		for (const path of files) {
			const absolute = join(root, path);
			let exported;
			try {
				exported = requireFromPackage(absolute);
			} catch (error) {
				throw new Error(
					`cannot load ${path}: ${error.message}\n(the adapter's dependencies must be built: pnpm turbo run build --filter='${'@saha-textile/adapters-db-mongo'}^...')`,
				);
			}
			for (const [name, value] of Object.entries(exported))
				if (isModel(value)) byBinding.set(`${absolute}#${name}`, value);
		}
		for (const registry of registries) {
			const list = requireFromPackage(join(root, registry.file))[registry.name];
			if (!Array.isArray(list)) throw new Error(`${registry.file} does not export the list ${registry.name}`);
			lists.push({ ...registry, entries: list });
		}
	} finally {
		unregister?.();
	}
	return { mongoose, byBinding, lists, resolve: (file, name) => byBinding.get(`${file}#${name}`) ?? null };
}

const isModel = (value) => typeof value === 'function' && !!value.schema && typeof value.modelName === 'string';

/**
 * What Mongoose does with one filter key on one model while the connection's `strictQuery` is on: `true` when the key
 * is taken out of the query. `within` is the array path a key sits under inside `$elemMatch`.
 */
export function isDropped(mongoose, model, key, within = null) {
	const before = mongoose.get('strictQuery');
	mongoose.set('strictQuery', true);
	try {
		const probe = within
			? { [within]: { $elemMatch: { [key]: { $exists: true } } } }
			: { [key]: { $exists: true } };
		const query = model.find(probe);
		query.cast();
		const kept = query.getFilter();
		if (!within) return !(key in kept);
		return !(kept[within]?.$elemMatch && key in kept[within].$elemMatch);
	} catch {
		// A cast error means Mongoose knows the path and refused the probe's value: the key is declared.
		return false;
	} finally {
		mongoose.set('strictQuery', before);
	}
}

/** The entries of each `REGISTRIES` list whose path its model's schema does not declare, as `dropped` findings. */
export function registryFindings(models, root = ROOT) {
	const findings = [];
	for (const list of models.lists ?? []) {
		const lines = readFileSync(join(root, list.file), 'utf8').split('\n');
		for (const entry of list.entries) {
			if (!isModel(entry.model) || typeof entry.path !== 'string')
				throw new Error(`${list.file}: every entry of ${list.name} needs a model and a path`);
			if (!strictQueryApplies(entry.model) || !isDropped(models.mongoose, entry.model, entry.path)) continue;
			const at = lines.findIndex((line) => line.includes(`'${entry.path}'`) || line.includes(`"${entry.path}"`));
			findings.push({
				rule: 'dropped',
				file: list.file,
				line: at + 1,
				symbol: list.name,
				model: entry.model.modelName,
				method: list.method,
				key: entry.path,
				detail: `${entry.model.modelName}.${list.method}: the schema does not declare "${entry.path}", so this entry's filter is dropped`,
			});
		}
	}
	return findings;
}

/**
 * Whether any part of a filter on this model is cast with the connection's `strictQuery`. Mongoose casts a path that goes
 * into a sub-schema (`lines.sku`, an `$elemMatch` on `lines`) with that schema's own setting, never the model's, so a
 * model that says `strictQuery: false` still drops an undeclared field of a line whose schema does not say it too.
 */
export const strictQueryApplies = (model) => followsConnection(model.schema);
const followsConnection = (schema) =>
	schema._userProvidedOptions?.strictQuery !== false ||
	schema.childSchemas.some((child) => followsConnection(child.schema));

/** Whether an update or a new document on this model loses fields its schema does not declare. */
const strictWrites = (model) => model.schema.options.strict !== false;

function isWriteDropped(model, key) {
	const head = key.split('.')[0];
	if (head.startsWith('$')) return false;
	const schema = model.schema;
	if (schema.path(key) || schema.nested[key] || schema.path(head) || schema.nested[head]) {
		const type = schema.pathType(key);
		return type === 'adhocOrUndefined' && !mixedAbove(schema, key);
	}
	return true;
}

function mixedAbove(schema, key) {
	const parts = key.split('.');
	for (let length = parts.length - 1; length > 0; length--) {
		const type = schema.path(parts.slice(0, length).join('.'));
		if (type) return type.instance === 'Mixed' || type.instance === 'Map' || type.instance === 'Array';
	}
	return false;
}

/* ------------------------------------------------------------------------------------------------ the sources */

/** The files in scope: tracked and new, not ignored. */
export function sourceFiles(root = ROOT) {
	const listed = spawnSync('git', ['ls-files', '-co', '--exclude-standard', '--', ...SCOPE], {
		cwd: root,
		encoding: 'utf8',
		maxBuffer: 64 * 1024 * 1024,
	});
	if (listed.status !== 0) throw new Error(listed.stderr || 'git ls-files failed');
	return listed.stdout
		.split('\n')
		.filter((path) => path.endsWith('.ts') && !SKIP.some((rule) => rule.test(path)))
		.filter((path) => existsSync(join(root, path)))
		.sort();
}

/** A TypeScript program over `files` (absolute paths), with `overlay` (path to text) read before the disk. */
export function programFor(files, root = ROOT, overlay = new Map()) {
	const configPath = join(root, PACKAGE, 'tsconfig.json');
	const config = ts.readConfigFile(configPath, ts.sys.readFile);
	const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, dirname(configPath));
	const options = {
		...parsed.options,
		noEmit: true,
		rootDir: undefined,
		outDir: undefined,
		skipLibCheck: true,
		incremental: false,
		composite: false,
		tsBuildInfoFile: undefined,
	};
	const overlayFolders = new Set([...overlay.keys()].map((path) => dirname(path)));
	const host = ts.createCompilerHost(options, true);
	const readFile = host.readFile.bind(host);
	const fileExists = host.fileExists.bind(host);
	const getSourceFile = host.getSourceFile.bind(host);
	host.readFile = (path) => (overlay.has(path) ? overlay.get(path) : readFile(path));
	host.fileExists = (path) => overlay.has(path) || fileExists(path);
	const directoryExists = host.directoryExists?.bind(host);
	host.directoryExists = (path) => overlayFolders.has(path) || (directoryExists ? directoryExists(path) : true);
	host.getSourceFile = (path, languageVersion, ...rest) =>
		overlay.has(path)
			? ts.createSourceFile(path, overlay.get(path), languageVersion, true)
			: getSourceFile(path, languageVersion, ...rest);
	return ts.createProgram({ rootNames: files, options, host });
}

const unwrap = (node) => {
	let current = node;
	while (
		current &&
		(ts.isParenthesizedExpression(current) ||
			ts.isAsExpression(current) ||
			ts.isNonNullExpression(current) ||
			ts.isSatisfiesExpression(current) ||
			ts.isTypeAssertionExpression(current) ||
			ts.isAwaitExpression(current))
	)
		current = current.expression;
	return current;
};

const isFunctionLike = (node) =>
	ts.isFunctionDeclaration(node) ||
	ts.isMethodDeclaration(node) ||
	ts.isArrowFunction(node) ||
	ts.isFunctionExpression(node) ||
	ts.isConstructorDeclaration(node) ||
	ts.isGetAccessorDeclaration(node) ||
	ts.isSetAccessorDeclaration(node);

function enclosingFunction(node) {
	let current = node.parent;
	while (current && !isFunctionLike(current) && !ts.isSourceFile(current)) current = current.parent;
	return current;
}

/** `Class.method`, a function's or a variable's name: where a query is, for the allowlist (never a line number). */
export function symbolOf(node) {
	const names = [];
	let current = node.parent;
	while (current && !ts.isSourceFile(current)) {
		if (
			(ts.isMethodDeclaration(current) ||
				ts.isFunctionDeclaration(current) ||
				ts.isClassDeclaration(current) ||
				ts.isGetAccessorDeclaration(current) ||
				ts.isPropertyDeclaration(current)) &&
			current.name
		)
			names.unshift(current.name.getText());
		else if (ts.isConstructorDeclaration(current)) names.unshift('constructor');
		else if (ts.isVariableDeclaration(current) && ts.isIdentifier(current.name) && isTopLevel(current))
			names.unshift(current.name.text);
		current = current.parent;
	}
	return names.join('.') || '(module)';
}

const isTopLevel = (declaration) => {
	const statement = declaration.parent?.parent;
	return !!statement && ts.isVariableStatement(statement) && ts.isSourceFile(statement.parent);
};

/**
 * Reads the queries of a program. `models.resolve(file, name)` gives the Mongoose model declared as `name` in `file`.
 * Returns `{ findings, sites }`: `sites` counts the queries read, `findings` are the rules' cases.
 */
export function analyse(program, files, models, root = ROOT) {
	const checker = program.getTypeChecker();
	const inScope = new Set(files);
	const findings = [];
	const writes = [];
	const siteLog = [];
	let writesRead = 0;
	const writesUnread = [];
	let sites = 0;
	let keysRead = 0;
	let callIndex = null;
	/**
	 * The calls a parameter is read through while one query is judged for one caller: function to its call. A shared
	 * helper that takes both the model and a field name is judged caller by caller, so one caller's field is never held
	 * against another caller's model. Empty: a parameter is everything any caller passes.
	 */
	let context = new Map();
	let throughParameter = null;
	const callsIn = (callable) => (context.has(callable) ? [context.get(callable)] : callsOf(callable));

	const rel = (file) => relative(root, file).split(sep).join('/');
	const lineOf = (node) => node.getSourceFile().getLineAndCharacterOfPosition(node.getStart()).line + 1;
	const has = (type, name) => !!type.getProperty(name);
	const anyOf = (type, test) => (type.isUnion() ? type.types.some(test) : test(type));
	const isModelType = (type) =>
		anyOf(type, (one) => has(one, 'findOneAndUpdate') && has(one, 'modelName') && has(one, 'discriminator'));
	const isQueryType = (type) =>
		anyOf(type, (one) => has(one, 'getFilter') && has(one, 'lean') && has(one, 'exec') && has(one, 'setOptions'));

	const symbolAt = (node) => {
		let symbol = checker.getSymbolAtLocation(node);
		if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
		return symbol ?? null;
	};

	/** The models an expression names: `[model]`, or `null` when one of them cannot be named. */
	function modelsOf(expression, depth = 0) {
		const node = unwrap(expression);
		if (!node || depth > MAX_DEPTH) return null;
		if (ts.isConditionalExpression(node)) {
			const yes = modelsOf(node.whenTrue, depth + 1);
			const no = modelsOf(node.whenFalse, depth + 1);
			return yes && no ? [...yes, ...no] : null;
		}
		if (ts.isBinaryExpression(node) && node.operatorToken.kind === K.QuestionQuestionToken) {
			// `models.X ?? model('X', schema)`: the declaration itself; the name is resolved by the caller.
			return null;
		}
		if (!ts.isIdentifier(node) && !ts.isPropertyAccessExpression(node)) return null;
		const symbol = symbolAt(node);
		if (!symbol?.declarations?.length) return null;
		const found = [];
		for (const declaration of symbol.declarations) {
			const file = declaration.getSourceFile().fileName;
			if (ts.isVariableDeclaration(declaration) && ts.isIdentifier(declaration.name)) {
				const model = models.resolve(file, declaration.name.text);
				if (model) {
					found.push(model);
					continue;
				}
			}
			const initializer =
				(ts.isVariableDeclaration(declaration) ||
					ts.isPropertyDeclaration(declaration) ||
					ts.isPropertyAssignment(declaration)) &&
				declaration.initializer;
			const inner = initializer
				? modelsOf(initializer, depth + 1)
				: ts.isShorthandPropertyAssignment(declaration)
					? modelsOf(
							checker.getShorthandAssignmentValueSymbol(declaration)?.valueDeclaration?.name,
							depth + 1,
						)
					: ts.isParameter(declaration)
						? modelsPassed(declaration, depth + 1)
						: null;
			if (!inner) return null;
			found.push(...inner);
		}
		return found.length ? [...new Set(found)] : null;
	}

	/** A model taken as a parameter (a shared helper, a repository built for one of several models): what each caller passes. */
	function modelsPassed(parameter, depth) {
		if (!inScope.has(parameter.getSourceFile().fileName)) return null;
		const callable = parameter.parent;
		const index = callable.parameters.indexOf(parameter);
		const calls = callsIn(callable);
		if (!calls.length) return null;
		throughParameter ??= callable;
		const found = [];
		for (const call of calls) {
			const passed = call.arguments?.[index] ?? parameter.initializer;
			const inner = passed ? modelsOf(passed, depth) : null;
			if (!inner) return null;
			found.push(...inner);
		}
		return found;
	}

	/** Every call of each function, method or arrow in scope: declaration node to its call expressions. */
	function callsOf(declaration) {
		if (!callIndex) {
			callIndex = new Map();
			const visit = (node) => {
				if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
					const target = declarationOf(node.expression);
					if (target) callIndex.set(target, [...(callIndex.get(target) ?? []), node]);
				}
				ts.forEachChild(node, visit);
			};
			for (const file of files) {
				const source = program.getSourceFile(file);
				if (source) visit(source);
			}
		}
		return callIndex.get(declaration) ?? [];
	}

	/** The function a callee names, when it is written in the files read. */
	function declarationOf(callee) {
		const symbol = symbolAt(unwrap(callee));
		for (const declaration of symbol?.declarations ?? []) {
			if (!inScope.has(declaration.getSourceFile().fileName)) continue;
			if (isFunctionLike(declaration)) return declaration;
			if (ts.isClassDeclaration(declaration))
				return declaration.members.find((member) => ts.isConstructorDeclaration(member)) ?? null;
			const initializer =
				(ts.isVariableDeclaration(declaration) ||
					ts.isPropertyDeclaration(declaration) ||
					ts.isPropertyAssignment(declaration)) &&
				declaration.initializer &&
				unwrap(declaration.initializer);
			if (initializer && isFunctionLike(initializer)) return initializer;
		}
		return null;
	}

	/** A property name, or the names a computed one can be; `null` when it cannot be told. */
	function namesOf(name) {
		if (ts.isIdentifier(name) || ts.isStringLiteralLike(name) || ts.isNumericLiteral(name)) return [name.text];
		if (ts.isPrivateIdentifier(name)) return [name.text];
		if (!ts.isComputedPropertyName(name)) return null;
		const values = valuesOf(name.expression, 0);
		// An open part is read only as a whole segment of a longer path (`text.alt.${locale}`), never as the whole key.
		return values && values.every(wholeSegments) ? values : null;
	}

	const wholeSegments = (value) =>
		!value.includes(OPEN) ||
		(value !== OPEN && value.split('.').every((part) => part === OPEN || !part.includes(OPEN)));

	/**
	 * The strings an expression can be: a literal, a union of literals, a template of them, a loop's or a callback's
	 * variable over a list of them, a parameter with what each caller passes. A part that can be any string is `OPEN`.
	 * `null` when nothing can be told.
	 */
	function valuesOf(expression, depth) {
		const node = unwrap(expression);
		if (!node || depth > MAX_DEPTH) return null;
		if (ts.isStringLiteralLike(node) || ts.isNumericLiteral(node)) return [node.text];
		if (ts.isTemplateExpression(node)) {
			let out = [node.head.text];
			for (const span of node.templateSpans) {
				const parts = valuesOf(span.expression, depth + 1) ?? [OPEN];
				out = out.flatMap((prefix) => parts.map((part) => prefix + part + span.literal.text));
				if (out.length > MAX_ENUMERATED_KEYS) return null;
			}
			return out;
		}
		if (ts.isConditionalExpression(node)) {
			const yes = valuesOf(node.whenTrue, depth + 1);
			const no = valuesOf(node.whenFalse, depth + 1);
			return yes && no ? [...new Set([...yes, ...no])] : null;
		}
		const type = checker.getTypeAtLocation(node);
		const members = type.isUnion() ? type.types : [type];
		if (members.every((member) => member.isStringLiteral() || member.isNumberLiteral()))
			return members.length <= MAX_ENUMERATED_KEYS ? members.map((member) => String(member.value)) : null;
		if (type.flags & ts.TypeFlags.NumberLike) return ['0'];
		if (ts.isIdentifier(node)) {
			const declaration = symbolAt(node)?.declarations?.[0];
			if (declaration && inScope.has(declaration.getSourceFile().fileName)) {
				if (ts.isVariableDeclaration(declaration)) {
					const loop = declaration.parent?.parent;
					if (loop && ts.isForOfStatement(loop)) return elementsOf(loop.expression, depth + 1);
					if (declaration.initializer && isConst(declaration))
						return valuesOf(declaration.initializer, depth + 1);
				}
				if (ts.isParameter(declaration)) {
					const list = listOfCallback(declaration);
					if (list) return elementsOf(list, depth + 1);
					const callable = declaration.parent;
					const index = callable.parameters.indexOf(declaration);
					const calls = callsIn(callable);
					if (calls.length) {
						const out = [];
						for (const call of calls) {
							const passed = call.arguments?.[index] ?? declaration.initializer;
							const values = passed ? valuesOf(passed, depth + 1) : null;
							if (!values) return type.flags & ts.TypeFlags.StringLike ? [OPEN] : null;
							out.push(...values);
						}
						return [...new Set(out)];
					}
				}
			}
		}
		return type.flags & ts.TypeFlags.StringLike ? [OPEN] : null;
	}

	const isConst = (declaration) => !!(declaration.parent.flags & ts.NodeFlags.Const);

	/** `list.map((item) => …)`: the list a callback's first parameter walks, when the parameter is one. */
	function listOfCallback(parameter) {
		const callback = parameter.parent;
		if (callback.parameters[0] !== parameter) return null;
		const call = callback.parent;
		if (
			!call ||
			!ts.isCallExpression(call) ||
			call.arguments[0] !== callback ||
			!ts.isPropertyAccessExpression(call.expression) ||
			!LIST_WALKS.has(call.expression.name.text)
		)
			return null;
		return call.expression.expression;
	}

	/** The strings a list holds (see `valuesOf`). */
	function elementsOf(expression, depth) {
		const node = unwrap(expression);
		if (!node || depth > MAX_DEPTH) return null;
		if (ts.isArrayLiteralExpression(node)) {
			const out = [];
			for (const element of node.elements) {
				const values = ts.isSpreadElement(element)
					? elementsOf(element.expression, depth + 1)
					: valuesOf(element, depth + 1);
				if (!values) return null;
				out.push(...values);
			}
			return [...new Set(out)];
		}
		if (ts.isConditionalExpression(node)) {
			const yes = elementsOf(node.whenTrue, depth + 1);
			const no = elementsOf(node.whenFalse, depth + 1);
			return yes && no ? [...new Set([...yes, ...no])] : null;
		}
		if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
			const method = node.expression.name.text;
			if (['filter', 'slice', 'sort', 'reverse', 'toSorted'].includes(method))
				return elementsOf(node.expression.expression, depth + 1);
			const callback = node.arguments[0] && unwrap(node.arguments[0]);
			if ((method === 'map' || method === 'flatMap') && callback && isFunctionLike(callback)) {
				const out = [];
				for (const returned of returnsOf(callback)) {
					const values =
						method === 'flatMap' ? elementsOf(returned, depth + 1) : valuesOf(returned, depth + 1);
					if (!values) return null;
					out.push(...values);
				}
				return [...new Set(out)];
			}
		}
		if (ts.isIdentifier(node)) {
			const declaration = symbolAt(node)?.declarations?.[0];
			if (declaration && inScope.has(declaration.getSourceFile().fileName)) {
				if (ts.isVariableDeclaration(declaration) && declaration.initializer && isConst(declaration)) {
					const out = elementsOf(declaration.initializer, depth + 1);
					if (!out) return null;
					for (const pushed of pushesTo(declaration)) {
						const values = valuesOf(pushed, depth + 1);
						if (!values) return null;
						out.push(...values);
					}
					return [...new Set(out)];
				}
				if (ts.isParameter(declaration)) {
					const callable = declaration.parent;
					const index = callable.parameters.indexOf(declaration);
					const calls = callsIn(callable);
					if (calls.length) {
						const out = [];
						for (const call of calls) {
							const passed = call.arguments?.[index] ?? declaration.initializer;
							const values = passed ? elementsOf(passed, depth + 1) : null;
							if (!values) return openList(node);
							out.push(...values);
						}
						return [...new Set(out)];
					}
				}
			}
		}
		return openList(node);
	}

	/** A list of any strings (a request's locales): each element is an open part. */
	function openList(node) {
		const type = checker.getTypeAtLocation(node);
		const element = checker.getIndexTypeOfType(type, ts.IndexKind.Number);
		return element && element.flags & ts.TypeFlags.StringLike ? [OPEN] : null;
	}

	/**
	 * Follows a filter expression to its keys. `sink.keys` gets `{ key, within, node }`, `sink.opaque` gets
	 * `{ node, why }` for each part that cannot be read.
	 */
	function collect(expression, sink, state, within = null) {
		const node = unwrap(expression);
		if (!node) return;
		if (state.depth > MAX_DEPTH) return void sink.opaque.push({ node, why: 'too deep to follow' });
		const mark = `${node.pos}:${node.end}:${node.getSourceFile().fileName}:${within ?? ''}`;
		if (state.seen.has(mark)) return;
		state.seen.add(mark);
		const deeper = { ...state, depth: state.depth + 1 };

		if (ts.isObjectLiteralExpression(node)) {
			for (const property of node.properties) {
				if (ts.isSpreadAssignment(property)) {
					collect(property.expression, sink, deeper, within);
					continue;
				}
				if (ts.isMethodDeclaration(property) || ts.isAccessor(property)) continue;
				const names = namesOf(property.name);
				if (!names) {
					sink.opaque.push({ node: property.name, why: `computed key ${property.name.getText()}` });
					continue;
				}
				const value = ts.isPropertyAssignment(property) ? property.initializer : property.name;
				for (const name of names) keyFound(name, value, property.name, sink, deeper, within);
			}
			return;
		}
		if (ts.isConditionalExpression(node)) {
			collect(node.whenTrue, sink, deeper, within);
			collect(node.whenFalse, sink, deeper, within);
			return;
		}
		if (ts.isBinaryExpression(node)) {
			const operator = node.operatorToken.kind;
			if (operator === K.QuestionQuestionToken || operator === K.BarBarToken) {
				collect(node.left, sink, deeper, within);
				collect(node.right, sink, deeper, within);
				return;
			}
			if (operator === K.AmpersandAmpersandToken) return collect(node.right, sink, deeper, within);
		}
		if (node.kind === K.NullKeyword || (ts.isIdentifier(node) && node.text === 'undefined')) return;
		if (ts.isCallExpression(node)) return fromCall(node, sink, deeper, within);
		if (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node))
			return fromReference(node, sink, deeper, within);
		fromType(node, sink, within);
	}

	/** A key as it is cast: an open part becomes a segment no schema names, so only a free-form field keeps it. */
	const keyOf = (name, within, node) => ({
		key: name.split(OPEN).join(ANY_SEGMENT),
		shown: name.split(OPEN).join('*'),
		open: name.includes(OPEN),
		within,
		node,
	});

	function keyFound(name, value, at, sink, state, within) {
		if (LOGICAL.has(name)) return collectList(value, sink, state, within);
		if (name.startsWith('$')) return;
		sink.keys.push(keyOf(name, within, at));
		// `{ lines: { $elemMatch: { sku } } }`: the keys inside are paths of the array's own elements.
		const inner = value && unwrap(value);
		if (inner && ts.isObjectLiteralExpression(inner) && !within)
			for (const property of inner.properties)
				if (
					ts.isPropertyAssignment(property) &&
					namesOf(property.name)?.[0] === '$elemMatch' &&
					ts.isObjectLiteralExpression(unwrap(property.initializer))
				)
					collect(property.initializer, sink, state, name);
	}

	/** The filters of an `$or` / `$and` / `$nor` list. */
	function collectList(expression, sink, state, within) {
		const node = unwrap(expression);
		if (!node) return;
		if (ts.isArrayLiteralExpression(node)) {
			for (const element of node.elements)
				if (ts.isSpreadElement(element)) collectList(element.expression, sink, state, within);
				else collect(element, sink, state, within);
			return;
		}
		if (ts.isConditionalExpression(node)) {
			collectList(node.whenTrue, sink, state, within);
			collectList(node.whenFalse, sink, state, within);
			return;
		}
		if (
			ts.isCallExpression(node) &&
			ts.isPropertyAccessExpression(node.expression) &&
			['map', 'flatMap', 'filter', 'concat'].includes(node.expression.name.text)
		) {
			const method = node.expression.name.text;
			if (method === 'filter') return collectList(node.expression.expression, sink, state, within);
			if (method === 'concat') {
				collectList(node.expression.expression, sink, state, within);
				for (const argument of node.arguments) collectList(argument, sink, state, within);
				return;
			}
			const callback = node.arguments[0] && unwrap(node.arguments[0]);
			if (callback && isFunctionLike(callback)) {
				for (const returned of returnsOf(callback))
					if (method === 'flatMap') collectList(returned, sink, state, within);
					else collect(returned, sink, state, within);
				return;
			}
		}
		if (ts.isIdentifier(node)) {
			const declaration = symbolAt(node)?.declarations?.[0];
			if (declaration && ts.isVariableDeclaration(declaration) && declaration.initializer) {
				collectList(declaration.initializer, sink, state, within);
				for (const pushed of pushesTo(declaration)) collect(pushed, sink, state, within);
				return;
			}
		}
		sink.opaque.push({ node, why: 'a list of filters built where the check cannot follow' });
	}

	/** `list.push(a, b)` for a declared array, in its own function. */
	function pushesTo(declaration) {
		const scope = enclosingFunction(declaration) ?? declaration.getSourceFile();
		const symbol = checker.getSymbolAtLocation(declaration.name);
		const out = [];
		const visit = (node) => {
			if (
				ts.isCallExpression(node) &&
				ts.isPropertyAccessExpression(node.expression) &&
				node.expression.name.text === 'push' &&
				ts.isIdentifier(unwrap(node.expression.expression)) &&
				checker.getSymbolAtLocation(unwrap(node.expression.expression)) === symbol
			)
				out.push(...node.arguments);
			ts.forEachChild(node, visit);
		};
		visit(scope);
		return out;
	}

	function returnsOf(callable) {
		if (!callable.body) return [];
		if (!ts.isBlock(callable.body)) return [callable.body];
		const out = [];
		const visit = (node) => {
			if (node !== callable && isFunctionLike(node)) return;
			if (ts.isReturnStatement(node) && node.expression) out.push(node.expression);
			ts.forEachChild(node, visit);
		};
		visit(callable.body);
		return out;
	}

	/** A helper's result: what each of its `return`s gives. */
	function fromCall(node, sink, state, within) {
		if (
			ts.isPropertyAccessExpression(node.expression) &&
			node.expression.name.text === 'assign' &&
			node.expression.expression.getText() === 'Object'
		) {
			for (const argument of node.arguments) collect(argument, sink, state, within);
			return;
		}
		const callable = declarationOf(node.expression);
		if (!callable) return fromType(node, sink, within, `the result of ${node.expression.getText()}(…)`);
		const returns = returnsOf(callable);
		if (!returns.length) return fromType(node, sink, within, `the result of ${node.expression.getText()}(…)`);
		for (const returned of returns) collect(returned, sink, state, within);
	}

	/** A variable, parameter or property holding a filter. */
	function fromReference(node, sink, state, within) {
		const symbol = symbolAt(node);
		const declaration = symbol?.declarations?.[0];
		if (!declaration) return fromType(node, sink, within);
		if (ts.isVariableDeclaration(declaration) && inScope.has(declaration.getSourceFile().fileName)) {
			const loop = declaration.parent?.parent;
			if (loop && ts.isForOfStatement(loop)) return collectList(loop.expression, sink, state, within);
			if (!declaration.initializer)
				return fromType(node, sink, within, `${node.getText()} (no value where declared)`);
			collect(declaration.initializer, sink, state, within);
			laterWrites(declaration, symbol, sink, state, within);
			return;
		}
		if (ts.isParameter(declaration) && inScope.has(declaration.getSourceFile().fileName)) {
			const walked = listOfCallback(declaration);
			if (walked) return collectList(walked, sink, state, within);
			const callable = declaration.parent;
			const index = callable.parameters.indexOf(declaration);
			const target =
				ts.isArrowFunction(callable) || ts.isFunctionExpression(callable)
					? (namedHolder(callable) ?? callable)
					: callable;
			const calls = callsIn(target).length ? callsIn(target) : callsIn(callable);
			if (ts.isIdentifier(declaration.name) && calls.length) {
				for (const call of calls) {
					const argument = call.arguments?.[index];
					if (argument) collect(argument, sink, state, within);
					else if (declaration.initializer) collect(declaration.initializer, sink, state, within);
				}
				laterWrites(declaration, symbol, sink, state, within);
				return;
			}
			return fromType(node, sink, within, `the parameter ${node.getText()} (no caller in the files read)`);
		}
		if (
			(ts.isPropertyDeclaration(declaration) || ts.isPropertyAssignment(declaration)) &&
			declaration.initializer &&
			inScope.has(declaration.getSourceFile().fileName)
		)
			return collect(declaration.initializer, sink, state, within);
		if (ts.isBindingElement(declaration)) return fromType(node, sink, within, `${node.getText()} (destructured)`);
		fromType(node, sink, within);
	}

	/** The arrow or function expression's own declaration node, as `declarationOf` returns it. */
	const namedHolder = (callable) => (callable.parent && unwrap(callable.parent) === callable ? callable : null);

	/** Keys set on a filter after it is declared: `filter.key = …`, `filter['a.b'] = …`, `Object.assign(filter, …)`, a helper. */
	function laterWrites(declaration, symbol, sink, state, within) {
		const scope = enclosingFunction(declaration) ?? declaration.getSourceFile();
		const same = (node) => ts.isIdentifier(node) && checker.getSymbolAtLocation(node) === symbol;
		const visit = (node) => {
			if (ts.isBinaryExpression(node) && isAssignment(node.operatorToken.kind)) {
				// `filter = { ...filter, more }`: the new value's keys too.
				if (same(unwrap(node.left))) collect(node.right, sink, state, within);
				const chain = accessChain(node.left);
				if (chain && same(chain.root) && chain.segments.length) {
					const first = chain.segments[0];
					if (!first.names) sink.opaque.push({ node: node.left, why: `computed key ${node.left.getText()}` });
					else
						for (const name of first.names)
							if (chain.segments.length === 1) keyFound(name, node.right, node.left, sink, state, within);
							else if (!LOGICAL.has(name) && !name.startsWith('$'))
								sink.keys.push(keyOf(name, within, node.left));
				}
			}
			if (ts.isCallExpression(node)) {
				const callee = node.expression;
				if (
					ts.isPropertyAccessExpression(callee) &&
					callee.name.text === 'assign' &&
					callee.expression.getText() === 'Object' &&
					node.arguments[0] &&
					same(unwrap(node.arguments[0]))
				)
					for (const argument of node.arguments.slice(1)) collect(argument, sink, state, within);
				else if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'push') {
					// `filter.$and.push({...})`
					const chain = accessChain(callee.expression);
					if (chain && same(chain.root) && chain.segments.length === 1 && chain.segments[0].names)
						for (const name of chain.segments[0].names)
							if (LOGICAL.has(name))
								for (const argument of node.arguments) collect(argument, sink, state, within);
				} else {
					// The filter handed to a helper that may add keys: read the helper's writes to that parameter.
					node.arguments.forEach((argument, index) => {
						if (!same(unwrap(argument))) return;
						const callable = declarationOf(callee);
						const parameter = callable?.parameters?.[index];
						if (!callable || !parameter || !ts.isIdentifier(parameter.name)) return;
						const inner = checker.getSymbolAtLocation(parameter.name);
						const key = `writes:${parameter.pos}:${parameter.getSourceFile().fileName}`;
						if (!inner || state.seen.has(key)) return;
						state.seen.add(key);
						laterWrites(parameter, inner, sink, { ...state, depth: state.depth + 1 }, within);
					});
				}
			}
			ts.forEachChild(node, visit);
		};
		visit(ts.isParameter(declaration) ? (declaration.parent.body ?? declaration.parent) : scope);
	}

	const isAssignment = (kind) =>
		kind === K.EqualsToken ||
		kind === K.QuestionQuestionEqualsToken ||
		kind === K.BarBarEqualsToken ||
		kind === K.AmpersandAmpersandEqualsToken;

	/** `filter.a.b['c']` as its root identifier and the names after it. */
	function accessChain(expression) {
		const segments = [];
		let current = unwrap(expression);
		while (current && (ts.isPropertyAccessExpression(current) || ts.isElementAccessExpression(current))) {
			segments.unshift({
				names: ts.isPropertyAccessExpression(current)
					? [current.name.text]
					: namesOfValue(current.argumentExpression),
			});
			current = unwrap(current.expression);
		}
		return current && ts.isIdentifier(current) ? { root: current, segments } : null;
	}

	const namesOfValue = (expression) => {
		const values = valuesOf(expression, 0);
		return values && values.every(wholeSegments) ? values : null;
	};

	/** Last resort: the properties of the expression's type, when the type names them all. */
	function fromType(node, sink, within, what = node.getText()) {
		const type = checker.getTypeAtLocation(node);
		const members = type.isUnion() ? type.types : [type];
		const names = [];
		for (const member of members) {
			if (member.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null)) continue;
			if (
				member.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown) ||
				!(member.flags & ts.TypeFlags.Object) ||
				member.getStringIndexType() ||
				member.getNumberIndexType()
			)
				return void sink.opaque.push({ node, why: `${clip(what)} is built where the check cannot follow` });
			names.push(...checker.getPropertiesOfType(member).map((property) => property.getName()));
		}
		for (const name of new Set(names))
			if (LOGICAL.has(name))
				sink.opaque.push({ node, why: `${clip(what)} holds ${name}, built where the check cannot follow` });
			else if (!name.startsWith('$')) sink.keys.push(keyOf(name, within, node));
	}

	const clip = (text) => (text.length > 60 ? `${text.slice(0, 57)}…` : text).replace(/\s+/g, ' ');

	/** `strictQuery: false` said where the query is written: in its options, or in a `.setOptions({...})` after it. */
	function saysLoose(call, spec) {
		const literalSays = (expression) => {
			const node = expression && unwrap(expression);
			return (
				!!node &&
				ts.isObjectLiteralExpression(node) &&
				node.properties.some(
					(property) =>
						ts.isPropertyAssignment(property) &&
						namesOf(property.name)?.[0] === 'strictQuery' &&
						property.initializer.kind === K.FalseKeyword,
				)
			);
		};
		if (spec.options !== undefined && literalSays(call.arguments[spec.options])) return true;
		let current = call;
		while (
			current.parent &&
			ts.isPropertyAccessExpression(current.parent) &&
			current.parent.parent &&
			ts.isCallExpression(current.parent.parent) &&
			current.parent.parent.expression === current.parent
		) {
			const next = current.parent.parent;
			if (current.parent.name.text === 'setOptions' && literalSays(next.arguments[0])) return true;
			current = next;
		}
		return false;
	}

	function add(rule, call, model, method, key, detail) {
		const file = rel(call.getSourceFile().fileName);
		const line = lineOf(call);
		if (
			findings.some(
				(finding) =>
					finding.rule === rule &&
					finding.file === file &&
					finding.line === line &&
					finding.model === (model?.modelName ?? null) &&
					finding.method === method &&
					finding.key === (key ?? null) &&
					finding.detail === detail,
			)
		)
			return;
		findings.push({
			rule,
			file,
			line,
			symbol: symbolOf(call),
			model: model?.modelName ?? null,
			method,
			key: key ?? null,
			detail,
		});
	}

	/** Every chain of callers a function is reached through, up to `depth` callers deep: each a `context`. */
	function contextsOf(callable, depth) {
		const calls = callsOf(callable);
		if (!calls.length || depth === 0) return [new Map()];
		const out = [];
		for (const call of calls) {
			const caller = enclosingFunction(call);
			const outer = caller && isFunctionLike(caller) && depth > 1 ? contextsOf(caller, depth - 1) : [new Map()];
			for (const one of outer) out.push(new Map(one).set(callable, call));
			if (out.length > MAX_CONTEXTS) return [new Map()];
		}
		return out;
	}

	function readQuery(call, method, receiver) {
		context = new Map();
		throughParameter = null;
		const everywhere = modelsOf(receiver);
		const owner = throughParameter;
		if (!everywhere || !owner) return readQueryIn(call, method, receiver, everywhere, true);
		// The model is a parameter: one reading per chain of callers.
		const contexts = contextsOf(owner, MAX_CALLERS);
		contexts.forEach((one, index) => {
			context = one;
			readQueryIn(call, method, receiver, modelsOf(receiver), index === 0);
		});
		context = new Map();
	}

	function readQueryIn(call, method, receiver, found, first) {
		const spec = METHODS[method];
		if (!found) {
			if (spec.filter !== undefined && call.arguments[spec.filter])
				add(
					'unknown-model',
					call,
					null,
					method,
					null,
					`${clip(receiver.getText())}.${method}(…): which model this is cannot be told here`,
				);
			return;
		}
		if (first) sites += 1;
		const loose = saysLoose(call, spec);
		const filter = spec.filter !== undefined ? call.arguments[spec.filter] : undefined;
		const logged = {
			file: rel(call.getSourceFile().fileName),
			line: lineOf(call),
			models: found.map((model) => model.modelName),
			method,
			cast: !!filter && !loose && found.some((model) => strictQueryApplies(model)),
			keys: [],
			unread: 0,
		};
		const earlier = first
			? null
			: siteLog.findLast((site) => site.file === logged.file && site.line === logged.line);
		if (!earlier) siteLog.push(logged);
		else {
			earlier.models = [...new Set([...earlier.models, ...logged.models])];
			earlier.cast ||= logged.cast;
		}
		if (filter && !loose) {
			const strict = found.filter((model) => strictQueryApplies(model));
			if (strict.length) {
				const sink = { keys: [], opaque: [] };
				collect(filter, sink, { depth: 0, seen: new Set() });
				keysRead += sink.keys.length;
				logged.keys = [
					...new Set(sink.keys.map(({ shown, within }) => (within ? `${within}[].${shown}` : shown))),
				];
				logged.unread = sink.opaque.length;
				if (earlier) {
					earlier.keys = [...new Set([...earlier.keys, ...logged.keys])];
					earlier.unread = Math.max(earlier.unread, logged.unread);
				}
				const told = new Set();
				for (const model of strict) {
					for (const { key, shown, open, within } of sink.keys) {
						const id = `${model.modelName}:${within ?? ''}:${key}`;
						if (told.has(id) || !isDropped(models.mongoose, model, key, within)) continue;
						told.add(id);
						const path = `${within ? `${within}[].` : ''}${shown}`;
						if (open)
							add(
								'unreadable',
								call,
								model,
								method,
								within ? `${within}.$elemMatch.${shown}` : shown,
								`${model.modelName}.${method}: the computed key "${path}" (* is any text) is not under a free-form field, so the check cannot tell whether it is declared`,
							);
						else
							add(
								'dropped',
								call,
								model,
								method,
								within ? `${within}.$elemMatch.${shown}` : shown,
								`${model.modelName}.${method}: the schema does not declare "${path}", so this part of the filter is dropped`,
							);
					}
					for (const { node, why } of sink.opaque) {
						const id = `${model.modelName}:opaque:${why}`;
						if (told.has(id)) continue;
						told.add(id);
						add(
							'unreadable',
							call,
							model,
							method,
							null,
							`${model.modelName}.${method}: ${why} (line ${lineOf(node)})`,
						);
					}
				}
			}
		}
		const update = spec.update !== undefined ? call.arguments[spec.update] : undefined;
		if (update) readUpdate(call, method, found, update, spec);
	}

	/** Report only: update keys a strict schema does not declare (Mongoose leaves them out of the write). */
	function readUpdate(call, method, found, update, spec) {
		const options =
			spec.options !== undefined && call.arguments[spec.options] && unwrap(call.arguments[spec.options]);
		const looseWrite =
			options &&
			ts.isObjectLiteralExpression(options) &&
			options.properties.some(
				(property) =>
					ts.isPropertyAssignment(property) &&
					namesOf(property.name)?.[0] === 'strict' &&
					property.initializer.kind === K.FalseKeyword,
			);
		if (looseWrite) return;
		const strict = found.filter(strictWrites);
		if (!strict.length) return;
		const node = unwrap(update);
		// A document given whole (no operator) is set field by field.
		readWrite(call, method, strict, node, '');
		if (!ts.isObjectLiteralExpression(node)) return;
		for (const property of node.properties) {
			if (!ts.isPropertyAssignment(property)) continue;
			const operator = namesOf(property.name)?.[0];
			if (operator && UPDATE_OPERATORS.has(operator))
				readWrite(call, method, strict, property.initializer, `${operator}.`);
		}
	}

	/** Report only: the fields one written object names that `models` (strict schemas) do not declare. */
	function readWrite(call, method, strict, written, prefix) {
		const sink = { keys: [], opaque: [] };
		collect(written, sink, { depth: 0, seen: new Set() });
		writesRead += 1;
		if (sink.opaque.length)
			writesUnread.push({
				file: rel(call.getSourceFile().fileName),
				line: lineOf(call),
				models: strict.map((model) => model.modelName),
				method,
			});
		for (const model of strict)
			for (const { key, open } of sink.keys)
				if (!open && isWriteDropped(model, key)) {
					const entry = {
						file: rel(call.getSourceFile().fileName),
						line: lineOf(call),
						symbol: symbolOf(call),
						model: model.modelName,
						method,
						key: `${prefix}${key}`,
					};
					if (!writes.some((one) => JSON.stringify(one) === JSON.stringify(entry))) writes.push(entry);
				}
	}

	/** Report only: `Model.create(doc)`, `Model.insertMany(docs)` and `new Model(doc)` on a strict schema. */
	function readNewDocuments(call, method, receiver) {
		context = new Map();
		const found = modelsOf(receiver)?.filter(strictWrites);
		const first = call.arguments?.[0] && unwrap(call.arguments[0]);
		if (!found?.length || !first) return;
		const documents = ts.isArrayLiteralExpression(first)
			? first.elements.filter((element) => !ts.isSpreadElement(element))
			: [first];
		for (const document of documents) readWrite(call, method, found, document, '');
	}

	function visit(node) {
		if (ts.isNewExpression(node) && isModelType(checker.getTypeAtLocation(node.expression)))
			readNewDocuments(node, 'new', node.expression);
		if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
			const method = node.expression.name.text;
			const receiver = node.expression.expression;
			if ((method === 'create' || method === 'insertMany') && isModelType(checker.getTypeAtLocation(receiver)))
				readNewDocuments(node, method, receiver);
			if (METHODS[method] || BUILDER.has(method)) {
				const type = checker.getTypeAtLocation(receiver);
				if (METHODS[method] && isModelType(type)) readQuery(node, method, receiver);
				else if (BUILDER.has(method) && isQueryType(type) && node.arguments.length)
					add(
						'builder',
						node,
						null,
						method,
						null,
						`.${method}(…) on a query: write the whole filter as the query's first argument so it is read`,
					);
			}
		}
		ts.forEachChild(node, visit);
	}

	for (const file of files) {
		const source = program.getSourceFile(file);
		if (source) visit(source);
	}
	findings.sort(
		(a, b) => a.file.localeCompare(b.file) || a.line - b.line || String(a.key).localeCompare(String(b.key)),
	);
	return {
		findings,
		writes,
		writesRead: () => ({ read: writesRead, partlyUnread: writesUnread }),
		sites,
		keysRead,
		siteLog,
		undeclaredDocumentFields: () => documentFields(),
	};

	/** Report only: fields a model's document type names that its schema does not declare. */
	function documentFields() {
		const out = [];
		for (const file of files) {
			const source = program.getSourceFile(file);
			if (!source) continue;
			for (const statement of source.statements) {
				if (!ts.isVariableStatement(statement)) continue;
				for (const declaration of statement.declarationList.declarations) {
					if (!ts.isIdentifier(declaration.name)) continue;
					const model = models.resolve(file, declaration.name.text);
					if (!model) continue;
					const type = checker.getTypeAtLocation(declaration.name);
					const document = checker.getTypeArguments?.(type)?.[0] ?? type.aliasTypeArguments?.[0];
					if (!document || document.getStringIndexType()) continue;
					const names = checker
						.getPropertiesOfType(document)
						.map((property) => property.getName())
						.filter(
							(name) =>
								!model.schema.path(name) && !model.schema.nested[name] && !model.schema.virtuals[name],
						);
					if (names.length)
						out.push({
							file: rel(file),
							binding: declaration.name.text,
							model: model.modelName,
							strict: strictWrites(model),
							strictQuery: strictQueryApplies(model),
							fields: names,
						});
				}
			}
		}
		return out;
	}
}

/* ------------------------------------------------------------------------------------------------ the allowlist */

const entryKey = (entry) =>
	[entry.rule, entry.file, entry.symbol, entry.model ?? '', entry.method, entry.key ?? ''].join('|');

/** Splits findings into those the allowlist holds and those it does not; `unused` are entries nothing matched. */
export function compare(findings, allowlist) {
	const left = new Map();
	for (const entry of allowlist) left.set(entryKey(entry), [...(left.get(entryKey(entry)) ?? []), entry]);
	const refused = [];
	const allowed = [];
	for (const finding of findings) {
		const waiting = left.get(entryKey(finding));
		if (waiting?.length) allowed.push({ ...finding, reason: waiting.shift().reason });
		else refused.push(finding);
	}
	return { refused, allowed, unused: [...left.values()].flat() };
}

export function readAllowlist(root = ROOT) {
	const path = join(root, ALLOWLIST);
	if (!existsSync(path)) return [];
	const entries = JSON.parse(readFileSync(path, 'utf8')).entries ?? [];
	for (const entry of entries)
		if (!entry.reason || !entry.acceptedBy)
			throw new Error(`${ALLOWLIST}: every entry needs a reason and who accepted it (${entryKey(entry)})`);
	return entries;
}

/* ------------------------------------------------------------------------------------------------ the command */

export function run(root = ROOT) {
	const files = sourceFiles(root).map((path) => join(root, path));
	const models = loadModels(root);
	const program = programFor(files, root);
	const result = analyse(program, files, models, root);
	const answered = (finding) =>
		finding.rule === 'unknown-model' &&
		models.lists.some((list) => list.site.file === finding.file && list.site.symbol === finding.symbol);
	return {
		...result,
		findings: [...result.findings.filter((finding) => !answered(finding)), ...registryFindings(models, root)],
		models,
	};
}

export function main(argv, root = ROOT, out = console) {
	const result = run(root);
	const { refused, allowed, unused } = compare(result.findings, readAllowlist(root));
	if (argv.includes('--list')) {
		out.log(JSON.stringify({ sites: result.sites, keys: result.keysRead, refused, allowed, unused }, null, '\t'));
		return 0;
	}
	if (argv.includes('--sites')) {
		out.log(JSON.stringify(result.siteLog, null, '\t'));
		return 0;
	}
	if (argv.includes('--writes')) {
		out.log(
			JSON.stringify(
				{ ...result.writesRead(), writes: result.writes, documentFields: result.undeclaredDocumentFields() },
				null,
				'\t',
			),
		);
		return 0;
	}
	if (argv.includes('--prune')) {
		for (const entry of unused) out.log(entryKey(entry));
		return 0;
	}
	for (const finding of refused)
		out.error(`${finding.file}:${finding.line}  [${finding.rule}] ${finding.detail}  (in ${finding.symbol})`);
	const summary = `${result.sites} queries on ${new Set(result.models.byBinding.values()).size} models read, ${result.keysRead} filter keys cast`;
	if (refused.length) {
		out.error(
			`\ncheck:query-fields: ${refused.length} ${refused.length === 1 ? 'query filters' : 'queries filter'} on something the check refuses (${summary}).\n` +
				`Declare the field on the model's schema, correct the filter, or say the path is free-form where the query is written\n` +
				`(.setOptions({ strictQuery: false })). A case that must stay goes in ${ALLOWLIST} with its reason.`,
		);
		return 1;
	}
	if (unused.length)
		out.log(`check:query-fields: ${unused.length} allowlist entries match nothing any more (--prune lists them)`);
	out.log(`check:query-fields: ${summary}; ${allowed.length} allowlisted; nothing dropped.`);
	return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	process.exitCode = main(process.argv.slice(2));
}
