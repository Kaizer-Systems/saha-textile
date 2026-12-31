import { existsSync } from 'node:fs';
import { cp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';

import { todayInIndia } from '@saha-textile/core-domain';

import { COLLECTION_NAMES } from '../../src/collection-names';
import * as modelExports from '../../src/models/index';
import { UsageGraph, type Layer, type SourceInput } from './api-usage';
import { compareFields, type Comparison, workOutComparison } from './changes';
import { clusterLookup, readNebula } from './clusters';
import { COLLECTION_NOTES } from './collection-notes';
import { copyWords } from './copied-values';
import { describeIndex } from './index-words';
import {
	assertComplete,
	compileFields,
	compileIndexes,
	exampleDocument,
	exportedModels,
	modelSourceFiles,
} from './models';
import { assertLinksSettled, type FieldLink, type FieldTarget, pointedAtBy, resolveLinks } from './references';
import { readSampleExport, type SampleSet } from './samples';
import { assertDefaultAnchors, operationsByRoute, type OpenApiDocument } from './scalar-anchors';

const PACKAGE = 'packages/adapters-db-mongo';

/** Where the walk for C5 reads code, and what each place is. */
const SOURCE_ROOTS: ReadonlyArray<[string, Layer]> = [
	['apps/api/src', 'api'],
	['packages/core-domain/src', 'core'],
	[`${PACKAGE}/src`, 'adapter'],
	['packages/adapters-queue-bullmq/src', 'queue'],
];

export type BuildOptions = {
	repositoryRoot: string;
	/** The OpenAPI document the portal build wrote; without it, routes are listed without links. */
	openApi?: OpenApiDocument;
	/** The Scalar child's entry, checked for options that would change its link pattern. */
	scalarEntry?: string;
	nebula: unknown;
	sources: readonly SourceInput[];
	exports?: Record<string, unknown>;
	notes?: Readonly<Record<string, string>>;
	links?: Readonly<Record<string, FieldLink>>;
	/** C6: documents from the API sandbox's demo data; without them the page has no Sample documents. */
	samples?: SampleSet;
	/** C7: the last release (or dev on 7 Nov 2026 before the first) and its fields; null leaves Changes out. */
	comparison?: Comparison | null;
	today?: string;
};

export type CatalogueRoute = {
	method: string;
	path: string;
	operationId?: string;
	summary?: string;
	href?: string;
};

/** "copied from orders, kept as it was that day" as a sentence of its own. */
const sentence = (words: string) => `${words.charAt(0).toUpperCase()}${words.slice(1)}.`;

export type CatalogueJob = { name: string; schedule: string };

/** C1–C5 in one document: every collection with its fields, links, readable indexes and what uses it. */
export function buildCatalogue(options: BuildOptions) {
	const exports = options.exports ?? (modelExports as Record<string, unknown>);
	const notes = options.notes ?? COLLECTION_NOTES;
	const models = exportedModels(exports);
	const nebula = readNebula(options.nebula);
	const clusterOf = clusterLookup(nebula);
	const sources = modelSourceFiles(join(options.repositoryRoot, PACKAGE, 'src/models'), `${PACKAGE}/src/models`);
	assertComplete({
		models,
		notes,
		sources,
		clusterOf,
		notesFile: `${PACKAGE}/scripts/catalogue/collection-notes.ts`,
		clusterHelp: `a star in docs/_data/instruments/schema-nebula.json, or an entry in RUNTIME_CLUSTERS (${PACKAGE}/scripts/catalogue/clusters.ts)`,
	});

	const compiled = models.map(({ exportName, model }) => ({
		exportName,
		model,
		collection: model.collection.collectionName,
		fields: compileFields(model.schema),
	}));
	const links = resolveLinks(compiled, options.links);
	assertLinksSettled(links, `${PACKAGE}/scripts/catalogue/references.ts`);
	const incoming = pointedAtBy(links.byCollection);

	if (options.openApi && options.scalarEntry !== undefined) {
		assertDefaultAnchors(options.scalarEntry, 'apps/developer-portal-scalar/src/main.ts');
	}
	const operations = options.openApi ? operationsByRoute(options.openApi) : new Map();
	const graph = new UsageGraph(
		options.sources,
		new Map(compiled.map((entry) => [entry.exportName, entry.collection])),
		new Map(Object.entries(COLLECTION_NAMES)),
	);
	const routes: CatalogueRoute[] = [];
	const routeUses = new Map<string, number[]>();
	const routeSizes: number[] = [];
	const seenRoutes = new Set<string>();
	const sortedRoutes = graph
		.routes()
		.sort((left, right) => left.path.localeCompare(right.path) || left.method.localeCompare(right.method));
	for (const route of sortedRoutes) {
		const key = `${route.method} ${route.path}`;
		if (seenRoutes.has(key) || route.collections.size === 0) continue;
		seenRoutes.add(key);
		const operation = operations.get(key);
		routes.push({
			method: route.method,
			path: route.path,
			...(operation ? { operationId: operation.operationId } : {}),
			...(operation?.summary ? { summary: operation.summary } : {}),
			...(operation?.href ? { href: operation.href } : {}),
		});
		routeSizes.push(route.collections.size);
		for (const collection of route.collections) {
			routeUses.set(collection, [...(routeUses.get(collection) ?? []), routes.length - 1]);
		}
	}
	const jobs: CatalogueJob[] = [];
	const jobUses = new Map<string, number[]>();
	for (const job of graph.jobs().sort((left, right) => left.name.localeCompare(right.name))) {
		if (job.collections.size === 0) continue;
		jobs.push({ name: job.name, schedule: job.schedule });
		for (const collection of job.collections)
			jobUses.set(collection, [...(jobUses.get(collection) ?? []), jobs.length - 1]);
	}

	for (const [collection, indexes] of routeUses) {
		routeUses.set(collection, rankRoutes(collection, indexes, routes, routeSizes));
	}

	// C7: each collection against the last release (or dev on 7 Nov 2026 before the first), from the models alone.
	const comparison = options.comparison;
	const changes = comparison
		? {
				since: comparison.since,
				...compareFields(
					comparison.fields,
					Object.fromEntries(
						compiled.map(({ exportName, collection, fields }) => [collection, { exportName, fields }]),
					),
				),
			}
		: undefined;

	const catalogueModels = compiled.map(({ exportName, model, collection, fields }) => {
		const targets = links.byCollection.get(collection) as ReadonlyMap<string, FieldTarget>;
		const dates = new Set(fields.filter((field) => field.type === 'Date').map((field) => field.path));
		const indexes = compileIndexes(model.schema).map((index) => ({ ...index, ...describeIndex(index, dates) }));
		return {
			model: model.modelName,
			collection,
			cluster: clusterOf(collection) as string,
			// A paper whose values are all copies says so here; the fields' own words stand beside each field.
			purpose: [notes[collection] as string, ...copyWords(collection, '').map(sentence)].join(' '),
			source: sources.get(exportName) as string,
			fields: fields.map((field) => {
				const target = targets.get(field.path);
				const copied = copyWords(collection, field.path);
				return {
					...field,
					...(copied.length > 0 ? { copied } : {}),
					...(target && 'to' in target ? { pointsAt: target.to } : {}),
					...(target && 'note' in target ? { pointsAtNote: target.note } : {}),
				};
			}),
			indexes,
			pointedAtBy: incoming.get(collection) ?? [],
			usedBy: { routes: routeUses.get(collection) ?? [], jobs: jobUses.get(collection) ?? [] },
			...(options.samples ? { samples: options.samples.byCollection.get(collection) ?? [] } : {}),
			...(changes ? { changes: changes.byCollection[collection] } : {}),
			example: exampleDocument(model.modelName, fields),
			limitations: [
				...new Set(
					fields
						.filter((field) => field.temporaryShape)
						.map((field) => `${field.path} has no fixed shape yet.`),
				),
			],
		};
	});

	const fieldCount = catalogueModels.reduce((total, entry) => total + entry.fields.length, 0);
	return {
		schemaVersion: 2,
		generatedAt: options.today ?? todayInIndia(),
		status: 'generated-from-models',
		sourcePolicy: options.samples
			? 'Mongoose source metadata and the API source; sample documents from the API sandbox’s demo data only, secrets hidden.'
			: 'Mongoose source metadata and the API source only; no database connection or record access.',
		samples: options.samples ? { database: options.samples.database, takenAt: options.samples.takenAt } : null,
		changes: changes ? { since: changes.since, totals: changes.totals, gone: changes.gone } : null,
		counts: {
			currentModels: catalogueModels.length,
			fields: fieldCount,
			indexes: catalogueModels.reduce((total, entry) => total + entry.indexes.length, 0),
			links: catalogueModels.reduce(
				(total, entry) => total + entry.fields.filter((field) => 'pointsAt' in field).length,
				0,
			),
			routes: routes.length,
			linkedRoutes: routes.filter((route) => route.href).length,
			jobs: jobs.length,
			temporaryShapes: catalogueModels.reduce(
				(total, entry) => total + entry.fields.filter((field) => field.temporaryShape).length,
				0,
			),
		},
		clusters: nebula.clusters
			.filter((cluster) => catalogueModels.some((entry) => entry.cluster === cluster.id))
			.map((cluster) => ({ id: cluster.id, label: cluster.label, summary: cluster.summary })),
		routes,
		jobs,
		models: catalogueModels,
	};
}

/**
 * The order a collection's routes are listed in: routes named after it first (`/admin/orders` for `orders`), then routes
 * named after its last word when that is a word of its own (`/variants` for `productVariants`), then those reaching the
 * fewest other collections, which are the ones most about this one; then by path.
 */
export function rankRoutes(
	collection: string,
	indexes: readonly number[],
	routes: readonly CatalogueRoute[],
	sizes: readonly number[],
): number[] {
	const stem = collection
		.replace(/([a-z0-9])([A-Z])/g, '$1-$2')
		.toLowerCase()
		.replace(/ies$/, 'y')
		.replace(/s$/, '');
	const last = stem.split('-').pop() as string;
	const named = (index: number) => {
		const path = (routes[index] as CatalogueRoute).path.toLowerCase();
		if (path.includes(stem)) return 0;
		return last.length >= 5 && path.includes(`/${last}`) ? 1 : 2;
	};
	return [...indexes].sort(
		(left, right) =>
			named(left) - named(right) || (sizes[left] as number) - (sizes[right] as number) || left - right,
	);
}

/** Every TypeScript file under the C5 source roots, tests left out. */
export async function readSources(repositoryRoot: string): Promise<SourceInput[]> {
	const sources: SourceInput[] = [];
	for (const [folder, layer] of SOURCE_ROOTS) {
		const entries = await readdir(join(repositoryRoot, folder), { recursive: true, withFileTypes: true });
		for (const entry of entries) {
			if (!entry.isFile() || !entry.name.endsWith('.ts') || /\.(spec|test|d)\.ts$/.test(entry.name)) continue;
			const path = join(entry.parentPath, entry.name);
			sources.push({
				file: relative(repositoryRoot, path).split('\\').join('/'),
				text: await readFile(path, 'utf8'),
				layer,
			});
		}
	}
	return sources.sort((left, right) => left.file.localeCompare(right.file));
}

function readArgument(argv: readonly string[], name: string): string | undefined {
	const index = argv.indexOf(name);
	return index >= 0 ? argv[index + 1] : undefined;
}

/**
 * `generate-catalogue.ts --output <dir> [--openapi <openapi.json>] [--samples <sandbox-samples.json>]`, run from the
 * package folder. Sample documents come from `--samples`, else `catalogue/sandbox-samples.json` when it is there. The
 * changes since the last release are worked out from the code history (changes.ts), so the checkout needs the release
 * tags and history. Tests pass their own models, notes and comparison in `catalogue`.
 */
export async function runFromCommandLine(
	argv: readonly string[],
	packageRoot = process.cwd(),
	catalogue: Pick<BuildOptions, 'exports' | 'notes' | 'links' | 'comparison'> = {},
): Promise<string> {
	const repositoryRoot = resolve(packageRoot, '../..');
	const outputDirectory = resolve(readArgument(argv, '--output') ?? resolve(packageRoot, 'catalogue-dist'));
	const openApiPath = readArgument(argv, '--openapi');
	const scalarEntryPath = join(repositoryRoot, 'apps/developer-portal-scalar/src/main.ts');
	const samplesPath = resolve(readArgument(argv, '--samples') ?? join(packageRoot, 'catalogue/sandbox-samples.json'));
	const samples = existsSync(samplesPath)
		? readSampleExport(JSON.parse(await readFile(samplesPath, 'utf8')), relative(repositoryRoot, samplesPath))
		: undefined;
	const comparison =
		catalogue.comparison === undefined ? workOutComparison(repositoryRoot, packageRoot) : catalogue.comparison;
	const payload = buildCatalogue({
		...catalogue,
		comparison,
		repositoryRoot,
		nebula: JSON.parse(await readFile(join(repositoryRoot, 'docs/_data/instruments/schema-nebula.json'), 'utf8')),
		sources: await readSources(repositoryRoot),
		...(samples ? { samples } : {}),
		...(openApiPath
			? {
					openApi: JSON.parse(await readFile(resolve(openApiPath), 'utf8')) as OpenApiDocument,
					scalarEntry: await readFile(scalarEntryPath, 'utf8'),
				}
			: {}),
	});
	const assetDirectory = join(packageRoot, 'catalogue');
	await mkdir(outputDirectory, { recursive: true });
	await Promise.all([
		...['index.html', 'app.js', 'catalogue-view.js', 'styles.css'].map((file) =>
			cp(join(assetDirectory, file), join(outputDirectory, file)),
		),
		cp(
			join(repositoryRoot, 'apps/developer-portal/src/css/nextgen-theme.css'),
			join(outputDirectory, 'nextgen-theme.css'),
		),
		writeFile(join(outputDirectory, 'catalogue.json'), `${JSON.stringify(payload)}\n`, 'utf8'),
	]);
	const index = await readFile(join(outputDirectory, 'index.html'), 'utf8');
	if (!index.includes('Schema Observatory')) {
		throw new Error('Generated catalogue shell is missing its Schema Observatory identity.');
	}
	const { counts } = payload;
	const sampled = samples ? `, sample documents for ${samples.byCollection.size} collections` : '';
	const changed = payload.changes
		? `, changes since ${payload.changes.since.ref} (${payload.changes.since.commit.slice(0, 8)}): ${payload.changes.totals.newCollections} new, ${payload.changes.totals.changedCollections} changed, ${payload.changes.gone.length} gone`
		: '';
	const summary = `Generated the MongoDB catalogue: ${counts.currentModels} collections, ${counts.fields} fields, ${counts.indexes} indexes, ${counts.links} links, ${counts.routes} routes (${counts.linkedRoutes} linked to the API reference), ${counts.jobs} jobs${sampled}${changed}`;
	process.stdout.write(`${summary}${openApiPath ? '' : '. No --openapi given, so routes are not linked'}\n`);
	return summary;
}
