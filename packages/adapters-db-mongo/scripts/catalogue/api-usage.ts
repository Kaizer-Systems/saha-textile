import * as ts from 'typescript';

/**
 * C5: which API routes and background jobs read or write each collection, worked out from the source alone.
 *
 * The walk starts at each route handler (a controller method under `@Get`, `@Post`, …) and at each job (a timer in an
 * API service, or a handler of the worker's job queue), and follows what the code calls: `this.orders.save(…)` on an
 * injected service or port, a free function handed `this.repo`, `new MongoSomethingRepository()`. Ports are followed to
 * the adapter class bound to their token in a Nest module (`{ provide: ORDER_REPOSITORY, useClass: … }`), or else to
 * every class that `implements` them. A collection counts as used when the code reached names its Mongoose model or
 * its `COLLECTION_NAMES` entry, directly or through a top-level constant such as a table of models.
 *
 * It reads the code as written, without types, so it errs towards listing a route: a service handed whole to a helper
 * counts as using everything that service can reach. Guards and interceptors are not followed, so the session check
 * every signed-in route makes is not listed against each route.
 */

export type Layer = 'api' | 'core' | 'adapter' | 'queue';
export type SourceInput = { file: string; text: string; layer: Layer };

export type RouteUse = { method: string; path: string; controller: string; handler: string; collections: Set<string> };
export type JobUse = { name: string; schedule: string; collections: Set<string> };

type Callable = {
	id: string;
	file: string;
	params: readonly ts.ParameterDeclaration[];
	body: ts.Node | undefined;
	owner?: ClassInfo;
	/** Variables a closure sees from the function around it. */
	closure?: Map<string, Value>;
};

type ClassInfo = {
	name: string;
	file: string;
	layer: Layer;
	node: ts.ClassDeclaration;
	extendsName?: string;
	implementsNames: string[];
	methods: Map<string, Callable>;
	constructorCallable?: Callable;
};

/** What an expression can hold, as far as this walk follows: instances of classes, objects of them, functions. */
type Value = { classes: Set<string>; fields: Map<string, Value>; callables: Set<Callable> };

/** Where an imported name comes from: a file of ours, or one of our packages read here. */
type ImportSource = { name: string; file?: string; layer?: Layer };
type ParsedFile = { input: SourceInput; source: ts.SourceFile; imports: Map<string, ImportSource> };

/** What a walk can see: the class it runs in, the values bound so far, its file and the names it declares. */
type Scope = { owner?: ClassInfo; env: Map<string, Value>; file: string; locals: ReadonlySet<string> };

const PACKAGE_LAYERS: Readonly<Record<string, Layer>> = {
	'@saha-textile/core-domain': 'core',
	'@saha-textile/adapters-db-mongo': 'adapter',
	'@saha-textile/adapters-queue-bullmq': 'queue',
};

const HTTP_DECORATORS: Readonly<Record<string, string>> = {
	Get: 'GET',
	Post: 'POST',
	Put: 'PUT',
	Patch: 'PATCH',
	Delete: 'DELETE',
	Options: 'OPTIONS',
	Head: 'HEAD',
	All: 'ALL',
};

const WRAPPER_TYPES = new Set(['Pick', 'Omit', 'Partial', 'Readonly', 'Required', 'NonNullable']);

function emptyValue(): Value {
	return { classes: new Set(), fields: new Map(), callables: new Set() };
}

function isEmpty(value: Value): boolean {
	return value.classes.size === 0 && value.fields.size === 0 && value.callables.size === 0;
}

function merge(...values: Array<Value | undefined>): Value | undefined {
	const result = emptyValue();
	for (const value of values) {
		if (!value) continue;
		for (const name of value.classes) result.classes.add(name);
		for (const callable of value.callables) result.callables.add(callable);
		for (const [key, field] of value.fields) result.fields.set(key, merge(result.fields.get(key), field) as Value);
	}
	return isEmpty(result) ? undefined : result;
}

function classValue(names: Iterable<string>): Value | undefined {
	return merge({ ...emptyValue(), classes: new Set(names) });
}

function callableValue(callables: readonly Callable[]): Value | undefined {
	return merge({ ...emptyValue(), callables: new Set(callables) });
}

function nameOf(node: ts.PropertyName | ts.BindingName | undefined): string | undefined {
	if (node && (ts.isIdentifier(node) || ts.isStringLiteral(node) || ts.isPrivateIdentifier(node))) return node.text;
	return undefined;
}

/** Binds a value to a name, or to the names a `{ a, b: c }` pattern takes out of it. */
function bindPattern(name: ts.BindingName, value: Value | undefined, env: Map<string, Value>): void {
	if (!value) return;
	if (ts.isIdentifier(name)) {
		env.set(name.text, value);
		return;
	}
	if (!ts.isObjectBindingPattern(name)) return;
	for (const element of name.elements) {
		const key = nameOf(element.propertyName ?? element.name);
		bindPattern(element.name, key === undefined ? undefined : value.fields.get(key), env);
	}
}

type DecoratorCall = { name: string; args: readonly ts.Expression[] };

/** `@Name(args)` decorators on a node; bare `@Name` ones are left out. */
function decoratorCalls(node: ts.HasDecorators): DecoratorCall[] {
	const calls: DecoratorCall[] = [];
	for (const decorator of ts.getDecorators(node) ?? []) {
		const expression = decorator.expression;
		if (ts.isCallExpression(expression) && ts.isIdentifier(expression.expression)) {
			calls.push({ name: expression.expression.text, args: expression.arguments });
		}
	}
	return calls;
}

/** The strings a decorator argument names: `'orders'`, `['a', 'b']`, or `{ path: 'orders' }`. */
function pathStrings(argument: ts.Expression | undefined): string[] {
	if (argument && ts.isStringLiteralLike(argument)) return [argument.text];
	if (argument && ts.isArrayLiteralExpression(argument)) return argument.elements.flatMap(pathStrings);
	if (argument && ts.isObjectLiteralExpression(argument)) {
		const path = argument.properties.find(
			(property): property is ts.PropertyAssignment =>
				ts.isPropertyAssignment(property) && nameOf(property.name) === 'path',
		);
		return pathStrings(path?.initializer);
	}
	return [''];
}

/** `/admin/orders/:id` → `/admin/orders/{id}`, the way the OpenAPI document spells it. */
export function routePath(prefix: string, path: string): string {
	const joined = `/${prefix}/${path}`
		.replace(/\/+/g, '/')
		.replace(/\/$/, '')
		.replace(/:([A-Za-z0-9_]+)\??/g, '{$1}');
	return joined || '/';
}

const ARITHMETIC: ReadonlyMap<ts.SyntaxKind, (left: number, right: number) => number> = new Map([
	[ts.SyntaxKind.AsteriskToken, (left: number, right: number) => left * right],
	[ts.SyntaxKind.PlusToken, (left: number, right: number) => left + right],
	[ts.SyntaxKind.MinusToken, (left: number, right: number) => left - right],
	[ts.SyntaxKind.SlashToken, (left: number, right: number) => left / right],
]);

/** The number a constant holds: `60_000`, `15 * 60_000`, `2 * MINUTE` with `MINUTE` declared in the same file. */
export function evaluateNumber(
	expression: ts.Expression,
	constants: ReadonlyMap<string, ts.Expression>,
	depth = 0,
): number | undefined {
	if (depth > 8) return undefined;
	if (ts.isNumericLiteral(expression)) return Number(expression.text.replace(/_/g, ''));
	if (ts.isParenthesizedExpression(expression)) return evaluateNumber(expression.expression, constants, depth + 1);
	if (ts.isIdentifier(expression)) {
		const declared = constants.get(expression.text);
		return declared && evaluateNumber(declared, constants, depth + 1);
	}
	if (ts.isBinaryExpression(expression)) {
		const operate = ARITHMETIC.get(expression.operatorToken.kind);
		const left = evaluateNumber(expression.left, constants, depth + 1);
		const right = evaluateNumber(expression.right, constants, depth + 1);
		return operate && left !== undefined && right !== undefined ? operate(left, right) : undefined;
	}
	return undefined;
}

/** "every 2 min", "every 15 s", "every 6 hours". */
export function everyWords(milliseconds: number): string {
	const seconds = milliseconds / 1000;
	if (seconds < 60) return `every ${seconds} s`;
	if (seconds < 3600) return `every ${seconds / 60} min`;
	const hours = seconds / 3600;
	return `every ${hours} hour${hours === 1 ? '' : 's'}`;
}

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** A cron pattern in words: `30 2 * * *` → "02:30 India time"; `0 4 * * 1` → "Mondays 04:00 India time". */
export function cronWords(pattern: string): string {
	const [minute, hour, dayOfMonth, month, dayOfWeek] = [...pattern.trim().split(/\s+/), '', '', '', ''] as [
		string,
		string,
		string,
		string,
		string,
	];
	const day = dayOfWeek === '*' ? '' : /^\d$/.test(dayOfWeek) ? DAYS[Number(dayOfWeek)] : undefined;
	if (!/^\d+$/.test(minute) || !/^\d+$/.test(hour) || dayOfMonth !== '*' || month !== '*' || day === undefined) {
		return `cron ${pattern}`;
	}
	const time = `${hour.padStart(2, '0')}:${minute.padStart(2, '0')} India time`;
	return day ? `${day}s ${time}` : time;
}

function constantsOf(source: ts.SourceFile): Map<string, ts.Expression> {
	const constants = new Map<string, ts.Expression>();
	const visit = (node: ts.Node): void => {
		if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
			constants.set(node.name.text, node.initializer);
		}
		ts.forEachChild(node, visit);
	};
	visit(source);
	return constants;
}

function resolveRelative(from: string, specifier: string, files: ReadonlySet<string>): string | undefined {
	if (!specifier.startsWith('.')) return undefined;
	const parts = from.split('/').slice(0, -1);
	for (const part of specifier.split('/')) {
		if (part === '..') parts.pop();
		else if (part !== '.') parts.push(part);
	}
	const base = parts.join('/').replace(/\.js$/, '');
	return [`${base}.ts`, `${base}/index.ts`].find((candidate) => files.has(candidate));
}

function isFunctionValue(node: ts.Expression): node is ts.ArrowFunction | ts.FunctionExpression {
	return ts.isArrowFunction(node) || ts.isFunctionExpression(node);
}

export class UsageGraph {
	private readonly files: ParsedFile[];
	private readonly parsed = new Map<string, ParsedFile>();
	private readonly localNames = new Map<Callable, Set<string>>();
	/** Top-level constants that are not functions, per file: a lookup table of models is one. */
	private readonly constantsByFile = new Map<string, Map<string, ts.Expression>>();
	private readonly classes = new Map<string, ClassInfo[]>();
	private readonly functions = new Map<string, Callable[]>();
	private readonly functionsByFile = new Map<string, Map<string, Callable>>();
	private readonly implementers = new Map<string, Set<string>>();
	private readonly providers = new Map<string, Set<string>>();
	private readonly propCache = new Map<ClassInfo, Map<string, Value>>();
	private readonly memo = new Map<string, Set<string>>();
	private readonly active = new Set<string>();

	constructor(
		sources: readonly SourceInput[],
		/** Model export name → collection. */
		private readonly models: ReadonlyMap<string, string>,
		/** `COLLECTION_NAMES` key → collection. */
		private readonly namedCollections: ReadonlyMap<string, string>,
	) {
		const known = new Set(sources.map((input) => input.file));
		this.files = sources.map((input) => {
			const source = ts.createSourceFile(input.file, input.text, ts.ScriptTarget.Latest, true);
			return { input, source, imports: this.importsOf(input.file, source, known) };
		});
		for (const file of this.files) this.parsed.set(file.input.file, file);
		for (const file of this.files) this.index(file);
		for (const file of this.files) if (file.input.layer === 'api') this.collectProviders(file.source);
	}

	private importsOf(file: string, source: ts.SourceFile, known: ReadonlySet<string>): Map<string, ImportSource> {
		const imports = new Map<string, ImportSource>();
		for (const statement of source.statements) {
			if (!ts.isImportDeclaration(statement)) continue;
			const specifier = (statement.moduleSpecifier as ts.StringLiteral).text;
			const target = resolveRelative(file, specifier, known);
			const layer = PACKAGE_LAYERS[specifier];
			const named = statement.importClause?.namedBindings;
			if ((!target && !layer) || !named || !ts.isNamedImports(named)) continue;
			for (const element of named.elements) {
				imports.set(element.name.text, {
					name: (element.propertyName ?? element.name).text,
					...(target ? { file: target } : { layer }),
				});
			}
		}
		return imports;
	}

	private index(file: ParsedFile): void {
		const byName = new Map<string, Callable>();
		const constants = new Map<string, ts.Expression>();
		this.functionsByFile.set(file.input.file, byName);
		this.constantsByFile.set(file.input.file, constants);
		for (const statement of file.source.statements) {
			if (ts.isClassDeclaration(statement) && statement.name)
				this.indexClass(file, statement, statement.name.text);
			if (ts.isFunctionDeclaration(statement) && statement.name) {
				this.addFunction(file, byName, statement.name.text, statement.parameters, statement.body);
			}
			if (!ts.isVariableStatement(statement)) continue;
			for (const declaration of statement.declarationList.declarations) {
				const initializer = declaration.initializer;
				if (!ts.isIdentifier(declaration.name) || !initializer) continue;
				if (isFunctionValue(initializer)) {
					this.addFunction(file, byName, declaration.name.text, initializer.parameters, initializer.body);
				} else {
					constants.set(declaration.name.text, initializer);
				}
			}
		}
	}

	private addFunction(
		file: ParsedFile,
		byName: Map<string, Callable>,
		name: string,
		params: readonly ts.ParameterDeclaration[],
		body: ts.Node | undefined,
	): void {
		const callable: Callable = { id: `${file.input.file}#${name}`, file: file.input.file, params, body };
		byName.set(name, callable);
		this.functions.set(name, [...(this.functions.get(name) ?? []), callable]);
	}

	private indexClass(file: ParsedFile, node: ts.ClassDeclaration, name: string): void {
		const info: ClassInfo = {
			name,
			file: file.input.file,
			layer: file.input.layer,
			node,
			implementsNames: [],
			methods: new Map(),
		};
		for (const clause of node.heritageClauses ?? []) {
			const names = clause.types.map((type) => type.expression.getText(file.source));
			if (clause.token === ts.SyntaxKind.ExtendsKeyword) info.extendsName = names[0];
			else info.implementsNames.push(...names);
		}
		const callable = (memberName: string, fn: ts.SignatureDeclarationBase & { body?: ts.Node }): Callable => ({
			id: `${file.input.file}#${name}.${memberName}`,
			file: file.input.file,
			params: fn.parameters,
			body: fn.body,
			owner: info,
		});
		for (const member of node.members) {
			const memberName = nameOf(member.name);
			if (ts.isConstructorDeclaration(member)) info.constructorCallable = callable('constructor', member);
			else if (memberName && (ts.isMethodDeclaration(member) || ts.isGetAccessorDeclaration(member))) {
				info.methods.set(memberName, callable(memberName, member));
			} else if (
				memberName &&
				ts.isPropertyDeclaration(member) &&
				member.initializer &&
				isFunctionValue(member.initializer)
			) {
				info.methods.set(memberName, callable(memberName, member.initializer));
			}
		}
		this.classes.set(name, [...(this.classes.get(name) ?? []), info]);
		for (const implemented of info.implementsNames) {
			this.implementers.set(implemented, new Set([...(this.implementers.get(implemented) ?? []), name]));
		}
	}

	/** `{ provide: TOKEN, useClass | useExisting | useFactory }` anywhere in the API. */
	private collectProviders(source: ts.SourceFile): void {
		const visit = (node: ts.Node): void => {
			ts.forEachChild(node, visit);
			if (!ts.isObjectLiteralExpression(node)) return;
			const props = new Map<string, ts.Expression>();
			for (const property of node.properties) {
				if (ts.isPropertyAssignment(property)) props.set(property.name.getText(source), property.initializer);
			}
			const token = props.get('provide');
			if (!token) return;
			const bound = new Set(this.providers.get(token.getText(source)));
			for (const key of ['useClass', 'useExisting']) {
				const target = props.get(key);
				if (target && ts.isIdentifier(target)) bound.add(target.text);
			}
			const visitFactory = (inner: ts.Node): void => {
				if (
					ts.isNewExpression(inner) &&
					ts.isIdentifier(inner.expression) &&
					this.classes.has(inner.expression.text)
				) {
					bound.add(inner.expression.text);
				}
				ts.forEachChild(inner, visitFactory);
			};
			const factory = props.get('useFactory');
			if (factory) visitFactory(factory);
			this.providers.set(token.getText(source), bound);
		};
		visit(source);
	}

	private classInfos(name: string): ClassInfo[] {
		return this.classes.get(name) ?? [];
	}

	/** A type annotation's class names: `OrderRepository` → its adapters; `Pick<CartService, 'x'> | null` → CartService. */
	private classesOfType(type: ts.TypeNode | undefined, found = new Set<string>()): Set<string> {
		if (!type) return found;
		if (ts.isUnionTypeNode(type) || ts.isIntersectionTypeNode(type)) {
			for (const member of type.types) this.classesOfType(member, found);
		} else if (ts.isArrayTypeNode(type)) this.classesOfType(type.elementType, found);
		else if (ts.isParenthesizedTypeNode(type)) this.classesOfType(type.type, found);
		else if (ts.isTypeReferenceNode(type)) {
			const name = ts.isIdentifier(type.typeName) ? type.typeName.text : type.typeName.right.text;
			if (WRAPPER_TYPES.has(name)) this.classesOfType(type.typeArguments?.[0], found);
			else for (const target of this.classesNamed(name)) found.add(target);
		}
		return found;
	}

	/** A class by that name, or every class implementing an interface by that name. */
	private classesNamed(name: string): string[] {
		return this.classes.has(name) ? [name] : [...(this.implementers.get(name) ?? [])];
	}

	/** What each `this.<prop>` of a class holds. */
	private props(info: ClassInfo): Map<string, Value> {
		const cached = this.propCache.get(info);
		if (cached) return cached;
		const props = new Map<string, Value>();
		this.propCache.set(info, props);
		for (const base of this.classInfos(info.extendsName ?? '')) {
			for (const [key, value] of this.props(base)) props.set(key, value);
		}
		const constructorEnv = new Map<string, Value>();
		const scope: Scope = { owner: info, env: constructorEnv, file: info.file, locals: new Set() };
		for (const parameter of info.constructorCallable?.params ?? []) {
			const injected = decoratorCalls(parameter).find((call) => call.name === 'Inject')?.args[0];
			const token = injected?.getText() ?? '';
			const bound = this.providers.get(token) ?? (this.classes.has(token) ? new Set([token]) : new Set<string>());
			const value = classValue(bound.size > 0 ? bound : this.classesOfType(parameter.type));
			bindPattern(parameter.name, value, constructorEnv);
			if (value && ts.isIdentifier(parameter.name) && ts.getModifiers(parameter)?.length) {
				props.set(parameter.name.text, value);
			}
		}
		for (const member of info.node.members) {
			if (!ts.isPropertyDeclaration(member) || !ts.isIdentifier(member.name)) continue;
			const value = merge(
				member.initializer && this.valueOf(member.initializer, scope),
				classValue(this.classesOfType(member.type)),
			);
			if (value) props.set(member.name.text, value);
		}
		const visit = (node: ts.Node): void => {
			if (
				ts.isBinaryExpression(node) &&
				node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
				ts.isPropertyAccessExpression(node.left) &&
				node.left.expression.kind === ts.SyntaxKind.ThisKeyword
			) {
				const value = merge(props.get(node.left.name.text), this.valueOf(node.right, scope));
				if (value) props.set(node.left.name.text, value);
			}
			ts.forEachChild(node, visit);
		};
		const body = info.constructorCallable?.body;
		if (body) visit(body);
		return props;
	}

	/** What `this.<name>` holds: a property, or what a getter of that name returns. */
	private member(info: ClassInfo, name: string): Value | undefined {
		const prop = this.props(info).get(name);
		if (prop) return prop;
		const getter = info.node.members.find(
			(candidate): candidate is ts.GetAccessorDeclaration =>
				ts.isGetAccessorDeclaration(candidate) && nameOf(candidate.name) === name,
		);
		const returned: Array<Value | undefined> = [];
		const scope: Scope = { owner: info, env: new Map(), file: info.file, locals: new Set() };
		const visit = (node: ts.Node): void => {
			if (ts.isReturnStatement(node) && node.expression) returned.push(this.valueOf(node.expression, scope));
			if (!ts.isFunctionLike(node)) ts.forEachChild(node, visit);
		};
		if (getter?.body) ts.forEachChild(getter.body, visit);
		return merge(...returned);
	}

	private method(className: string, method: string): Callable[] {
		return this.classInfos(className).flatMap((info) => {
			const own = info.methods.get(method);
			return own ? [own] : this.method(info.extendsName ?? '', method);
		});
	}

	private allMethods(className: string): Callable[] {
		return this.classInfos(className).flatMap((info) => [
			...info.methods.values(),
			...this.allMethods(info.extendsName ?? ''),
		]);
	}

	/**
	 * The top-level function a name in a file calls: one declared in that file, or one it imports from a file of ours
	 * (through an `index.ts` too) or from a package read here. A parameter or variable of the same name hides it.
	 */
	private functionNamed(file: string, name: string, locals: ReadonlySet<string>): Callable[] {
		if (locals.has(name)) return [];
		const local = this.functionsByFile.get(file)?.get(name);
		if (local) return [local];
		const imported = this.parsed.get(file)?.imports.get(name);
		if (!imported) return [];
		const direct = this.functionsByFile.get(imported.file ?? '')?.get(imported.name);
		if (direct) return [direct];
		const inPlace = (callable: Callable): boolean =>
			imported.file === undefined
				? this.parsed.get(callable.file)?.input.layer === imported.layer
				: callable.file.startsWith(imported.file.replace(/index\.ts$/, ''));
		return (this.functions.get(imported.name) ?? []).filter(inPlace);
	}

	/** The value an expression holds, as far as classes, objects of classes and known functions go. */
	private valueOf(expression: ts.Expression, scope: Scope): Value | undefined {
		if (
			ts.isParenthesizedExpression(expression) ||
			ts.isAsExpression(expression) ||
			ts.isNonNullExpression(expression) ||
			ts.isAwaitExpression(expression) ||
			ts.isSatisfiesExpression(expression) ||
			ts.isTypeAssertionExpression(expression)
		) {
			return this.valueOf(expression.expression, scope);
		}
		if (expression.kind === ts.SyntaxKind.ThisKeyword) {
			return (
				scope.owner &&
				merge({
					...emptyValue(),
					classes: new Set([scope.owner.name]),
					fields: new Map(this.props(scope.owner)),
				})
			);
		}
		if (ts.isIdentifier(expression)) {
			return (
				scope.env.get(expression.text) ??
				callableValue(this.functionNamed(scope.file, expression.text, scope.locals))
			);
		}
		if (ts.isPropertyAccessExpression(expression)) {
			if (expression.expression.kind === ts.SyntaxKind.ThisKeyword) {
				return scope.owner && this.member(scope.owner, expression.name.text);
			}
			const holder = this.valueOf(expression.expression, scope);
			const field = holder?.fields.get(expression.name.text);
			if (!holder || field) return field;
			const viaClasses = [...holder.classes].flatMap((name) =>
				this.classInfos(name).map((info) => this.member(info, expression.name.text)),
			);
			return merge(...viaClasses, callableValue([...holder.callables]));
		}
		if (ts.isNewExpression(expression)) {
			const name = expression.expression.getText();
			return classValue(this.classes.has(name) ? [name] : []);
		}
		if (ts.isObjectLiteralExpression(expression)) {
			const value = emptyValue();
			for (const property of expression.properties) {
				if (ts.isPropertyAssignment(property)) {
					const field = this.valueOf(property.initializer, scope);
					if (field) value.fields.set(property.name.getText(), field);
				} else if (ts.isShorthandPropertyAssignment(property)) {
					const field = this.valueOf(property.name, scope);
					if (field) value.fields.set(property.name.text, field);
				} else if (ts.isSpreadAssignment(property)) {
					for (const [key, field] of this.valueOf(property.expression, scope)?.fields ?? [])
						value.fields.set(key, field);
				}
			}
			return merge(value);
		}
		if (ts.isConditionalExpression(expression)) {
			return merge(this.valueOf(expression.whenTrue, scope), this.valueOf(expression.whenFalse, scope));
		}
		if (
			ts.isBinaryExpression(expression) &&
			[ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken].includes(expression.operatorToken.kind)
		) {
			return merge(this.valueOf(expression.left, scope), this.valueOf(expression.right, scope));
		}
		if (ts.isCallExpression(expression) && ts.isIdentifier(expression.expression)) {
			// A factory's result: using it runs the factory's code.
			return callableValue(this.functionNamed(scope.file, expression.expression.text, scope.locals));
		}
		return undefined;
	}

	private signature(env: ReadonlyMap<string, Value>): string {
		const describe = (value: Value): string => {
			const fields = [...value.fields].map(([key, field]) => `${key}:${describe(field)}`).sort();
			const callables = [...value.callables].map((callable) => callable.id).sort();
			return `${[...value.classes].sort().join(',')}{${fields.join(';')}}[${callables.join(',')}]`;
		};
		return [...env]
			.map(([key, value]) => `${key}=${describe(value)}`)
			.sort()
			.join('|');
	}

	/** Models named inside a top-level constant the code refers to, such as a table of models by kind. */
	private constantFacts(scope: Scope, name: string, found: Set<string>): void {
		if (scope.locals.has(name)) return;
		const imported = this.parsed.get(scope.file)?.imports.get(name);
		const file = imported?.file ?? scope.file;
		const constant = imported?.name ?? name;
		const initializer = this.constantsByFile.get(file)?.get(constant);
		if (!initializer) return;
		const key = `${file}#const:${constant}`;
		let facts = this.memo.get(key);
		if (!facts) {
			facts = new Set<string>();
			this.memo.set(key, facts);
			this.walk(initializer, { env: new Map(), file, locals: new Set() }, facts);
		}
		for (const collection of facts) found.add(collection);
	}

	/** Every name a callable declares (its parameters and the variables and parameters inside it). */
	private declaredNames(callable: Callable): Set<string> {
		const cached = this.localNames.get(callable);
		if (cached) return cached;
		const names = new Set<string>();
		const addBinding = (name: ts.BindingName): void => {
			if (ts.isIdentifier(name)) names.add(name.text);
			else for (const element of name.elements) if (ts.isBindingElement(element)) addBinding(element.name);
		};
		for (const parameter of callable.params) addBinding(parameter.name);
		const visit = (node: ts.Node): void => {
			if (ts.isVariableDeclaration(node) || ts.isParameter(node)) addBinding(node.name);
			if (ts.isFunctionDeclaration(node) && node.name) names.add(node.name.text);
			ts.forEachChild(node, visit);
		};
		if (callable.body) visit(callable.body);
		this.localNames.set(callable, names);
		return names;
	}

	/** The collections a callable reaches, given what its parameters hold. */
	private collectionsOf(callable: Callable, args: ReadonlyArray<Value | undefined> = []): Set<string> {
		const env = new Map<string, Value>(callable.closure);
		callable.params.forEach((parameter, index) => bindPattern(parameter.name, args[index], env));
		const key = `${callable.id}|${this.signature(env)}`;
		const cached = this.memo.get(key);
		if (cached) return cached;
		const found = new Set<string>();
		if (this.active.has(key)) return found;
		this.active.add(key);
		const scope: Scope = { env, file: callable.file, locals: this.declaredNames(callable) };
		if (callable.owner) scope.owner = callable.owner;
		if (callable.body) this.walk(callable.body, scope, found);
		this.active.delete(key);
		this.memo.set(key, found);
		return found;
	}

	/**
	 * What a class holds from the start: models its constructor or field initialisers name (a base repository handed
	 * its model in `super(OrderModel)`). Every call on the class counts them, since its methods reach them through
	 * `this`.
	 */
	private classFacts(className: string, found: Set<string>): void {
		for (const info of this.classInfos(className)) {
			const key = `${info.file}#${info.name}:class`;
			let facts = this.memo.get(key);
			if (!facts) {
				facts = new Set<string>();
				this.memo.set(key, facts);
				const scope: Scope = { owner: info, env: new Map(), file: info.file, locals: new Set() };
				for (const member of info.node.members) {
					if (ts.isConstructorDeclaration(member) || ts.isPropertyDeclaration(member)) {
						const start = ts.isConstructorDeclaration(member) ? member.body : member.initializer;
						if (start && !(ts.isExpression(start) && isFunctionValue(start)))
							this.walk(start, scope, facts);
					}
				}
				this.classFacts(info.extendsName ?? '', facts);
			}
			for (const collection of facts) found.add(collection);
		}
	}

	private reachClass(
		className: string,
		method: string | undefined,
		args: ReadonlyArray<Value | undefined>,
		found: Set<string>,
	): void {
		this.classFacts(className, found);
		const callables = method === undefined ? this.allMethods(className) : this.method(className, method);
		for (const callable of callables) this.reach(callable, method === undefined ? [] : args, found);
	}

	private reach(callable: Callable, args: ReadonlyArray<Value | undefined>, found: Set<string>): void {
		for (const collection of this.collectionsOf(callable, args)) found.add(collection);
	}

	/** Calls `method` on everything a value holds; with no method, everything the value can do. */
	private reachValue(
		value: Value | undefined,
		method: string | undefined,
		args: ReadonlyArray<Value | undefined>,
		found: Set<string>,
	): void {
		if (!value) return;
		for (const name of value.classes) this.reachClass(name, method, args, found);
		for (const callable of value.callables) this.reach(callable, [], found);
		const fields = method === undefined ? [...value.fields.values()] : [value.fields.get(method)];
		for (const field of fields) this.reachValue(field, undefined, [], found);
	}

	/** Follows a call; says whether the callee was one this walk knows. */
	private followCall(node: ts.CallExpression, scope: Scope, found: Set<string>): boolean {
		const args = node.arguments.map((argument) => this.valueOf(argument, scope));
		const callee = node.expression;
		if (ts.isIdentifier(callee)) {
			const functions = [
				...(scope.env.get(callee.text)?.callables ?? this.functionNamed(scope.file, callee.text, scope.locals)),
			];
			for (const callable of functions) this.reach(callable, args, found);
			return functions.length > 0;
		}
		if (!ts.isPropertyAccessExpression(callee)) return false;
		const method = callee.name.text;
		if (callee.expression.kind === ts.SyntaxKind.ThisKeyword && scope.owner) {
			const own = this.method(scope.owner.name, method);
			for (const callable of own) this.reach(callable, args, found);
			if (own.length > 0) return true;
			const prop = this.props(scope.owner).get(method);
			this.reachValue(prop, undefined, args, found);
			return prop !== undefined;
		}
		const receiver = this.valueOf(callee.expression, scope);
		this.reachValue(receiver, method, args, found);
		return receiver !== undefined;
	}

	private walk(node: ts.Node, scope: Scope, found: Set<string>): void {
		const next = (child: ts.Node): void => this.walk(child, scope, found);
		if (ts.isIdentifier(node)) {
			// `x.status` and `{ status: … }` name a property, not a constant or a model.
			const parent = node.parent;
			if ((ts.isPropertyAccessExpression(parent) || ts.isPropertyAssignment(parent)) && parent.name === node)
				return;
			this.constantFacts(scope, node.text, found);
			const collection = this.models.get(node.text);
			if (collection) found.add(collection);
		} else if (ts.isPropertyAccessExpression(node) && node.expression.getText() === 'COLLECTION_NAMES') {
			const collection = this.namedCollections.get(node.name.text);
			if (collection) found.add(collection);
		} else if (ts.isVariableDeclaration(node)) {
			ts.forEachChild(node, next);
			bindPattern(node.name, node.initializer && this.valueOf(node.initializer, scope), scope.env);
		} else if (ts.isCallExpression(node)) {
			if (!this.followCall(node, scope, found)) {
				// Handed to code this walk cannot see, a value may have anything done to it.
				for (const argument of node.arguments)
					this.reachValue(this.valueOf(argument, scope), undefined, [], found);
			}
			ts.forEachChild(node, next);
		} else if (ts.isNewExpression(node)) {
			const args = (node.arguments ?? []).map((argument) => this.valueOf(argument, scope));
			for (const info of this.classInfos(node.expression.getText())) {
				if (info.constructorCallable) this.reach(info.constructorCallable, args, found);
			}
			ts.forEachChild(node, next);
		} else if (
			ts.isPropertyAccessExpression(node) &&
			node.expression.kind === ts.SyntaxKind.ThisKeyword &&
			scope.owner &&
			!(ts.isCallExpression(node.parent) && node.parent.expression === node)
		) {
			// A method handed on as a callback: `.then(this.finish)`.
			for (const callable of this.method(scope.owner.name, node.name.text)) this.reach(callable, [], found);
		} else {
			ts.forEachChild(node, next);
		}
	}

	/** Every route a controller declares, with the collections its handler reaches. */
	routes(): RouteUse[] {
		const routes: RouteUse[] = [];
		for (const info of [...this.classes.values()].flat()) {
			const controller = decoratorCalls(info.node).find((call) => call.name === 'Controller');
			if (info.layer !== 'api' || !controller) continue;
			for (const [handler, callable] of info.methods) {
				const member = info.node.members.find(
					(candidate) => nameOf(candidate.name) === handler,
				) as ts.MethodDeclaration;
				for (const call of decoratorCalls(member)) {
					const method = HTTP_DECORATORS[call.name];
					if (!method) continue;
					const collections = this.collectionsOf(callable);
					for (const prefix of pathStrings(controller.args[0])) {
						for (const path of pathStrings(call.args[0])) {
							routes.push({
								method,
								path: routePath(prefix, path),
								controller: info.name,
								handler,
								collections,
							});
						}
					}
				}
			}
		}
		return routes;
	}

	/** Background work: timers in API services, and the handlers of the worker's job queue. */
	jobs(): JobUse[] {
		const schedules = this.schedules();
		const jobs: JobUse[] = [];
		for (const file of this.files.filter((candidate) => candidate.input.layer === 'api')) {
			const constants = constantsOf(file.source);
			const visit = (node: ts.Node, owner: ClassInfo | undefined): void => {
				const inside = ts.isClassDeclaration(node)
					? this.classInfos(node.name?.text ?? '').find((candidate) => candidate.node === node)
					: owner;
				if (ts.isCallExpression(node) && node.expression.getText() === 'setInterval' && owner) {
					jobs.push(...this.timerJobs(node, owner, constants));
				}
				if (
					ts.isVariableDeclaration(node) &&
					/JobHandlers$/.test(node.type?.getText() ?? '') &&
					node.initializer &&
					ts.isObjectLiteralExpression(node.initializer)
				) {
					jobs.push(...this.handlerJobs(file, node, node.initializer, schedules));
				}
				ts.forEachChild(node, (child) => visit(child, inside));
			};
			visit(file.source, undefined);
		}
		return jobs;
	}

	/** `setInterval(() => void this.sweep(), SWEEP_MS)` in a service: one job per method the timer calls. */
	private timerJobs(
		node: ts.CallExpression,
		owner: ClassInfo,
		constants: ReadonlyMap<string, ts.Expression>,
	): JobUse[] {
		const [callback, interval] = node.arguments;
		const every = interval && evaluateNumber(interval, constants);
		const called = new Set<string>();
		const findThisCall = (inner: ts.Node): void => {
			if (
				ts.isCallExpression(inner) &&
				ts.isPropertyAccessExpression(inner.expression) &&
				inner.expression.expression.kind === ts.SyntaxKind.ThisKeyword
			) {
				called.add(inner.expression.name.text);
			}
			ts.forEachChild(inner, findThisCall);
		};
		if (callback) findThisCall(callback);
		return [...called].map((method) => {
			const collections = new Set<string>();
			this.reachClass(owner.name, method, [], collections);
			return {
				name: `${owner.name}.${method}`,
				schedule: every === undefined ? 'on a timer' : everyWords(every),
				collections,
			};
		});
	}

	/** Each handler of a `…JobHandlers` object, seeing the variables declared before it in the function around it. */
	private handlerJobs(
		file: ParsedFile,
		declaration: ts.VariableDeclaration,
		handlers: ts.ObjectLiteralExpression,
		schedules: ReadonlyMap<string, string>,
	): JobUse[] {
		let enclosing: ts.Node = declaration;
		while (!ts.isFunctionLike(enclosing) && !ts.isSourceFile(enclosing)) enclosing = enclosing.parent;
		const statements = ts.isSourceFile(enclosing)
			? enclosing.statements
			: ((enclosing as ts.FunctionLikeDeclaration).body as ts.Block).statements;
		const closure = new Map<string, Value>();
		const scope: Scope = { env: closure, file: file.input.file, locals: new Set() };
		for (const statement of statements.filter((candidate) => candidate.end <= declaration.pos)) {
			if (!ts.isVariableStatement(statement)) continue;
			for (const variable of statement.declarationList.declarations) {
				bindPattern(variable.name, variable.initializer && this.valueOf(variable.initializer, scope), closure);
			}
		}
		const jobs: JobUse[] = [];
		for (const property of handlers.properties) {
			const name = nameOf(property.name);
			const fn = ts.isMethodDeclaration(property)
				? property
				: ts.isPropertyAssignment(property) && isFunctionValue(property.initializer)
					? property.initializer
					: undefined;
			if (!name || !fn) continue;
			const callable: Callable = {
				id: `${file.input.file}#job:${name}`,
				file: file.input.file,
				params: fn.parameters,
				body: fn.body,
				closure,
			};
			jobs.push({
				name,
				schedule: schedules.get(name) ?? 'when queued',
				collections: this.collectionsOf(callable),
			});
		}
		return jobs;
	}

	/** `upsertJobScheduler('name', { every } | { pattern })` calls in the queue adapter. */
	private schedules(): Map<string, string> {
		const schedules = new Map<string, string>();
		for (const file of this.files.filter((candidate) => candidate.input.layer === 'queue')) {
			const constants = constantsOf(file.source);
			const visit = (node: ts.Node): void => {
				ts.forEachChild(node, visit);
				if (!ts.isCallExpression(node) || !node.expression.getText().endsWith('.upsertJobScheduler')) return;
				const [nameArgument, repeat] = node.arguments;
				if (
					!nameArgument ||
					!ts.isStringLiteralLike(nameArgument) ||
					!repeat ||
					!ts.isObjectLiteralExpression(repeat)
				) {
					return;
				}
				for (const property of repeat.properties) {
					if (!ts.isPropertyAssignment(property)) continue;
					const key = property.name.getText();
					const every = key === 'every' ? evaluateNumber(property.initializer, constants) : undefined;
					if (every !== undefined) schedules.set(nameArgument.text, everyWords(every));
					if (key === 'pattern' && ts.isStringLiteralLike(property.initializer)) {
						schedules.set(nameArgument.text, cronWords(property.initializer.text));
					}
				}
			};
			visit(file.source);
		}
		return schedules;
	}
}
