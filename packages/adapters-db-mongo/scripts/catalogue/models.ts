import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { Schema, SchemaType } from 'mongoose';

/** The part of a Mongoose model the catalogue reads. */
export type CatalogueModel = {
	modelName: string;
	collection: { collectionName: string };
	schema: Schema;
};

/** One model found among the package's exports, with the name it is exported under. */
export type ExportedModel = { exportName: string; model: CatalogueModel };

export type CatalogueField = {
	/** `lines[].variantId` for a field inside a list of sub-documents, `shipping.weightGrams` inside one. */
	path: string;
	type: string;
	elementType?: string;
	required: boolean;
	select: 'included' | 'excluded-by-default';
	default: unknown;
	enum: unknown[];
	temporaryShape: boolean;
	sensitive: boolean;
	/** Set for fields read from a sub-document's schema; the example document leaves them to their parent. */
	nested: boolean;
};

type SchemaTypeInside = SchemaType & {
	embeddedSchemaType?: SchemaType;
	caster?: SchemaType;
	schema?: Schema;
};

function isCatalogueModel(value: unknown): value is CatalogueModel {
	return typeof value === 'function' && 'schema' in value && 'collection' in value && 'modelName' in value;
}

/** Every Mongoose model among the exports, found rather than listed, so a new model cannot be left out. */
export function exportedModels(exports: Record<string, unknown>): ExportedModel[] {
	return Object.entries(exports)
		.filter((entry): entry is [string, CatalogueModel] => entry[0].endsWith('Model') && isCatalogueModel(entry[1]))
		.map(([exportName, model]) => ({ exportName, model }))
		.sort((left, right) =>
			left.model.collection.collectionName.localeCompare(right.model.collection.collectionName),
		);
}

/**
 * Where each model is declared: the file in `src/models` holding `export const <name> =`. Read from the source so the
 * catalogue's "Source" line can never point at a file the model has left.
 */
export function modelSourceFiles(modelsDirectory: string, relativeRoot: string): Map<string, string> {
	const sources = new Map<string, string>();
	const files = readdirSync(modelsDirectory)
		.filter((file) => file.endsWith('.ts') && file !== 'index.ts')
		.sort();
	for (const file of files) {
		const text = readFileSync(join(modelsDirectory, file), 'utf8');
		for (const match of text.matchAll(/export const (\w+Model)\b/g)) {
			sources.set(match[1] as string, `${relativeRoot}/${file}`);
		}
	}
	return sources;
}

function printableDefault(value: unknown): unknown {
	if (typeof value === 'function') return '<generated>';
	if (value instanceof Date) return value.toISOString();
	return value;
}

function enumValues(options: Record<string, unknown>): unknown[] {
	const values = options.enum;
	return Array.isArray(values) ? values.filter((value) => typeof value !== 'undefined') : [];
}

/** The element type of a list. Mongoose 9 keeps it on `embeddedSchemaType`; older releases used `caster`. */
function arrayElementType(schemaType: SchemaTypeInside): string | undefined {
	return (schemaType.embeddedSchemaType ?? schemaType.caster)?.instance;
}

/** The schema inside a sub-document field or a list of sub-documents, if the field has one. */
function innerSchema(schemaType: SchemaTypeInside): Schema | undefined {
	return schemaType.schema;
}

function compileField(path: string, schemaType: SchemaTypeInside, nested: boolean): CatalogueField {
	const options = schemaType.options as Record<string, unknown>;
	const elementType =
		innerSchema(schemaType) && schemaType.instance === 'Array' ? 'Embedded' : arrayElementType(schemaType);
	return {
		path,
		type: schemaType.instance,
		...(elementType ? { elementType } : {}),
		required: Boolean(options.required),
		select: options.select === false ? 'excluded-by-default' : 'included',
		default: printableDefault(options.default),
		enum: enumValues(options),
		temporaryShape: schemaType.instance === 'Mixed' || (schemaType.instance === 'Array' && elementType === 'Mixed'),
		sensitive: options.select === false,
		nested,
	};
}

/**
 * Every field of a schema, including the fields inside its sub-documents: `lines[].variantId` for a list of
 * sub-documents, `shipping.weightGrams` for a single one. Sub-document ids (`lines[]._id`) are left out.
 */
export function compileFields(schema: Schema, prefix = '', nested = false): CatalogueField[] {
	const fields: CatalogueField[] = [];
	for (const [path, schemaType] of Object.entries(schema.paths) as Array<[string, SchemaTypeInside]>) {
		if (path === '__v' || (nested && path === '_id')) continue;
		const fullPath = `${prefix}${path}`;
		fields.push(compileField(fullPath, schemaType, nested));
		const inside = innerSchema(schemaType);
		if (inside) {
			const childPrefix = schemaType.instance === 'Array' ? `${fullPath}[].` : `${fullPath}.`;
			fields.push(...compileFields(inside, childPrefix, true));
		}
	}
	return fields;
}

function syntheticValue(field: CatalogueField, fields: readonly CatalogueField[]): unknown {
	if (field.path === '_id') return '<document-id>';
	if (typeof field.default !== 'undefined' && field.default !== '<generated>') return field.default;
	if (field.enum.length > 0) return field.enum[0];
	switch (field.type) {
		case 'Array':
			return [];
		case 'Boolean':
			return false;
		case 'Date':
			return '2026-01-01T00:00:00.000Z';
		case 'Embedded':
			return Object.fromEntries(
				fields
					.filter((child) => child.path.startsWith(`${field.path}.`) && !child.sensitive)
					.filter((child) => !child.path.slice(field.path.length + 1).includes('.'))
					.map((child) => [child.path.slice(field.path.length + 1), syntheticValue(child, fields)]),
			);
		case 'Mixed':
			return '<shape pending>';
		case 'Number':
			return 0;
		default:
			return `<${field.path}>`;
	}
}

/**
 * An example document made from the field list alone. Fields that are not returned by default (hashes, tokens,
 * private contact details) are left out, and the build stops if one ever slips through.
 */
export function exampleDocument(modelName: string, fields: readonly CatalogueField[]): Record<string, unknown> {
	const example = Object.fromEntries(
		fields
			.filter((field) => !field.sensitive && !field.nested)
			.map((field) => [field.path, syntheticValue(field, fields)]),
	);
	const leaked = fields.filter((field) => field.sensitive && !field.nested && Object.hasOwn(example, field.path));
	if (leaked.length > 0) {
		throw new Error(
			`${modelName} example document contains hidden fields: ${leaked.map((field) => field.path).join(', ')}`,
		);
	}
	return example;
}

export type CompiledIndex = { keys: Record<string, unknown>; options: Record<string, unknown> };

export function compileIndexes(schema: Schema): CompiledIndex[] {
	return schema.indexes().map(([keys, options]) => ({
		keys: keys as Record<string, unknown>,
		options: options as Record<string, unknown>,
	}));
}

/** What a collection still lacks before the catalogue can describe it. */
export type MissingPiece = { collection: string; model: string; missing: string };

/**
 * C1: every collection is described, or the build stops naming what is missing. Collections need a one-line note
 * and a place on the map; notes left for collections that no longer exist are named too.
 */
export function assertComplete(input: {
	models: readonly ExportedModel[];
	notes: Readonly<Record<string, string>>;
	sources: ReadonlyMap<string, string>;
	clusterOf: (collection: string) => string | undefined;
	notesFile: string;
	clusterHelp: string;
}): void {
	const missing: MissingPiece[] = [];
	const collections = new Set<string>();
	for (const { exportName, model } of input.models) {
		const collection = model.collection.collectionName;
		collections.add(collection);
		const add = (text: string) => missing.push({ collection, model: exportName, missing: text });
		if (!input.notes[collection]?.trim()) add(`a one-line description in ${input.notesFile}`);
		if (!input.clusterOf(collection)) add(`a place on the map: ${input.clusterHelp}`);
		if (!input.sources.has(exportName)) add('a source file: no `export const` for it in src/models');
	}
	const stale = Object.keys(input.notes)
		.filter((collection) => !collections.has(collection))
		.sort();
	if (missing.length === 0 && stale.length === 0) return;
	const lines = [
		`The database catalogue is incomplete (${missing.length} missing, ${stale.length} left over). Nothing was built.`,
		...missing.map((piece) => `  - ${piece.collection} (${piece.model}) needs ${piece.missing}`),
		...stale.map((collection) => `  - ${collection} is described in ${input.notesFile} but no model writes to it`),
	];
	throw new Error(lines.join('\n'));
}
