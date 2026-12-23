import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { inside, main, placeFromArgs, placeSecrets, planOf, tierOfPlace, tierSecrets } from './secret-names.mjs';
import { loadInventory, SecretsError } from '../secrets/inventory.mjs';

const inventory = loadInventory();

test('reads only the asked tier’s project and folders, as set, empty or missing', () => {
	const asked = [];
	const [firstApi] = [...inventory.api].filter((n) => !inventory.developmentOnly.has(n)).sort();
	const view = tierSecrets(inventory, 'staging', ({ projectId, environment, folder }) => {
		asked.push(`${projectId}/${environment}/${folder}`);
		if (folder === 'backup') throw new SecretsError('Not signed in to Infisical.');
		return folder === 'api'
			? [
					{ name: firstApi, empty: false },
					{ name: 'EXTRA_NAME', empty: true },
				]
			: [];
	});
	const staging = inventory.projects.staging;
	assert.equal(view.project, staging.name);
	assert.equal(view.environment, staging.environment);
	assert.ok(asked.every((a) => a.startsWith(`${staging.projectId}/${staging.environment}/`)));
	assert.ok(!view.folders.some((f) => f.folder === 'release-console'), 'the console’s keys live in dev only');
	const api = view.folders.find((f) => f.folder === 'api');
	assert.equal(api.rows.find((r) => r.name === firstApi).state, 'set');
	assert.equal(api.rows.find((r) => r.name === firstApi).writable, true, 'listed names can take a value');
	assert.deepEqual(
		api.rows.find((r) => r.name === 'EXTRA_NAME'),
		{
			name: 'EXTRA_NAME',
			expected: false,
			devOnly: false,
			optional: false,
			writable: false,
			requiredForRelease: false,
			mayDeployBlank: false,
			state: 'empty',
		},
	);
	assert.ok(!api.rows.some((r) => r.devOnly), 'dev-only names are not expected in staging');
	assert.ok(api.rows.some((r) => r.state === 'missing'));
	assert.deepEqual(view.errors, [{ folder: 'backup', message: 'Not signed in to Infisical.' }]);
	assert.ok(view.folders.find((f) => f.folder === 'backup').rows.every((r) => r.state === 'unknown'));
});

test('refuses an unknown tier', () => {
	assert.throws(() => tierSecrets(inventory, 'qa', () => []), /Unknown tier/);
});

const placeOf = (tier, folder = '/') => ({
	project: inventory.projects[tier].name,
	environment: inventory.projects[tier].environment,
	folder,
});

test('a place in the name list reads that tier, narrowed to its folder', () => {
	assert.equal(tierOfPlace(inventory, placeOf('production')), 'production');
	assert.equal(tierOfPlace(inventory, { ...placeOf('production'), environment: 'dev' }), null);
	assert.equal(
		tierOfPlace(inventory, { project: 'saha-textile-tools', environment: 'prod', folder: '/tools' }),
		'tools',
	);
	const asked = [];
	const view = placeSecrets(inventory, placeOf('local', '/api'), {
		list: ({ folder }) => {
			asked.push(folder);
			return [];
		},
		project: () => {
			throw new Error('a name-list place needs no project look-up');
		},
	});
	assert.deepEqual(asked, ['api']);
	assert.equal(view.tier, 'local');
	assert.equal(view.folder, '/api');
	assert.ok(view.folders[0].rows.some((r) => r.writable && r.state === 'missing'));
});

test('a saha-textile-tools place lists its own /tools and /release-console names instead of failing', () => {
	// Before 7 Dec's fix this threw TypeError: Cannot read properties of undefined (reading 'projectId').
	const tools = inventory.tools;
	const asked = [];
	const list = ({ projectId, environment, folder }) => {
		asked.push(`${projectId}/${environment}/${folder}`);
		return folder === 'tools' ? [{ name: 'CONSOLE_ORIGIN', empty: false }] : [];
	};
	const folders = () => ['must-not-be-read'];
	const place = { project: 'saha-textile-tools', environment: 'prod', folder: '/' };
	const view = placeSecrets(inventory, place, { list, folders });
	assert.equal(view.tier, 'tools');
	assert.equal(view.project, 'saha-textile-tools');
	assert.deepEqual(
		view.folders.map((f) => f.folder),
		['release-console', 'tools'],
	);
	assert.ok(asked.every((a) => a.startsWith(`${tools.projectId}/prod/`)));
	const origin = view.folders.find((f) => f.folder === 'tools').rows.find((r) => r.name === 'CONSOLE_ORIGIN');
	assert.equal(origin.state, 'set');
	assert.equal(origin.writable, true, 'the tools project’s listed names can take a value');
	const keys = view.folders.find((f) => f.folder === 'release-console').rows;
	assert.equal(keys.find((r) => r.name === 'CONSOLE_GITHUB_TOKEN').state, 'missing');
	assert.equal(keys.find((r) => r.name === 'CONSOLE_FLEET_URL').optional, true);
	// Narrowed to one folder, and a folder the name list does not cover read as found, in the tools project.
	assert.deepEqual(
		placeSecrets(inventory, { ...place, folder: '/tools' }, { list, folders }).folders.map((f) => f.folder),
		['tools'],
	);
	const other = placeSecrets(inventory, { ...place, folder: '/elsewhere' }, { list, folders: () => [] });
	assert.equal(other.tier, null);
	assert.equal(other.project, 'saha-textile-tools');
	assert.ok(asked.at(-1)?.startsWith(`${tools.projectId}/prod/elsewhere`));
	// Without its id in the name list there is no tools plan.
	assert.throws(
		() => tierSecrets({ ...inventory, tools: { ...tools, projectId: null } }, 'tools', list),
		/Unknown tier: tools/,
	);
	assert.equal(planOf(inventory, 'staging')?.project, 'saha-textile-staging');
});

test('any other place is read only: names as found, nothing expected or writable', () => {
	const asked = [];
	const view = placeSecrets(
		inventory,
		{ project: 'client-shop-dev', environment: 'qa', folder: '/' },
		{
			project: (name) => ({ id: 'id-1', name, environments: ['dev', 'qa'] }),
			folders: ({ folder }) => (folder === '/' ? ['api', 'web'] : []),
			list: ({ projectId, environment, folder }) => {
				asked.push(`${projectId}/${environment}/${folder}`);
				if (folder === 'web') throw new SecretsError('Not signed in to Infisical.');
				return folder === 'api' ? [{ name: 'SHOP_KEY', empty: true }] : [];
			},
		},
	);
	assert.deepEqual(asked, ['id-1/qa/', 'id-1/qa/api', 'id-1/qa/web']);
	assert.equal(view.tier, null);
	assert.equal(view.project, 'client-shop-dev');
	assert.deepEqual(
		view.folders.map((f) => f.folder),
		['api', 'web'],
		'an empty top folder with folders inside is left out',
	);
	assert.deepEqual(view.folders[0].rows, [
		{ name: 'SHOP_KEY', expected: false, devOnly: false, optional: false, writable: false, state: 'empty' },
	]);
	assert.deepEqual(view.errors, [{ folder: 'web', message: 'Not signed in to Infisical.' }]);
});

test('a place deeper down lists its own folders inside it, and says when they cannot be listed', () => {
	const project = (name) => ({ id: 'id-2', name, environments: ['dev'] });
	const list = ({ folder }) => (folder === 'apps/web' ? [{ name: 'WEB_KEY', empty: false }] : []);
	const deeper = placeSecrets(
		inventory,
		{ project: 'client-shop-dev', environment: 'dev', folder: '/apps' },
		{ project, list, folders: () => ['web'] },
	);
	assert.deepEqual(
		deeper.folders.map((f) => [f.folder, f.rows.map((r) => `${r.name}:${r.state}`)]),
		[['apps/web', ['WEB_KEY:set']]],
	);
	const refused = placeSecrets(
		inventory,
		{ project: 'client-shop-dev', environment: 'dev', folder: '/apps' },
		{
			project,
			list,
			folders: () => {
				throw new SecretsError('Not signed in to Infisical.');
			},
		},
	);
	assert.deepEqual(refused.errors, [{ folder: 'apps', message: 'Not signed in to Infisical.' }]);
	assert.deepEqual(
		refused.folders.map((f) => f.folder),
		['apps'],
	);
});

test('an inventory without the release lists reads as none required', () => {
	const bare = { ...inventory, requiredForRelease: undefined, mayDeployBlank: undefined };
	const view = tierSecrets(bare, 'staging', () => []);
	assert.ok(
		view.folders.find((f) => f.folder === 'api').rows.every((r) => !r.requiredForRelease && !r.mayDeployBlank),
	);
});

test('the program prints a place’s names, or why it could not', () => {
	const said = [];
	const out = { write: (text) => said.push(JSON.parse(text)) };
	const read = (inv, place) => ({ tier: null, place, sameInventory: inv === inventory });
	const argv = [
		'node',
		'secret-names.mjs',
		'--project',
		'saha-textile-tools',
		'--environment',
		'prod',
		'--folder',
		'/tools',
	];
	assert.equal(main(argv, out, { inventory: () => inventory, read }), 0);
	assert.equal(main(['node', 'secret-names.mjs', '--project', 'bad!'], out, { inventory: () => inventory, read }), 1);
	assert.deepEqual(said, [
		{
			tier: null,
			place: { project: 'saha-textile-tools', environment: 'prod', folder: '/tools' },
			sameInventory: true,
		},
		{ error: 'Give a place as --project <name> --environment <slug> [--folder /path].' },
	]);
	// Run as the Mac helper runs it: a refused place prints its reason and ends with 1, reading nothing.
	const run = spawnSync(
		process.execPath,
		[fileURLToPath(new URL('./secret-names.mjs', import.meta.url)), '--project', 'bad!'],
		{
			encoding: 'utf8',
		},
	);
	assert.equal(run.status, 1);
	assert.match(run.stdout, /Give a place as --project/);
});

test('a project without that environment says which it has', () => {
	assert.throws(
		() =>
			placeSecrets(
				inventory,
				{ project: 'client-shop-dev', environment: 'prod', folder: '/' },
				{ project: (name) => ({ id: 'x', name, environments: ['dev'] }) },
			),
		/has no environment prod; it has dev/,
	);
});

test('folders inside a place, and arguments that are refused', () => {
	assert.ok(inside({ folder: '/' }, 'api'));
	assert.ok(inside({ folder: '/api' }, 'api'));
	assert.ok(inside({ folder: '/backend' }, 'backend/api'));
	assert.ok(!inside({ folder: '/api' }, 'apis'));
	assert.deepEqual(placeFromArgs(['n', 's', '--project', 'p', '--environment', 'dev']), {
		project: 'p',
		environment: 'dev',
		folder: '/',
	});
	for (const bad of [
		['--project', '-x', '--environment', 'dev'],
		['--project', 'p', '--environment', '--folder'],
		['--project', 'p', '--environment', 'dev', '--folder', 'api'],
	])
		assert.throws(() => placeFromArgs(bad), /Give a place/);
});

test('marks /api names a release needs, and the ones a server deploy may leave blank', () => {
	const tagged = {
		...inventory,
		requiredForRelease: ['MSG91_AUTH_KEY', 'PORT'],
		mayDeployBlank: new Set(['MSG91_AUTH_KEY']),
	};
	const view = tierSecrets(tagged, 'staging', ({ folder }) =>
		folder === 'api'
			? [
					{ name: 'MSG91_AUTH_KEY', empty: true },
					{ name: 'PORT', empty: false },
				]
			: [],
	);
	const api = view.folders.find((f) => f.folder === 'api');
	const row = (n) => api.rows.find((r) => r.name === n);
	assert.deepEqual([row('MSG91_AUTH_KEY').requiredForRelease, row('MSG91_AUTH_KEY').mayDeployBlank], [true, true]);
	assert.deepEqual([row('PORT').requiredForRelease, row('PORT').mayDeployBlank], [true, false]);
	for (const f of view.folders.filter((x) => x.folder !== 'api'))
		for (const r of f.rows) assert.equal(r.requiredForRelease || r.mayDeployBlank, false);
});
