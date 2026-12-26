import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
	ALLOWLIST,
	METHODS,
	PACKAGE,
	REGISTRIES,
	RULES,
	analyse,
	compare,
	isDropped,
	programFor,
	readAllowlist,
	registryFindings,
	strictQueryApplies,
} from './check-query-fields.mjs';

/**
 * The query-fields guard: what Mongoose does with a filter key the schema does not declare (the facts the guard
 * stands on, asked of Mongoose itself), and what the guard reads out of source code. The models here are made in the
 * test; the sources are held in memory beside the adapter's own, so `mongoose` resolves as it does there.
 */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const requireFromPackage = createRequire(join(ROOT, PACKAGE, 'package.json'));
const mongoose = requireFromPackage('mongoose');
const { Schema } = mongoose;
const folders = [];
after(() => folders.forEach((folder) => rmSync(folder, { recursive: true, force: true })));

/* ------------------------------------------------------------------------------------------------ the models */

const make = (name, schema) => mongoose.models[name] ?? mongoose.model(name, schema);

/** A strict schema with every kind of path the guard must judge. */
const Thing = make(
	'QfThing',
	new Schema(
		{
			_id: { type: String, required: true },
			name: { type: String },
			count: { type: Number },
			address: { city: { type: String }, pin: { type: String } },
			lines: [new Schema({ sku: { type: String }, tags: { type: [String] } }, { _id: false })],
			meta: { type: Schema.Types.Mixed },
			labels: { type: Map, of: String },
			parts: { type: [Schema.Types.Mixed] },
		},
		{ collection: 'qfThings', timestamps: true },
	),
);
/** Free-form documents (`strict: false`) that still take the connection's strictQuery: the dangerous kind. */
const Loose = make(
	'QfLoose',
	new Schema({ _id: { type: String }, title: { type: String } }, { collection: 'qfLoose', strict: false }),
);
/** A schema that sets strictQuery off itself: no filter of its is ever dropped. */
const Free = make(
	'QfFree',
	new Schema({ _id: { type: String } }, { collection: 'qfFree', strict: false, strictQuery: false }),
);
/** The same, but its lines have a schema of their own that does not say it: a field of a line can still be dropped. */
const FreeLines = make(
	'QfFreeLines',
	new Schema(
		{
			_id: { type: String },
			lines: [new Schema({ variantId: { type: String } }, { _id: false, strict: false })],
			rows: [new Schema({ code: { type: String } }, { _id: false, strict: false, strictQuery: false })],
		},
		{ collection: 'qfFreeLines', strict: false, strictQuery: false },
	),
);
const Shape = make(
	'QfShape',
	new Schema({ _id: String, label: String }, { collection: 'qfShapes', discriminatorKey: 'kind' }),
);
if (!Shape.discriminators?.circle) Shape.discriminator('circle', new Schema({ radius: Number }));

const MODELS_FILE = join(ROOT, PACKAGE, 'src/__query_fields_fixture__/models.ts');
const QUERIES_FILE = join(ROOT, PACKAGE, 'src/__query_fields_fixture__/queries.ts');
const MODELS_SOURCE = `
import { type Model, Schema, model } from 'mongoose';
export interface ThingDoc { _id: string; name?: string; count?: number; ghostInType?: string }
export interface LooseDoc { _id: string; title?: string }
export interface LinesDoc { _id: string; lines?: unknown[] }
export const ThingModel: Model<ThingDoc> = model<ThingDoc>('QfThing', new Schema<ThingDoc>({}));
export const LooseModel: Model<LooseDoc> = model<LooseDoc>('QfLoose', new Schema<LooseDoc>({}));
export const FreeModel: Model<LooseDoc> = model<LooseDoc>('QfFree', new Schema<LooseDoc>({}));
export const FreeLinesModel: Model<LinesDoc> = model<LinesDoc>('QfFreeLines', new Schema<LinesDoc>({}));
export const ShapeModel: Model<LooseDoc> = model<LooseDoc>('QfShape', new Schema<LooseDoc>({}));
`;
const BINDINGS = {
	ThingModel: Thing,
	LooseModel: Loose,
	FreeModel: Free,
	FreeLinesModel: FreeLines,
	ShapeModel: Shape,
};
const models = {
	mongoose,
	lists: [],
	resolve: (file, name) => (file === MODELS_FILE ? (BINDINGS[name] ?? null) : null),
};

/** The guard's reading of `body` (a module that imports the fixture models). */
function read(body) {
	const source = `import type { Model } from 'mongoose';\nimport { FreeLinesModel, FreeModel, LooseModel, ShapeModel, ThingModel, type ThingDoc } from './models';\nvoid [FreeLinesModel, FreeModel, LooseModel, ShapeModel, ThingModel];\ntype Use = ThingDoc | Model<ThingDoc>;\nexport type { Use };\n${body}`;
	const overlay = new Map([
		[MODELS_FILE, MODELS_SOURCE],
		[QUERIES_FILE, source],
	]);
	const files = [MODELS_FILE, QUERIES_FILE];
	return analyse(programFor(files, ROOT, overlay), files, models, ROOT);
}

/** `rule model.method key` of each finding. */
const brief = (body) =>
	read(body).findings.map(
		(finding) => `${finding.rule} ${finding.model ?? '?'}.${finding.method}${finding.key ? ` ${finding.key}` : ''}`,
	);

/* ------------------------------------------------------------------------------------------------ Mongoose's facts */

describe('what Mongoose does with a filter key while strictQuery is on', () => {
	const kept = (model, key, within) => !isDropped(mongoose, model, key, within);

	test('an undeclared path is dropped; the query then matches every document', () => {
		mongoose.set('strictQuery', true);
		const query = Thing.deleteMany({ nope: 'x' });
		query.cast();
		assert.deepEqual(query.getFilter(), {});
		assert.equal(isDropped(mongoose, Thing, 'nope'), true);
		assert.equal(isDropped(mongoose, Loose, 'placedWith'), true);
	});

	test('declared paths are kept: plain, nested, an array of subdocuments, by index, Mixed, Map, _id, timestamps', () => {
		for (const key of [
			'name',
			'address.city',
			'address',
			'lines',
			'lines.sku',
			'lines.0.sku',
			'lines.tags',
			'meta',
			'meta.any.depth',
			'labels.en',
			'parts.0',
			'parts.any.depth',
			'_id',
			'createdAt',
			'updatedAt',
			'__v',
		])
			assert.equal(kept(Thing, key), true, key);
	});

	test('an undeclared path under a declared one is dropped, unless what is above it is free-form', () => {
		assert.equal(kept(Thing, 'address.street'), false);
		assert.equal(kept(Thing, 'lines.nope'), false);
		// Under a declared leaf (a String here) Mongoose keeps the rest of the path as written.
		assert.equal(kept(Thing, 'name.first'), true);
		assert.equal(kept(Thing, 'sku', 'lines'), true);
		assert.equal(kept(Thing, 'nope', 'lines'), false);
		// Inside a Mixed array's $elemMatch nothing is declared, so nothing is dropped.
		assert.equal(kept(Thing, 'anything', 'parts'), true);
	});

	test('a discriminator child path is kept on the base model only with its kind in the filter', () => {
		mongoose.set('strictQuery', true);
		const withKind = Shape.find({ kind: 'circle', radius: 2 });
		withKind.cast();
		assert.deepEqual(Object.keys(withKind.getFilter()).sort(), ['kind', 'radius']);
		assert.equal(isDropped(mongoose, Shape, 'radius'), true);
	});

	test('a schema or a query that says strictQuery false keeps everything', () => {
		assert.equal(strictQueryApplies(Free), false);
		assert.equal(strictQueryApplies(Loose), true);
		mongoose.set('strictQuery', true);
		const free = Free.find({ anything: 1 });
		free.cast();
		assert.deepEqual(free.getFilter(), { anything: 1 });
		const said = Loose.find({ anything: 1 }).setOptions({ strictQuery: false });
		said.cast();
		assert.deepEqual(said.getFilter(), { anything: 1 });
	});

	test("a path into a list with a schema of its own follows that schema's setting, not the model's", () => {
		assert.equal(strictQueryApplies(FreeLines), true);
		mongoose.set('strictQuery', true);
		const search = FreeLines.find({ $or: [{ number: 'x' }, { 'lines.sku': 'x' }], 'rows.any': 1 });
		search.cast();
		assert.deepEqual(search.getFilter(), { $or: [{ number: 'x' }], 'rows.any': 1 });
		for (const [key, within, dropped] of [
			['anything', null, false],
			['lines.variantId', null, false],
			['lines.sku', null, true],
			['sku', 'lines', true],
			['rows.any', null, false],
			['any', 'rows', false],
		])
			assert.equal(isDropped(mongoose, FreeLines, key, within), dropped, `${within ?? ''} ${key}`);
		const said = FreeLines.find({ 'lines.sku': 'x' }).setOptions({ strictQuery: false });
		said.cast();
		assert.deepEqual(said.getFilter(), { 'lines.sku': 'x' });
	});

	test('isDropped leaves the connection setting as it found it', () => {
		mongoose.set('strictQuery', false);
		assert.equal(isDropped(mongoose, Thing, 'nope'), true);
		assert.equal(mongoose.get('strictQuery'), false);
		mongoose.set('strictQuery', true);
	});

	test("an aggregation's $match is sent as written, so the guard does not read pipelines", () => {
		mongoose.set('strictQuery', true);
		assert.deepEqual(Loose.aggregate([{ $match: { placedWith: 'onAccount' } }]).pipeline(), [
			{ $match: { placedWith: 'onAccount' } },
		]);
	});

	test("a bulkWrite filter is cast with the schema's own setting, never the connection's, so it is kept", async () => {
		mongoose.set('strictQuery', true);
		const castBulkWrite = requireFromPackage('mongoose/lib/helpers/model/castBulkWrite');
		const update = { updateOne: { filter: { nope: 'x', title: 'a' }, update: { $set: { title: 'b' } } } };
		const remove = { deleteMany: { filter: { nope: 'x' } } };
		for (const operation of [update, remove])
			await new Promise((done, fail) =>
				castBulkWrite(Loose, operation, {})((error) => (error ? fail(error) : done())),
			);
		assert.deepEqual(update.updateOne.filter, { nope: 'x', title: 'a' });
		assert.deepEqual(remove.deleteMany.filter, { nope: 'x' });
	});
});

/* ------------------------------------------------------------------------------------------------ reading sources */

describe('queries the guard reads', () => {
	test('a literal filter: each undeclared key is named, on every query method', () => {
		assert.deepEqual(
			brief(`
				export const a = () => ThingModel.find({ name: 'a', nope: 1 });
				export const b = () => ThingModel.findOne({ nope: 1 });
				export const c = () => ThingModel.updateOne({ nope: 1 }, { $set: { name: 'x' } });
				export const d = () => ThingModel.updateMany({ nope: 1 }, { $set: { name: 'x' } });
				export const e = () => ThingModel.deleteOne({ nope: 1 });
				export const f = () => ThingModel.deleteMany({ nope: 1 });
				export const g = () => ThingModel.countDocuments({ nope: 1 });
				export const h = () => ThingModel.distinct('name', { nope: 1 });
				export const i = () => ThingModel.exists({ nope: 1 });
				export const j = () => ThingModel.findOneAndUpdate({ nope: 1 }, { $set: { name: 'x' } }, { upsert: true });
				export const k = () => ThingModel.findOneAndDelete({ nope: 1 });
				export const l = () => ThingModel.replaceOne({ nope: 1 }, { _id: 'a' });
				export const m = () => ThingModel.where({ nope: 1 });
				export const n = () => LooseModel.find({ placedWith: 'onAccount', title: 'a' });
			`),
			[
				'dropped QfThing.find nope',
				'dropped QfThing.findOne nope',
				'dropped QfThing.updateOne nope',
				'dropped QfThing.updateMany nope',
				'dropped QfThing.deleteOne nope',
				'dropped QfThing.deleteMany nope',
				'dropped QfThing.countDocuments nope',
				'dropped QfThing.distinct nope',
				'dropped QfThing.exists nope',
				'dropped QfThing.findOneAndUpdate nope',
				'dropped QfThing.findOneAndDelete nope',
				'dropped QfThing.replaceOne nope',
				'dropped QfThing.where nope',
				'dropped QfLoose.find placedWith',
			],
		);
		assert.ok(Object.keys(METHODS).length >= 15);
	});

	test('declared keys of every kind raise nothing', () => {
		const result = read(`
			export const a = (since: Date) =>
				ThingModel.find({
					_id: { $in: ['a'] },
					name: 'a',
					'address.city': 'Kolkata',
					'lines.sku': 'S1',
					'lines.0.sku': 'S1',
					'meta.any.depth': 1,
					'labels.en': 'x',
					createdAt: { $gt: since },
					lines: { $elemMatch: { sku: 'S1' } },
					$or: [{ name: 'b' }, { count: { $gt: 1 } }],
					$expr: { $gt: ['$count', 1] },
				}).sort({ nope: 1 });
			export const b = () => ThingModel.findById('a');
			export const c = () => ThingModel.find();
		`);
		assert.deepEqual(result.findings, []);
		assert.equal(result.sites, 2);
		assert.deepEqual(result.siteLog[0].keys, [
			'_id',
			'name',
			'address.city',
			'lines.sku',
			'lines.0.sku',
			'meta.any.depth',
			'labels.en',
			'createdAt',
			'lines',
			'lines[].sku',
			'count',
		]);
	});

	test('$or, $and, $nor and $elemMatch are read through', () => {
		assert.deepEqual(
			brief(`
				export const a = () => ThingModel.find({ $or: [{ name: 'a' }, { ghostA: 1 }], $and: [{ $nor: [{ ghostB: 1 }] }] });
				export const b = () => ThingModel.find({ lines: { $elemMatch: { sku: 'a', ghostC: 1 } } });
			`),
			[
				'dropped QfThing.find ghostA',
				'dropped QfThing.find ghostB',
				'dropped QfThing.find lines.$elemMatch.ghostC',
			],
		);
	});

	test('a filter built in a variable: its first value, keys set later, spreads, Object.assign, a reassignment', () => {
		assert.deepEqual(
			brief(`
				export function list(q: { name?: string; on?: boolean }) {
					let filter: Record<string, unknown> = { name: q.name, ...(q.on ? { ghostA: 1 } : {}) };
					if (q.on) filter.ghostB = 1;
					filter['ghost.c'] = 2;
					Object.assign(filter, { ghostD: 3 });
					filter.$or = [{ ghostE: 1 }];
					(filter.$and as unknown[]).push({ ghostF: 1 });
					filter = { ...filter, ghostG: 1 };
					return ThingModel.countDocuments(filter);
				}
			`),
			['ghost.c', 'ghostA', 'ghostB', 'ghostD', 'ghostE', 'ghostF', 'ghostG'].map(
				(key) => `dropped QfThing.countDocuments ${key}`,
			),
		);
	});

	test("a helper's result, a helper that adds keys, a parameter with its callers, a constant from the module", () => {
		assert.deepEqual(
			brief(`
				const BASE = { ghostA: null };
				const live = (name: string) => (name ? { name, ghostB: 1 } : { name });
				function narrow(filter: Record<string, unknown>, city?: string) {
					if (city) filter['address.town'] = city;
				}
				function page(filter: Record<string, unknown>) {
					return ThingModel.find(filter);
				}
				export const a = () => ThingModel.find(BASE);
				export const b = (name: string) => ThingModel.find({ ...live(name), count: 1 });
				export const c = (city: string) => {
					const filter: Record<string, unknown> = { name: 'a' };
					narrow(filter, city);
					return ThingModel.find(filter);
				};
				export const d = () => page({ ghostC: 1 });
				export const e = () => page({ name: 'a' });
			`),
			[
				'dropped QfThing.find ghostC',
				'dropped QfThing.find ghostA',
				'dropped QfThing.find ghostB',
				'dropped QfThing.find address.town',
			],
		);
	});

	test('a list of filters walked by a loop or a callback, and pushed to', () => {
		assert.deepEqual(
			brief(`
				export async function first(input: { name?: string }) {
					const candidates: Array<Record<string, string>> = [];
					if (input.name) candidates.push({ name: input.name });
					candidates.push({ ghostA: 'x' });
					for (const candidate of candidates) await ThingModel.findOne({ ...candidate, count: 1 });
				}
				export const words = (list: string[]) =>
					ThingModel.find({ $and: list.map((word) => ({ $or: [{ name: word }, { ghostB: word }] })) });
			`),
			['dropped QfThing.findOne ghostA', 'dropped QfThing.find ghostB'],
		);
	});

	test('computed keys: literals and unions are cast one by one; an open part only as a segment under a free-form field', () => {
		assert.deepEqual(
			brief(`
				export const a = (field: 'name' | 'ghostA') => ThingModel.find({ [field]: 1 });
				export const b = (locale: string) => ThingModel.find({ [\`labels.\${locale}\`]: 'x', [\`meta.title.\${locale}\`]: 'x' });
				export const c = (index: number) => ThingModel.find({ [\`lines.\${index}.sku\`]: 'x' });
				export const d = (part: string) => ThingModel.find({ [\`address.\${part}\`]: 'x' });
				export const e = (field: string) => ThingModel.find({ [field]: 1 });
				export const f = () => {
					const fields = ['name', ...['en', 'bn'].flatMap((locale) => [\`labels.\${locale}\`, \`ghost.\${locale}\`])];
					return ThingModel.find({ $or: fields.map((field) => ({ [field]: 'x' })) });
				};
			`),
			[
				'dropped QfThing.find ghostA',
				'unreadable QfThing.find address.*',
				'unreadable QfThing.find',
				'dropped QfThing.find ghost.bn',
				'dropped QfThing.find ghost.en',
			],
		);
	});

	test('nothing is listed where the query or the schema says the path is free-form', () => {
		assert.deepEqual(
			brief(`
				export const a = () => LooseModel.find({ placedWith: 'x' }).setOptions({ strictQuery: false }).lean();
				export const b = () => LooseModel.find({ placedWith: 'x' }, null, { strictQuery: false });
				export const c = () => LooseModel.countDocuments({ placedWith: 'x' }, { strictQuery: false });
				export const d = () => LooseModel.updateOne({ placedWith: 'x' }, { $set: { a: 1 } }).setOptions({ strictQuery: false }).exec();
				export const e = () => FreeModel.deleteMany({ anything: 1 });
				export const f = () => LooseModel.aggregate([{ $match: { placedWith: 'x' } }]);
				export const g = () => LooseModel.collection.deleteMany({ placedWith: 'x' });
				export const h = () => [{ nope: 1 }].find((row) => row.nope === 1);
			`),
			[],
		);
		// Saying it on another query of the chain does not count for this one.
		assert.deepEqual(brief(`export const a = () => LooseModel.find({ placedWith: 'x' }, null, { lean: true });`), [
			'dropped QfLoose.find placedWith',
		]);
	});

	test('a field of a line is listed when the lines’ own schema does not declare it, whatever the model says', () => {
		assert.deepEqual(
			brief(`
				export const a = (q: RegExp) => FreeLinesModel.find({ $or: [{ anything: q }, { 'lines.sku': q }] });
				export const b = () => FreeLinesModel.countDocuments({ lines: { $elemMatch: { sku: 'S1', variantId: 'v' } } });
				export const c = () => FreeLinesModel.find({ 'lines.variantId': 'v', 'rows.any': 1, anything: 1 });
				export const d = () => FreeLinesModel.find({ 'lines.sku': 'S1' }).setOptions({ strictQuery: false });
			`),
			['dropped QfFreeLines.find lines.sku', 'dropped QfFreeLines.countDocuments lines.$elemMatch.sku'],
		);
	});

	test('a model taken as a parameter is judged caller by caller, with the field each caller passes', () => {
		assert.deepEqual(
			brief(`
				async function free(model: Model<never>, field: string) {
					return model.find({ [field]: { $in: ['a'] } } as never);
				}
				async function each(model: Model<never>, fields: string[] = []) {
					for (const field of fields) await free(model, field);
					return model.countDocuments({ _id: 'a' } as never);
				}
				export const a = () => each(ThingModel as unknown as Model<never>, ['name']);
				export const b = () => each(LooseModel as unknown as Model<never>, ['title']);
				export const c = () => each(LooseModel as unknown as Model<never>, ['name']);
				export const d = () => each(ThingModel as unknown as Model<never>);
			`),
			['dropped QfLoose.find name'],
		);
	});

	test('a model held by a class, and one chosen by a condition', () => {
		assert.deepEqual(
			brief(`
				class Terms {
					constructor(private readonly terms: Model<ThingDoc>, private readonly other = LooseModel) {}
					one() { return this.terms.findOne({ ghostA: 1 }); }
					two() { return this.other.findOne({ ghostB: 1 }); }
				}
				export class Things extends Terms {
					constructor() { super(ThingModel); }
				}
				export const pick = (loose: boolean) => (loose ? LooseModel : FreeModel).find({ ghostC: 1 });
			`),
			['dropped QfThing.findOne ghostA', 'dropped QfLoose.findOne ghostB', 'dropped QfLoose.find ghostC'],
		);
	});

	test('what the guard cannot read is said, never passed over', () => {
		const result = read(`
			export const a = (model: Model<ThingDoc>) => model.find({ name: 'a' });
			export const b = (text: string) => ThingModel.find(JSON.parse(text));
			export const c = (filter: Record<string, unknown>) => ThingModel.deleteMany(filter);
			export const d = () => ThingModel.find().where('nope').equals(1);
			export const e = (lists: Array<Record<string, unknown>>) => ThingModel.find({ $or: lists });
		`);
		assert.deepEqual(
			result.findings.map((finding) => `${finding.rule} ${finding.symbol} ${finding.method}`),
			[
				'unknown-model a find',
				'unreadable b find',
				'unreadable c deleteMany',
				'builder d equals',
				'builder d where',
				'unreadable e find',
			],
		);
		for (const finding of result.findings) assert.ok(RULES[finding.rule], finding.rule);
		assert.match(
			result.findings[1].detail,
			/the result of JSON\.parse\(…\) is built where the check cannot follow/,
		);
		assert.match(result.findings[2].detail, /the parameter filter \(no caller in the files read\)/);
	});

	test('a finding says where it is: file, line, and the function it is in', () => {
		const [finding] = read(`
			export class Orders {
				async onAccount() {
					return LooseModel.find({ placedWith: 'onAccount' });
				}
			}
		`).findings;
		assert.equal(finding.file, `${PACKAGE}/src/__query_fields_fixture__/queries.ts`);
		assert.equal(finding.symbol, 'Orders.onAccount');
		assert.equal(finding.line, 9);
		assert.match(finding.detail, /QfLoose\.find: the schema does not declare "placedWith"/);
	});
});

describe('the writes report (never a refusal)', () => {
	test('fields a strict schema does not declare, in an update, a new document and the document type', () => {
		const result = read(`
			export const a = () => ThingModel.updateOne({ _id: 'a' }, { $set: { name: 'x', ghostA: 1, 'address.city': 'K' }, $inc: { ghostB: 1 } });
			export const b = () => ThingModel.create({ _id: 'a', name: 'x', ghostC: 1 });
			export const c = () => new ThingModel({ _id: 'a', ghostD: 1 });
			export const d = () => ThingModel.insertMany([{ _id: 'a', ghostE: 1 }]);
			export const e = () => ThingModel.updateOne({ _id: 'a' }, { $set: { ghostF: 1 } }, { strict: false });
			export const f = () => LooseModel.updateOne({ _id: 'a' }, { $set: { anything: 1 } });
			export const g = () => ThingModel.findByIdAndUpdate('a', { $unset: { ghostG: 1 } });
		`);
		assert.deepEqual(result.findings, []);
		assert.deepEqual(
			result.writes.map((write) => `${write.model}.${write.method} ${write.key}`),
			[
				'QfThing.updateOne $set.ghostA',
				'QfThing.updateOne $inc.ghostB',
				'QfThing.create ghostC',
				'QfThing.new ghostD',
				'QfThing.insertMany ghostE',
				'QfThing.findByIdAndUpdate $unset.ghostG',
			],
		);
		assert.deepEqual(
			result.undeclaredDocumentFields().map((entry) => `${entry.binding} ${entry.fields.join(',')}`),
			['ThingModel ghostInType', 'FreeModel title', 'ShapeModel title'],
		);
		assert.deepEqual(result.writesRead(), { read: 8, partlyUnread: [] });
	});
});

/* ------------------------------------------------------------------------------------------------ lists and allowlist */

describe('lists of { model, path } and the allowlist', () => {
	test('each entry of a registry is cast on its own model', () => {
		const folder = mkdtempSync(join(tmpdir(), 'query-fields-'));
		folders.push(folder);
		writeFileSync(join(folder, 'registry.ts'), "entry('a', Thing, 'name')\nentry('b', Loose, 'proofMediaId')\n");
		const lists = [
			{
				file: 'registry.ts',
				name: 'OWNERS',
				method: 'countDocuments',
				entries: [
					{ model: Thing, path: 'name' },
					{ model: Loose, path: 'proofMediaId' },
					{ model: Free, path: 'anything' },
				],
			},
		];
		assert.deepEqual(
			registryFindings({ mongoose, lists }, folder).map(
				(finding) =>
					`${finding.file}:${finding.line} ${finding.rule} ${finding.model}.${finding.method} ${finding.key}`,
			),
			['registry.ts:2 dropped QfLoose.countDocuments proofMediaId'],
		);
		assert.throws(
			() => registryFindings({ mongoose, lists: [{ ...lists[0], entries: [{ path: 'x' }] }] }, folder),
			/every entry of OWNERS needs a model and a path/,
		);
		assert.ok(REGISTRIES.every((registry) => registry.file.startsWith(`${PACKAGE}/src/`) && registry.site.symbol));
	});

	test('an entry holds one finding of the same rule, file, function, model, method and key', () => {
		const finding = {
			rule: 'dropped',
			file: 'a.ts',
			line: 3,
			symbol: 'list',
			model: 'QfThing',
			method: 'find',
			key: 'nope',
		};
		const entry = { ...finding, line: undefined, reason: 'kept on purpose', acceptedBy: 'the owner' };
		const { refused, allowed, unused } = compare(
			[finding, { ...finding, line: 9 }, { ...finding, key: 'other' }],
			[entry, { ...entry, symbol: 'gone' }],
		);
		assert.deepEqual(
			refused.map((one) => `${one.line} ${one.key}`),
			['9 nope', '3 other'],
		);
		assert.deepEqual(
			allowed.map((one) => `${one.line} ${one.reason}`),
			['3 kept on purpose'],
		);
		assert.deepEqual(
			unused.map((one) => one.symbol),
			['gone'],
		);
	});

	test('the allowlist is read from the repository, and every entry must say why and who accepted it', () => {
		const folder = mkdtempSync(join(tmpdir(), 'query-fields-'));
		folders.push(folder);
		assert.deepEqual(readAllowlist(folder), []);
		const write = (entries) => {
			requireFromPackage('node:fs').mkdirSync(join(folder, 'scripts'), { recursive: true });
			writeFileSync(join(folder, ALLOWLIST), JSON.stringify({ entries }));
		};
		write([{ rule: 'dropped', file: 'a.ts', symbol: 'x', method: 'find', reason: 'why', acceptedBy: 'the owner' }]);
		assert.equal(readAllowlist(folder).length, 1);
		write([{ rule: 'dropped', file: 'a.ts', symbol: 'x', method: 'find', reason: 'why' }]);
		assert.throws(() => readAllowlist(folder), /every entry needs a reason and who accepted it/);
	});
});
