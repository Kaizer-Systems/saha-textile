/**
 * Links into the API reference: Scalar `@scalar/api-reference` 1.76.0, as `apps/developer-portal-scalar` pins it, served
 * at `/api/reference/` with one document and hash routing.
 *
 * Scalar 1.76.0 names an operation `tag/<tag slug>/<METHOD><path>` (and `<METHOD><path>` when it has no tag), from
 * `getNavigationOptions` in `@scalar/workspace-store` 0.69.0, minus the document slug, which a single document leaves
 * out of the URL. The tag slug comes from `slugify` in `@scalar/helpers` 0.16.4, copied below. Each catalogue link is
 * keyed by the operation's `operationId` and its anchor is worked out from the same OpenAPI document Scalar draws, in
 * the same portal build, so a link still lands when operations move between tags.
 */

export const API_REFERENCE_ROUTE = '/api/reference/';

const RE_NON_WORD = /[^\p{L}\p{M}\p{N}\s_-]/gu;
const RE_SPACES = /[\s_-]+/g;
const RE_TRIM_HYPHENS = /^-+|-+$/g;

/** `slugify` from `@scalar/helpers` 0.16.4 with its default options. */
export function scalarSlugify(value: string): string {
	return value
		.slice(0, 255)
		.trim()
		.normalize('NFC')
		.toLowerCase()
		.replace(RE_NON_WORD, '')
		.replace(RE_SPACES, '-')
		.replace(RE_TRIM_HYPHENS, '');
}

export type OpenApiOperation = {
	operationId?: string;
	summary?: string;
	tags?: string[];
	'x-internal'?: boolean;
	'x-scalar-ignore'?: boolean;
};

export type OpenApiDocument = {
	openapi: string;
	paths: Record<string, Record<string, unknown>>;
	tags?: Array<{ name: string; kind?: string }>;
};

/** One operation the catalogue can link to. */
export type LinkedOperation = { operationId: string; method: string; path: string; summary?: string; href?: string };

const METHODS = new Set(['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace']);

/** The tags Scalar groups an operation under: in OpenAPI 3.2, `badge` and `audience` tags are labels, not groups. */
function navigationTags(document: OpenApiDocument, operation: OpenApiOperation): string[] {
	const kinds = new Map((document.tags ?? []).map((tag) => [tag.name, tag.kind]));
	const is32 = document.openapi.startsWith('3.2.');
	return (operation.tags ?? []).filter((name) => !(is32 && ['badge', 'audience'].includes(kinds.get(name) ?? '')));
}

/** The link to one operation, or nothing when Scalar hides it. */
export function operationHref(
	document: OpenApiDocument,
	method: string,
	path: string,
	operation: OpenApiOperation,
): string | undefined {
	if (operation['x-internal'] || operation['x-scalar-ignore']) return undefined;
	const [tag] = navigationTags(document, operation);
	const id = `${tag === undefined ? '' : `tag/${scalarSlugify(tag)}/`}${method.toUpperCase()}${path}`;
	return `${API_REFERENCE_ROUTE}#${id}`;
}

/** Every operation in the document, keyed `METHOD /path` as a controller declares it. */
export function operationsByRoute(document: OpenApiDocument): Map<string, LinkedOperation> {
	const operations = new Map<string, LinkedOperation>();
	for (const [path, item] of Object.entries(document.paths)) {
		for (const [key, raw] of Object.entries(item)) {
			if (!METHODS.has(key) || typeof raw !== 'object' || raw === null) continue;
			const operation = raw as OpenApiOperation;
			const method = key.toUpperCase();
			const href = operationHref(document, method, path, operation);
			operations.set(`${method} ${path}`, {
				operationId: operation.operationId ?? `${method} ${path}`,
				method,
				path,
				...(operation.summary ? { summary: operation.summary } : {}),
				...(href ? { href } : {}),
			});
		}
	}
	return operations;
}

/**
 * The anchors above are Scalar's defaults. If the reference is ever configured with its own slugs or path routing,
 * every catalogue link would miss, so the build stops and says where to look.
 */
export function assertDefaultAnchors(scalarEntry: string, entryPath: string): void {
	const custom = ['generateOperationSlug', 'generateTagSlug', 'pathRouting'].filter((option) =>
		scalarEntry.includes(option),
	);
	if (custom.length === 0) return;
	throw new Error(
		`${entryPath} sets ${custom.join(', ')}, so API reference links follow a different pattern. Update operationHref in packages/adapters-db-mongo/scripts/catalogue/scalar-anchors.ts to match before building the catalogue.`,
	);
}
