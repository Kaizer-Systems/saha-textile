import * as contracts from '@saha-textile/contracts';
import { z, type ZodType } from 'zod';

/** A JSON Schema object as zod writes it for OpenAPI 3.0. */
export type JsonSchema = Record<string, unknown>;

const COMPONENTS = '#/components/schemas/';
/** The suffix for a contract whose answer reads differently from what it accepts (defaults filled in). */
const OUTPUT_SUFFIX = 'Output';
const SAFE_INTEGER = Number.MAX_SAFE_INTEGER;

type Io = 'input' | 'output';

/**
 * Tidies what zod writes so the reference reads like documentation: a `format` already says what
 * an ISO date or an email is, so its long checking pattern goes, and the safe-integer bounds every
 * `.int()` carries say nothing a reader needs. zod marks every answer object closed
 * (`additionalProperties: false`) and no request object, which alone would publish each shape twice.
 */
function tidy(schema: JsonSchema): void {
	if (schema.format && schema.pattern) delete schema.pattern;
	if (schema.minimum === -SAFE_INTEGER) delete schema.minimum;
	if (schema.maximum === SAFE_INTEGER) delete schema.maximum;
	if (schema.additionalProperties === false) delete schema.additionalProperties;
}

/** Every `$ref` target named in a schema, by component name. */
function refsIn(value: unknown, found = new Set<string>()): Set<string> {
	if (Array.isArray(value)) for (const item of value) refsIn(item, found);
	else if (value && typeof value === 'object') {
		for (const [key, inner] of Object.entries(value)) {
			if (key === '$ref' && typeof inner === 'string') found.add(inner.slice(COMPONENTS.length));
			else refsIn(inner, found);
		}
	}
	return found;
}

/** A copy of a schema with each `$ref` to a name in `renamed` pointed at that name plus the suffix. */
function withRenamedRefs(value: unknown, renamed: ReadonlySet<string>): unknown {
	if (Array.isArray(value)) return value.map((item) => withRenamedRefs(item, renamed));
	if (!value || typeof value !== 'object') return value;
	return Object.fromEntries(
		Object.entries(value).map(([key, inner]) => {
			if (key !== '$ref') return [key, withRenamedRefs(inner, renamed)];
			const name = String(inner).slice(COMPONENTS.length);
			return [key, renamed.has(name) ? `${COMPONENTS}${name}${OUTPUT_SUFFIX}` : inner];
		}),
	);
}

/**
 * The shapes of the document, in one place (portal brief A2).
 *
 * Every zod schema `@saha-textile/contracts` exports is known by its export name, so a request
 * checked with `new ZodValidationPipe(AdminLoginRequest)` reads as `AdminLoginRequest` in the
 * reference, and a contract used inside another becomes a `$ref` rather than a copy. A schema a
 * route builds for itself (`Contract.pick(…)`, or a small local one) gets a name from the
 * operation that uses it. zod 4 writes the JSON Schema (`z.toJSONSchema`, OpenAPI 3.0 target):
 * requests as zod accepts them (`io: input`), answers as zod gives them back (`io: output`). Only
 * the shapes some operation reaches are published.
 */
export class SchemaBook {
	private readonly registry = z.registry<{ id: string }>();
	private readonly names = new Map<ZodType, string>();
	private readonly converted = new Map<Io, Record<string, JsonSchema>>();
	private readonly wanted = { input: new Set<string>(), output: new Set<string>() };

	constructor(exported: Record<string, unknown> = contracts) {
		for (const [name, value] of Object.entries(exported)) {
			if (value instanceof z.ZodType) this.name(value, name);
		}
	}

	/** The component name of a schema, naming it `fallback` if nothing has named it yet. */
	name(schema: ZodType, fallback: string): string {
		const known = this.names.get(schema);
		if (known) return known;
		this.names.set(schema, fallback);
		this.registry.add(schema, { id: fallback });
		this.converted.clear();
		return fallback;
	}

	private convert(io: Io): Record<string, JsonSchema> {
		const cached = this.converted.get(io);
		if (cached) return cached;
		const { schemas } = z.toJSONSchema(this.registry, {
			target: 'openapi-3.0',
			io,
			unrepresentable: 'any',
			cycles: 'ref',
			reused: 'inline',
			uri: (id) => `${COMPONENTS}${id}`,
			override: ({ jsonSchema }) => tidy(jsonSchema as JsonSchema),
		});
		const clean = Object.fromEntries(
			Object.entries(schemas).map(([id, schema]) => {
				const { $schema: _schema, $id: _id, ...rest } = schema as JsonSchema;
				return [id, rest];
			}),
		);
		this.converted.set(io, clean);
		return clean;
	}

	/**
	 * The names whose answer shape differs from their request shape, directly or through a shape
	 * they contain; each is published twice, the answer under `<name>Output`.
	 */
	private differing(): Set<string> {
		const input = this.convert('input');
		const output = this.convert('output');
		const differ = new Set(
			Object.keys(output).filter((id) => JSON.stringify(output[id]) !== JSON.stringify(input[id])),
		);
		for (let grew = true; grew;) {
			grew = false;
			for (const id of Object.keys(output)) {
				if (differ.has(id)) continue;
				if ([...refsIn(output[id])].some((ref) => differ.has(ref))) {
					differ.add(id);
					grew = true;
				}
			}
		}
		return differ;
	}

	/** A reference to a schema as a request carries it. */
	requestRef(schema: ZodType, fallback: string): JsonSchema {
		const id = this.name(schema, fallback);
		this.wanted.input.add(id);
		return { $ref: `${COMPONENTS}${id}` };
	}

	/** A reference to a schema as an answer carries it (filled in after every route is read). */
	responseRef(schema: ZodType, fallback: string): JsonSchema {
		const id = this.name(schema, fallback);
		this.wanted.output.add(id);
		return { $ref: `${COMPONENTS}${id}` };
	}

	/** A request shape itself, for spreading an object's fields out as query or path parameters. */
	requestShape(schema: ZodType, fallback: string): JsonSchema {
		const id = this.name(schema, fallback);
		const shape = this.convert('input')[id] as JsonSchema;
		for (const ref of refsIn(shape)) this.wanted.input.add(ref);
		return shape;
	}

	/** Whether a request may leave this input out altogether. */
	static optional(schema: ZodType): boolean {
		return schema.safeParse(undefined).success;
	}

	/**
	 * The published components, and how to point answer references at them: every shape an
	 * operation reaches, with the shapes inside them, requests and answers apart where they differ.
	 */
	components(): { schemas: Record<string, JsonSchema>; answer: (ref: JsonSchema) => JsonSchema } {
		const input = this.convert('input');
		const output = this.convert('output');
		const differ = this.differing();
		const schemas: Record<string, JsonSchema> = {};
		const visit = (id: string, io: Io): void => {
			const published = io === 'output' && differ.has(id) ? `${id}${OUTPUT_SUFFIX}` : id;
			if (schemas[published]) return;
			const shape = io === 'output' ? (withRenamedRefs(output[id], differ) as JsonSchema) : input[id];
			schemas[published] = shape as JsonSchema;
			for (const ref of refsIn(io === 'output' ? output[id] : input[id])) visit(ref, io);
		};
		for (const id of this.wanted.input) visit(id, 'input');
		for (const id of this.wanted.output) visit(id, 'output');
		const sorted = Object.fromEntries(Object.entries(schemas).sort(([a], [b]) => a.localeCompare(b)));
		return { schemas: sorted, answer: (ref) => withRenamedRefs(ref, differ) as JsonSchema };
	}
}
