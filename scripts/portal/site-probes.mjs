/**
 * What the portal's release gate asks for (Servers Anywhere brief B, "Release tests"): one of each kind of thing the
 * portal serves — the home page, a deep page, a JS chunk, the search index, a Storybook file, the TypeDoc data, the
 * API reference and its OpenAPI document, the database catalogue, the build manifest and the guides index. Worked
 * out from a finished build and written beside it as /portal-probes.json, so the gate always asks for files that
 * exist in the release it checks (chunk names change with every build).
 */
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

/** Top-level folders that are not Docusaurus pages: the children, the assets and the guides. */
const NOT_PAGES = new Set(['assets', 'api', 'database', 'guides', 'storybook', 'typedoc']);

/** Every file in `directory`'s folder `prefix`, as `/`-separated paths relative to `directory`. */
async function filesUnder(directory, prefix) {
	const found = [];
	for (const entry of await readdir(join(directory, prefix), { withFileTypes: true })) {
		const path = `${prefix}/${entry.name}`;
		if (entry.isDirectory()) found.push(...(await filesUnder(directory, path)));
		else found.push(path);
	}
	return found;
}

/** A page file's address: `a/b.html` → `/a/b`, `a/b/index.html` → `/a/b/`. */
export function routeOf(file) {
	return `/${file.replace(/(^|\/)index\.html$/, '$1').replace(/\.html$/, '')}`;
}

/** The deepest Docusaurus page (most path segments; the first by name on a tie). */
export async function deepestPage(site) {
	const top = await readdir(site, { withFileTypes: true });
	const pages = [];
	for (const entry of top) {
		if (entry.isDirectory() && !NOT_PAGES.has(entry.name)) {
			pages.push(...(await filesUnder(site, entry.name)).filter((file) => file.endsWith('.html')));
		}
	}
	if (pages.length === 0) throw new Error('The build has no page below the home page.');
	const depth = (file) => file.split('/').length;
	pages.sort((left, right) => depth(right) - depth(left) || left.localeCompare(right));
	return routeOf(pages[0]);
}

/** The script that carries the search index (the portal-search plugin's data), and another chunk. */
export async function scriptsOf(site) {
	const folder = join(site, 'assets', 'js');
	const scripts = (await readdir(folder)).filter((name) => name.endsWith('.js')).sort();
	let search;
	for (const name of scripts) {
		if ((await readFile(join(folder, name), 'utf8')).includes('portal-search-plugin')) {
			search = name;
			break;
		}
	}
	if (!search) throw new Error('No script under assets/js carries the search index (portal-search-plugin).');
	const chunk = scripts.find((name) => name !== search);
	if (!chunk) throw new Error('The build has only one script; the gate needs a second chunk to ask for.');
	return { search: `/assets/js/${search}`, chunk: `/assets/js/${chunk}` };
}

/** The first of `candidates` that is in the site, else `fallback`. */
async function firstPresent(site, candidates, fallback) {
	for (const candidate of candidates) {
		try {
			await readFile(join(site, candidate));
			return `/${candidate}`;
		} catch {
			// The next one.
		}
	}
	return fallback;
}

/**
 * The probe list for one build. `page` marks Docusaurus pages, which carry the robots `noindex` tag. `optional`
 * marks the guides index: the guides live on their own volume, which can still be empty, so an authorised read may
 * answer 404 there (from the portal itself). Without access every probe must get Cloudflare Access's sign-in.
 */
export async function probesOf(site) {
	const { search, chunk } = await scriptsOf(site);
	return [
		{ name: 'home page', path: '/', page: true },
		{ name: 'deep page', path: await deepestPage(site), page: true },
		{ name: 'JS chunk', path: chunk },
		{ name: 'search index', path: search },
		{
			name: 'Storybook file',
			path: await firstPresent(site, ['storybook/index.json', 'storybook/iframe.html'], '/storybook/'),
		},
		{
			name: 'TypeDoc data',
			path: await firstPresent(site, ['typedoc/assets/search.js', 'typedoc/assets/navigation.js'], '/typedoc/'),
		},
		{ name: 'API reference', path: '/api/reference/' },
		{ name: 'OpenAPI document', path: '/api/openapi.json' },
		{ name: 'database catalogue', path: '/database/catalogue/' },
		{ name: 'build manifest', path: '/portal-build.json' },
		{ name: 'guides index', path: '/guides/index.json', optional: true },
	];
}
