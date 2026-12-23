import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';

import { deepestPage, probesOf, routeOf, scriptsOf } from './site-probes.mjs';

/** A built site in a temporary folder, from `{ 'path/in/site': 'text' }`. */
function siteOf(files) {
	const site = mkdtempSync(join(tmpdir(), 'portal-probes-'));
	for (const [path, text] of Object.entries(files)) {
		mkdirSync(dirname(join(site, path)), { recursive: true });
		writeFileSync(join(site, path), text);
	}
	return site;
}

const BASE = {
	'index.html': '<html>home</html>',
	'intro.html': '<html>intro</html>',
	'assets/js/main.1a.js': 'globalData={"portal-search-plugin":{}}',
	'assets/js/runtime~main.2b.js': 'runtime',
};

test('routes: a page file is its address, a folder index ends in a slash', () => {
	assert.equal(routeOf('a/b.html'), '/a/b');
	assert.equal(routeOf('a/b/index.html'), '/a/b/');
	assert.equal(routeOf('index.html'), '/');
});

test('the full probe list of a complete build', async () => {
	const site = siteOf({
		...BASE,
		'tooling/release-console.html': 'x',
		'engineering-live-context/a/b.html': 'deep',
		'engineering-live-context/a/c.html': 'deep too',
		'storybook/index.json': '{}',
		'storybook/iframe.html': 'frame',
		'typedoc/assets/search.js': 'search',
		'api/reference/index.html': 'not a page',
		'guides/x.html': 'not a page',
	});
	try {
		assert.deepEqual(await probesOf(site), [
			{ name: 'home page', path: '/', page: true },
			{ name: 'deep page', path: '/engineering-live-context/a/b', page: true },
			{ name: 'JS chunk', path: '/assets/js/runtime~main.2b.js' },
			{ name: 'search index', path: '/assets/js/main.1a.js' },
			{ name: 'Storybook file', path: '/storybook/index.json' },
			{ name: 'TypeDoc data', path: '/typedoc/assets/search.js' },
			{ name: 'API reference', path: '/api/reference/' },
			{ name: 'OpenAPI document', path: '/api/openapi.json' },
			{ name: 'database catalogue', path: '/database/catalogue/' },
			{ name: 'build manifest', path: '/portal-build.json' },
			{ name: 'guides index', path: '/guides/index.json', optional: true },
		]);
	} finally {
		rmSync(site, { recursive: true, force: true });
	}
});

test('falls back to the files a child did make, then to its folder', async () => {
	const withFallbacks = siteOf({
		...BASE,
		'docs/a.html': 'x',
		'storybook/iframe.html': 'frame',
		'typedoc/assets/navigation.js': 'nav',
	});
	const bare = siteOf({ ...BASE, 'docs/a.html': 'x' });
	try {
		const first = await probesOf(withFallbacks);
		assert.equal(first.find((probe) => probe.name === 'Storybook file').path, '/storybook/iframe.html');
		assert.equal(first.find((probe) => probe.name === 'TypeDoc data').path, '/typedoc/assets/navigation.js');
		const second = await probesOf(bare);
		assert.equal(second.find((probe) => probe.name === 'Storybook file').path, '/storybook/');
		assert.equal(second.find((probe) => probe.name === 'TypeDoc data').path, '/typedoc/');
	} finally {
		rmSync(withFallbacks, { recursive: true, force: true });
		rmSync(bare, { recursive: true, force: true });
	}
});

test('the deepest page wins, a folder index counts, and a tie goes to the first by name', async () => {
	const site = siteOf({ ...BASE, 'b/x/index.html': 'x', 'a/y/index.html': 'y', 'c.html': 'top' });
	try {
		assert.equal(await deepestPage(site), '/a/y/');
	} finally {
		rmSync(site, { recursive: true, force: true });
	}
});

test('refuses a build with no deep page, no search index or a single script', async () => {
	const noPages = siteOf({ ...BASE, 'assets/img/x.png': 'png', 'storybook/a.html': 'x' });
	const noSearch = siteOf({ 'docs/a.html': 'x', 'assets/js/a.js': 'a', 'assets/js/b.js': 'b' });
	const oneScript = siteOf({ 'docs/a.html': 'x', 'assets/js/a.js': 'portal-search-plugin', 'assets/js/a.css': 'c' });
	try {
		await assert.rejects(deepestPage(noPages), /no page below the home page/);
		await assert.rejects(scriptsOf(noSearch), /carries the search index/);
		await assert.rejects(scriptsOf(oneScript), /only one script/);
	} finally {
		for (const site of [noPages, noSearch, oneScript]) rmSync(site, { recursive: true, force: true });
	}
});
