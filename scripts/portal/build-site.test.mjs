import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
	argsOf,
	buildPortalSite,
	buildSteps,
	layoutOf,
	main,
	manifestOf,
	REPOSITORY_ROOT,
	spawnStep,
	verifySurface,
} from './build-site.mjs';

const script = join(dirname(fileURLToPath(import.meta.url)), 'build-site.mjs');

function write(root, files) {
	for (const [path, text] of Object.entries(files)) {
		mkdirSync(dirname(join(root, path)), { recursive: true });
		writeFileSync(join(root, path), text);
	}
}

/** What every child leaves behind, as if each step had run. */
const CHILD_OUTPUT = {
	'site/index.html': '<html>home</html>',
	'site/docs/page.html': '<html>page</html>',
	'site/assets/js/main.js': '"portal-search-plugin"',
	'site/assets/js/other.js': 'other',
	'storybook/index.html': 'storybook',
	'storybook/index.json': '{}',
	'typedoc/index.html': 'typedoc',
	'typedoc/assets/search.js': 'search',
	'scalar/index.html': 'scalar',
	'mongodb-catalogue/index.html': 'catalogue',
	'openapi.json': '{"servers":[{"url":"https://localhost:4000"}]}',
};

test('one build folder holds the site and each child', () => {
	assert.deepEqual(layoutOf('/w'), {
		site: '/w/site',
		storybook: '/w/storybook',
		typedoc: '/w/typedoc',
		scalar: '/w/scalar',
		catalogue: '/w/mongodb-catalogue',
		openapi: '/w/openapi.json',
	});
});

test('the steps run in the order the Mac has always run them', () => {
	const steps = buildSteps('/repo', layoutOf('/w'));
	assert.deepEqual(
		steps.map((step) => step.label),
		[
			'validating sources',
			'composing shared TypeDoc theme',
			'checking Storybook component coverage',
			'composing isolated application styles for Storybook',
			'building the Angular Storybook child',
			'building the TypeDoc child',
			'building the API for its OpenAPI document',
			'generating the source-only OpenAPI artifact',
			'building the Scalar child with Test Request available',
			'generating the source-only MongoDB catalogue',
			'building Docusaurus',
		],
	);
	const storybook = steps[4];
	assert.equal(storybook.command, 'corepack');
	assert.deepEqual(storybook.options, { env: { STORYBOOK_DISABLE_TELEMETRY: '1' } });
	assert.ok(storybook.args.includes('/w/storybook'));
	assert.deepEqual(steps[9].options, { cwd: '/repo/packages/adapters-db-mongo' });
	assert.deepEqual(steps[9].args.slice(-2), ['--openapi', '/w/openapi.json']);
	assert.equal(steps[0].command, process.execPath);
	assert.deepEqual(steps[10].args.slice(-2), ['--out-dir', '/w/site']);
	assert.deepEqual(steps[0].options, {});
	const unvalidated = buildSteps('/repo', layoutOf('/w'), { validate: false });
	assert.equal(unvalidated.length, 10);
	assert.equal(unvalidated[0].label, 'composing shared TypeDoc theme');
});

test('composes the site: children mounted, manifest and probe list written', async () => {
	const work = mkdtempSync(join(tmpdir(), 'portal-build-'));
	try {
		write(work, CHILD_OUTPUT);
		const ran = [];
		const heard = [];
		const signedIn = [];
		const site = await buildPortalSite({
			work,
			root: '/repo',
			run: async (command, args, options) => ran.push({ command, args, options }),
			log: (message) => heard.push(message),
			buildSequence: 4,
			buildId: 'abc123',
			now: () => new Date('2026-12-06T10:00:00Z'),
			signIn: async (folder, root) => {
				signedIn.push([folder, root, existsSync(join(folder, 'typedoc/index.html'))]);
				return { pages: 6, without: ['bare.html'] };
			},
		});
		assert.equal(site, join(work, 'site'));
		assert.equal(ran.length, 11);
		assert.deepEqual(heard.slice(-4), [
			'building Docusaurus',
			'the sign-in is in place; 6 pages lock after 15 minutes without use',
			'without a head, so without the idle lock: bare.html',
			'composite verification passed',
		]);
		assert.deepEqual(signedIn, [[site, '/repo', true]], 'after every child is mounted');
		for (const file of [
			'storybook/index.html',
			'typedoc/index.html',
			'api/reference/index.html',
			'api/openapi.json',
			'database/catalogue/index.html',
		]) {
			assert.ok(existsSync(join(site, file)), file);
		}
		const manifest = JSON.parse(readFileSync(join(site, 'portal-build.json'), 'utf8'));
		assert.deepEqual(
			manifest,
			manifestOf({ buildSequence: 4, buildId: 'abc123', builtAt: '2026-12-06T10:00:00.000Z' }),
		);
		const probes = JSON.parse(readFileSync(join(site, 'portal-probes.json'), 'utf8'));
		assert.equal(probes.find((probe) => probe.name === 'deep page').path, '/docs/page');
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
});

test('the defaults: build 1, id local, the clock and a silent log', async () => {
	const work = mkdtempSync(join(tmpdir(), 'portal-build-'));
	try {
		write(work, CHILD_OUTPUT);
		await buildPortalSite({ work, run: async () => {} });
		const manifest = JSON.parse(readFileSync(join(work, 'site', 'portal-build.json'), 'utf8'));
		assert.equal(manifest.buildSequence, 1);
		assert.equal(manifest.buildId, 'local');
		assert.match(manifest.builtAt, /^\d{4}-\d{2}-\d{2}T/);
		assert.equal(manifest.children.scalar.route, '/api/reference/');
		assert.ok(existsSync(join(work, 'site/__portal/login/index.html')), 'the sign-in is part of every build');
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
});

test('the image build leaves out source validation, and says so', async () => {
	const work = mkdtempSync(join(tmpdir(), 'portal-build-'));
	try {
		write(work, CHILD_OUTPUT);
		const ran = [];
		const heard = [];
		await buildPortalSite({
			work,
			validate: false,
			run: async (command, args) => ran.push(args.join(' ')),
			log: (message) => heard.push(message),
		});
		assert.equal(ran.length, 10);
		assert.ok(!ran.some((args) => args.includes('validate-developer-portal')));
		assert.match(heard[0], /source validation left out/);
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
});

test('a child without its index page stops the build', async () => {
	const work = mkdtempSync(join(tmpdir(), 'portal-build-'));
	try {
		write(work, { ...CHILD_OUTPUT, 'typedoc/index.html': '' });
		await assert.rejects(buildPortalSite({ work, run: async () => {} }), /TypeDoc generated an empty index page/);
		await assert.rejects(verifySurface('Storybook', join(work, 'missing')), /Storybook did not generate/);
		mkdirSync(join(work, 'folder', 'index.html'), { recursive: true });
		await assert.rejects(verifySurface('Scalar', join(work, 'folder')), /Scalar generated an empty index page/);
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
});

/** A child process that ends as told. */
function childThat(end) {
	const child = new EventEmitter();
	setImmediate(() => end(child));
	return child;
}

test('runs a step in the repository, and says how it failed', async () => {
	const seen = [];
	const heard = [];
	await spawnStep(
		'node',
		['a.js'],
		{ env: { EXTRA: '1' } },
		{
			root: '/repo',
			log: (message) => heard.push(message),
			start: (command, args, options) => {
				seen.push({ command, args, options });
				return childThat((child) => child.emit('exit', 0, null));
			},
		},
	);
	assert.equal(seen[0].options.cwd, '/repo');
	assert.equal(seen[0].options.stdio, 'inherit');
	assert.equal(seen[0].options.env.EXTRA, '1');
	assert.equal(seen[0].options.env.PATH, process.env.PATH);
	assert.deepEqual(heard, ['run: node a.js']);

	const own = (end) => ({ start: () => childThat(end) });
	await spawnStep(
		'x',
		[],
		{ cwd: '/elsewhere' },
		{
			start: (c, a, options) => (
				assert.equal(options.cwd, '/elsewhere'),
				childThat((child) => child.emit('exit', 0, null))
			),
		},
	);
	await assert.rejects(
		spawnStep(
			'x',
			['y'],
			{},
			own((child) => child.emit('exit', 2, null)),
		),
		/x y failed with exit 2/,
	);
	await assert.rejects(
		spawnStep(
			'x',
			[],
			{},
			own((child) => child.emit('exit', null, 'SIGTERM')),
		),
		/failed with signal SIGTERM/,
	);
	await assert.rejects(
		spawnStep(
			'x',
			[],
			{},
			own((child) => child.emit('error', new Error('ENOENT'))),
		),
		/ENOENT/,
	);
});

test('runs a real step with the defaults', async () => {
	await spawnStep(process.execPath, ['-e', 'process.exit(0)']);
});

test('reads --out and --build-id', () => {
	assert.deepEqual(argsOf(['--out', 'x']), { work: join(process.cwd(), 'x'), buildId: 'local', validate: true });
	assert.equal(argsOf(['--out', 'x', '--skip-validation']).validate, false);
	assert.equal(argsOf(['--out', '/w', '--build-id', 'a1.b_c-d']).buildId, 'a1.b_c-d');
	assert.throws(() => argsOf([]), /Usage/);
	assert.throws(() => argsOf(['--out', '/w', '--build-id', 'no spaces']), /--build-id/);
});

test('the command line builds through spawnStep and names the site', async () => {
	const printed = [];
	let given;
	const site = await main(['--out', '/w', '--build-id', 'tree1'], {
		build: async (options) => {
			given = options;
			options.log('step');
			return '/w/site';
		},
		print: (line) => printed.push(line),
	});
	assert.equal(site, '/w/site');
	assert.equal(given.run, spawnStep);
	assert.equal(given.buildId, 'tree1');
	assert.equal(given.validate, true);
	assert.deepEqual(printed, ['[portal:build] step', '[portal:build] site ready at /w/site']);
	assert.equal(REPOSITORY_ROOT, join(dirname(script), '..', '..'));
});

test('run as a script, a bad call exits 1 with the usage', () => {
	const result = spawnSync(process.execPath, [script], { encoding: 'utf8' });
	assert.equal(result.status, 1);
	assert.match(result.stderr, /\[portal:build\] Usage/);
});
