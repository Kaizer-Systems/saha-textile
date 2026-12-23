import { spawnSync } from 'node:child_process';
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { type CatalogueField, compileFields, exportedModels } from './models';

/**
 * C7: what changed in each collection since the last release, worked out when the catalogue is built from the models
 * in the code at both points, read the same way the catalogue reads them (`compileFields`). Nothing reads a database.
 *
 * The last release is the newest `production-<yyyymmdd>-<hhmmss>-<sha8>` tag, the tag deploy.yml pushes after a healthy
 * production deploy. Until the first one exists, the catalogue compares with dev as it was on 7 Nov 2026 (owner, C7
 * option A). The baseline's models are read in a process of their own (`read-fields-at.ts`) from a copy of its
 * `packages` folder, so they never meet today's models in Mongoose's model registry.
 */

/** The tag deploy.yml pushes after each healthy production deploy (docs/tooling/release-console.md, Rollback). */
export const RELEASE_TAG = /^production-\d{8}-\d{6}-[0-9a-f]{8}$/;

/** What the catalogue compares with until the first production release: dev after pull request #6, 7 Nov 2026. */
export const BEFORE_FIRST_RELEASE = {
	ref: 'dev',
	commit: 'fc5454dccd04b2a9cd2cb028b89bae660107c7a4',
	note: 'pull request #6',
} as const;

export type ComparisonPoint =
	| { kind: 'release'; ref: string; commit: string; at: string }
	| { kind: 'before-first-release'; ref: string; commit: string; at: string; note: string };

/** Every collection's fields at one point, as `compileFields` reads them. */
export type FieldsAt = Record<string, { exportName: string; fields: CatalogueField[] }>;

/** The baseline the build compares with: where it is, and its collections' fields. */
export type Comparison = { since: ComparisonPoint; fields: FieldsAt };

/** A field as the page words it: what `typeWords` reads. */
export type FieldShape = Pick<
	CatalogueField,
	'path' | 'type' | 'elementType' | 'required' | 'default' | 'enum' | 'sensitive'
>;

export type FieldChange =
	| { what: 'type'; from: string; to: string }
	| { what: 'required' | 'hidden'; from: boolean; to: boolean }
	| { what: 'default'; from: unknown; to: unknown }
	| { what: 'values'; added: unknown[]; removed: unknown[] };

export type CollectionChanges =
	| { status: 'new' | 'same' }
	| {
			status: 'changed';
			added: string[];
			removed: FieldShape[];
			changed: Array<{ path: string; before: FieldShape; changes: FieldChange[] }>;
	  };

export type ChangeTotals = {
	newCollections: number;
	changedCollections: number;
	sameCollections: number;
	added: number;
	removed: number;
	changed: number;
};

/** Runs git in the repository and returns what it printed; a failure throws with git's own words. */
export type Git = (args: readonly string[]) => Buffer;

export function gitIn(repositoryRoot: string): Git {
	return (args) => {
		const result = spawnSync('git', args, { cwd: repositoryRoot, maxBuffer: 256 * 1024 * 1024 });
		if (result.status !== 0) {
			throw new Error(`git ${args[0]} failed: ${String(result.stderr ?? result.error).trim()}`);
		}
		return result.stdout;
	};
}

/** The newest release tag. The date and time in the name are fixed-width, so the names sort in time order. */
export function newestReleaseTag(tags: readonly string[]): string | undefined {
	return tags
		.map((tag) => tag.trim())
		.filter((tag) => RELEASE_TAG.test(tag))
		.sort()
		.at(-1);
}

/** Where the catalogue's changes are counted from: the newest production release, else dev as on 7 Nov 2026. */
export function comparisonPoint(git: Git): ComparisonPoint {
	const tag = newestReleaseTag(git(['tag', '--list', 'production-*']).toString().split('\n'));
	const wanted = tag ?? BEFORE_FIRST_RELEASE.commit;
	let commit: string;
	try {
		commit = git(['rev-parse', '--verify', '--quiet', `${wanted}^{commit}`])
			.toString()
			.trim();
	} catch {
		const named = tag ? `the release ${tag}` : `${BEFORE_FIRST_RELEASE.ref} as it was on 7 Nov 2026 (${wanted})`;
		throw new Error(
			`The catalogue counts its changes from ${named}, which this checkout does not have. Fetch the history and the release tags (git fetch --tags --unshallow) and build again.`,
		);
	}
	const at = git(['show', '-s', '--format=%cI', commit]).toString().trim();
	return tag
		? { kind: 'release', ref: tag, commit, at }
		: { kind: 'before-first-release', ref: BEFORE_FIRST_RELEASE.ref, commit, at, note: BEFORE_FIRST_RELEASE.note };
}

type Manifest = {
	name?: string;
	main?: string;
	exports?: unknown;
	dependencies?: Record<string, string>;
};

/** `./dist/catalog/listing.d.ts` or `./dist/index.js` → the source file it is built from. */
function sourceOf(built: string): string {
	return built.replace(/^\.\/dist\//, './src/').replace(/(\.d)?\.ts$|\.js$/, '.ts');
}

/**
 * A copied package's manifest, pointed at its TypeScript source instead of the `dist` it was never built into: each
 * export takes the file its types come from.
 */
export function pointAtSource(manifest: Manifest): Manifest {
	const { main, exports } = manifest;
	const pointed: Manifest = { ...manifest };
	if (main) pointed.main = sourceOf(main);
	if (typeof exports === 'string') pointed.exports = sourceOf(exports);
	if (exports && typeof exports === 'object') {
		pointed.exports = Object.fromEntries(
			Object.entries(exports as Record<string, unknown>).flatMap(([key, entry]) => {
				const built =
					typeof entry === 'string'
						? entry
						: ((entry as { types?: string; default?: string }).types ??
							(entry as { default?: string }).default);
				return built ? [[key, sourceOf(built)]] : [];
			}),
		);
	}
	return pointed;
}

function link(from: string, to: string): void {
	mkdirSync(dirname(from), { recursive: true });
	symlinkSync(to, from, 'dir');
}

/**
 * Makes a copied `packages` folder loadable: each workspace package is linked into `node_modules` under its own name,
 * pointed at its source, and the outside libraries it depends on are linked to the ones installed today.
 */
export function linkPackages(copy: string, repositoryRoot: string): void {
	const modules = join(copy, 'node_modules');
	for (const folder of readdirSync(join(copy, 'packages')).sort()) {
		const file = join(copy, 'packages', folder, 'package.json');
		if (!existsSync(file)) continue;
		const manifest = JSON.parse(readFileSync(file, 'utf8')) as Manifest;
		writeFileSync(file, `${JSON.stringify(pointAtSource(manifest), null, 2)}\n`);
		if (manifest.name) link(join(modules, manifest.name), join(copy, 'packages', folder));
		for (const dependency of Object.keys(manifest.dependencies ?? {})) {
			const installed = join(repositoryRoot, 'packages', folder, 'node_modules', dependency);
			const target = join(modules, dependency);
			if (dependency.startsWith('@saha-textile/') || !existsSync(installed) || existsSync(target)) continue;
			link(target, installed);
		}
	}
}

/**
 * Every collection's fields at a commit: its `packages` folder is copied out of git into a temporary folder, and
 * `read-fields-at.ts` loads its models there in a process of its own. The folder is removed afterwards.
 */
export function readFieldsAt(git: Git, commit: string, repositoryRoot: string, packageRoot: string): FieldsAt {
	const copy = mkdtempSync(join(tmpdir(), 'catalogue-changes-'));
	try {
		const unpacked = spawnSync('tar', ['-x', '-C', copy], {
			input: git(['archive', '--format=tar', commit, 'packages']),
		});
		if (unpacked.status !== 0) throw new Error(`Unpacking the models at ${commit.slice(0, 8)} failed.`);
		linkPackages(copy, repositoryRoot);
		const output = join(copy, 'fields.json');
		const read = spawnSync(
			process.execPath,
			['--import', 'tsx', join(packageRoot, 'scripts/catalogue/read-fields-at.ts'), copy, output],
			{ cwd: packageRoot, encoding: 'utf8' },
		);
		if (read.status !== 0) {
			throw new Error(`Reading the models at ${commit.slice(0, 8)} failed:\n${read.stderr.trim()}`);
		}
		return JSON.parse(readFileSync(output, 'utf8')) as FieldsAt;
	} finally {
		rmSync(copy, { recursive: true, force: true });
	}
}

/** The comparison the build needs: where the changes are counted from, and the fields there. */
export function workOutComparison(
	repositoryRoot: string,
	packageRoot: string,
	git: Git = gitIn(repositoryRoot),
): Comparison {
	const since = comparisonPoint(git);
	return { since, fields: readFieldsAt(git, since.commit, repositoryRoot, packageRoot) };
}

/** Each collection's fields among a models index's exports. */
export function fieldsOf(exports: Record<string, unknown>): FieldsAt {
	return Object.fromEntries(
		exportedModels(exports).map(({ exportName, model }) => [
			model.collection.collectionName,
			{ exportName, fields: compileFields(model.schema) },
		]),
	);
}

/** `read-fields-at.ts <copied root> <output>`: writes the fields of the models in the copy's db adapter. */
export async function writeFieldsAt(argv: readonly string[]): Promise<void> {
	const [root, output] = argv.slice(2) as [string, string];
	const index = join(root, 'packages/adapters-db-mongo/src/models/index.ts');
	const exports = (await import(pathToFileURL(index).href)) as Record<string, unknown>;
	writeFileSync(output, `${JSON.stringify(fieldsOf(exports))}\n`);
}

function shape(field: CatalogueField): FieldShape {
	return {
		path: field.path,
		type: field.type,
		...(field.elementType ? { elementType: field.elementType } : {}),
		required: field.required,
		default: field.default,
		enum: field.enum,
		sensitive: field.sensitive,
	};
}

const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);
const typeOf = (field: CatalogueField) => (field.elementType ? `${field.type} of ${field.elementType}` : field.type);

/** How one field changed: its type, whether it is required or hidden, its default, its allowed values. */
export function fieldChanges(before: CatalogueField, after: CatalogueField): FieldChange[] {
	const changes: FieldChange[] = [];
	if (typeOf(before) !== typeOf(after)) changes.push({ what: 'type', from: typeOf(before), to: typeOf(after) });
	if (before.required !== after.required)
		changes.push({ what: 'required', from: before.required, to: after.required });
	if (before.sensitive !== after.sensitive)
		changes.push({ what: 'hidden', from: before.sensitive, to: after.sensitive });
	if (!same(before.default, after.default))
		changes.push({ what: 'default', from: before.default, to: after.default });
	if (!same(before.enum, after.enum)) {
		changes.push({
			what: 'values',
			added: after.enum.filter((value) => !before.enum.includes(value)),
			removed: before.enum.filter((value) => !after.enum.includes(value)),
		});
	}
	return changes;
}

/** Collection by collection: new, the same, or which fields were added, removed or changed; and the ones gone. */
export function compareFields(
	before: FieldsAt,
	now: FieldsAt,
): { byCollection: Record<string, CollectionChanges>; totals: ChangeTotals; gone: string[] } {
	const totals: ChangeTotals = {
		newCollections: 0,
		changedCollections: 0,
		sameCollections: 0,
		added: 0,
		removed: 0,
		changed: 0,
	};
	const byCollection: Record<string, CollectionChanges> = {};
	for (const [collection, { fields }] of Object.entries(now)) {
		const was = before[collection];
		if (!was) {
			byCollection[collection] = { status: 'new' };
			totals.newCollections += 1;
			continue;
		}
		const earlier = new Map(was.fields.map((field) => [field.path, field]));
		const paths = new Set(fields.map((field) => field.path));
		const added = fields.filter((field) => !earlier.has(field.path)).map((field) => field.path);
		const removed = was.fields.filter((field) => !paths.has(field.path)).map(shape);
		const changed = fields.flatMap((field) => {
			const old = earlier.get(field.path);
			const changes = old ? fieldChanges(old, field) : [];
			return old && changes.length > 0 ? [{ path: field.path, before: shape(old), changes }] : [];
		});
		if (added.length + removed.length + changed.length === 0) {
			byCollection[collection] = { status: 'same' };
			totals.sameCollections += 1;
			continue;
		}
		byCollection[collection] = { status: 'changed', added, removed, changed };
		totals.changedCollections += 1;
		totals.added += added.length;
		totals.removed += removed.length;
		totals.changed += changed.length;
	}
	const gone = Object.keys(before)
		.filter((collection) => !now[collection])
		.sort();
	return { byCollection, totals, gone };
}
