import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { SERVER_NAMES } from '../deploy/plan-layout.mjs';
import { AGENT_SERVER_NAMES } from '../secrets/agent.mjs';
import { loadInventory, SecretsError } from '../secrets/inventory.mjs';
import { layoutServersOf, placeSecrets, serverFolderNames, serverFolders } from './secret-names.mjs';

const inventory = loadInventory();
const group = serverFolderNames();

test('each server’s folder expects the names the deploy and the agent read (brief A8), the layout’s four required', () => {
	assert.deepEqual(group.names, [...SERVER_NAMES, ...AGENT_SERVER_NAMES]);
	assert.deepEqual([...group.layoutNames], SERVER_NAMES);
	assert.deepEqual([...group.tiers], ['development', 'staging', 'production']);
});

test('lists the servers under /servers and the layout’s own, a layout server’s four names required', () => {
	const asked = [];
	const view = serverFolders(inventory, 'production', {
		folders: (where) => {
			asked.push(where);
			return ['saha-textile-production', 'db-1'];
		},
		list: ({ folder }) =>
			folder === 'servers/db-1'
				? [
						{ name: 'SSH_HOST', empty: false },
						{ name: 'PRIVATE_IP', empty: true },
						{ name: 'OLD_NAME', empty: false },
					]
				: [{ name: 'AGENT_KEY', empty: false }],
		layout: (environment) => (environment === 'production' ? ['db-1', 'web-1'] : []),
		group,
	});
	const production = inventory.projects.production;
	assert.deepEqual(asked, [
		{ projectId: production.projectId, environment: production.environment, folder: '/servers' },
	]);
	assert.deepEqual(
		view.folders.map((f) => f.folder),
		['servers/db-1', 'servers/saha-textile-production', 'servers/web-1'],
	);
	const row = (folder, name) => view.folders.find((f) => f.folder === folder)?.rows.find((r) => r.name === name);
	assert.deepEqual(row('servers/db-1', 'SSH_HOST'), {
		name: 'SSH_HOST',
		expected: true,
		devOnly: false,
		optional: false,
		writable: false,
		requiredForRelease: false,
		mayDeployBlank: false,
		state: 'set',
	});
	assert.equal(row('servers/db-1', 'PRIVATE_IP')?.state, 'empty');
	assert.equal(row('servers/db-1', 'DEPLOY_SSH_KEY')?.state, 'missing');
	assert.equal(row('servers/db-1', 'AGENT_KEY')?.optional, true, 'the agent’s names may stay');
	assert.deepEqual(
		[row('servers/db-1', 'OLD_NAME')?.expected, row('servers/db-1', 'OLD_NAME')?.optional],
		[false, false],
	);
	// Today's single server: not a layout server, so every name may stay.
	assert.ok(view.folders[1]?.rows.every((r) => r.optional));
	assert.equal(row('servers/saha-textile-production', 'AGENT_KEY')?.state, 'set');
	// A layout server with no folder yet: every name missing, its four required.
	assert.ok(view.folders[2]?.rows.every((r) => r.state === 'missing'));
	assert.equal(row('servers/web-1', 'SSH_KNOWN_HOSTS')?.optional, false);
	assert.deepEqual(view.errors, []);
});

test('says what Infisical refused, and expects nothing where no layout names a server', () => {
	const refused = () => {
		throw new SecretsError('Not signed in to Infisical.');
	};
	const withLayout = serverFolders(inventory, 'staging', {
		folders: refused,
		list: refused,
		layout: () => ['a', 'b'],
		group,
	});
	assert.deepEqual(withLayout.errors, [{ folder: 'servers', message: 'Not signed in to Infisical.' }]);
	assert.ok(withLayout.folders.every((f) => f.rows.every((r) => r.state === 'unknown')));
	const bare = serverFolders(inventory, 'staging', { folders: refused, list: refused, layout: () => [], group });
	assert.deepEqual(bare, { folders: [], errors: [] });
	const unreadable = serverFolders(inventory, 'staging', {
		folders: () => ['a'],
		list: refused,
		layout: () => [],
		group,
	});
	assert.deepEqual(unreadable.errors, [{ folder: 'servers/a', message: 'Not signed in to Infisical.' }]);
	assert.ok(unreadable.folders[0]?.rows.every((r) => r.state === 'unknown'));
	// This computer's project has no server folders.
	assert.deepEqual(serverFolders(inventory, 'local', { folders: refused, list: refused, group }), {
		folders: [],
		errors: [],
	});
});

test('the whole environment lists the server folders; /servers alone stays as found for Run › Layout', () => {
	const place = (folder) => ({
		project: inventory.projects.staging.name,
		environment: inventory.projects.staging.environment,
		folder,
	});
	const io = {
		folders: ({ folder }) => (folder === '/servers' ? ['saha-textile-staging'] : []),
		list: () => [],
	};
	const whole = placeSecrets(inventory, place('/'), io);
	assert.ok(whole.folders.some((f) => f.folder === 'api'));
	assert.ok(whole.folders.some((f) => f.folder === 'servers/saha-textile-staging'));
	const servers = placeSecrets(inventory, place('/servers'), io);
	assert.equal(servers.tier, null);
	assert.ok(servers.folders.every((f) => f.rows.every((r) => !r.expected)));
});

test('a layout file with more than one server names its servers; one server or none names none', () => {
	const root = mkdtempSync(join(tmpdir(), 'secret-names-layout-'));
	try {
		mkdirSync(join(root, 'docker/production/layouts'), { recursive: true });
		const write = (environment, servers) =>
			writeFileSync(
				join(root, 'docker/production/layouts', `${environment}.yaml`),
				`version: 1\nenvironment: ${environment}\nservers:\n${servers}accepted: []\n`,
			);
		write(
			'staging',
			'  web-1: { region: blr1, size: s-1vcpu-1gb, parts: [shop, admin] }\n  core-1: { region: blr1, size: s-2vcpu-4gb, parts: [api, worker, mongo, redis, search] }\n',
		);
		write(
			'production',
			'  one-1: { region: blr1, size: s-2vcpu-4gb, parts: [shop, admin, api, worker, mongo, redis, search] }\n',
		);
		assert.deepEqual(layoutServersOf('staging', root), ['web-1', 'core-1']);
		assert.deepEqual(layoutServersOf('production', root), []);
		assert.deepEqual(layoutServersOf('development', root), [], 'no file: today’s one server');
		writeFileSync(join(root, 'docker/production/layouts/development.yaml'), 'version: 2\n');
		assert.deepEqual(layoutServersOf('development', root), [], 'a broken file names none');
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
