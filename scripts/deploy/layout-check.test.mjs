import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
	EXAMPLES_DIR,
	checkLinks,
	checkPlans,
	layoutFiles,
	linkImage,
	linkedLayouts,
	main,
	runCommand,
} from './layout-check.mjs';
import { LAYOUTS_DIR } from './layout/layout.mjs';
import { LayoutError } from './layout/yaml.mjs';
import { ROOT } from './plan-layout.mjs';

const grouped = readFileSync(join(ROOT, EXAMPLES_DIR, 'grouped.yaml'), 'utf8');
/** A repository root with only the layout folder (and what each test adds). */
function scratch() {
	const root = mkdtempSync(join(tmpdir(), 'layout-check-'));
	mkdirSync(join(root, LAYOUTS_DIR), { recursive: true });
	return { root, clean: () => rmSync(root, { recursive: true, force: true }) };
}
const collect = () => {
	/** @type {string[]} */
	const out = [];
	/** @type {string[]} */
	const err = [];
	return { out, err, stdout: (line) => out.push(line), stderr: (line) => err.push(line) };
};
const imagePresent = spawnSync('docker', ['image', 'inspect', linkImage(ROOT)], { encoding: 'utf8' }).status === 0;

test('plans: no layout file passes; each file is planned as the deploy plans it', () => {
	const s = scratch();
	try {
		const none = collect();
		assert.equal(checkPlans({ ...none, root: s.root }), 0);
		assert.deepEqual(none.out, ['No layout files: every environment runs on its one server.']);

		writeFileSync(
			join(s.root, LAYOUTS_DIR, 'staging.yaml'),
			grouped.replace('environment: production', 'environment: staging'),
		);
		const good = collect();
		assert.equal(checkPlans({ ...good, root: s.root }), 0);
		assert.equal(good.out[0], '== staging');
		assert.ok(good.out.includes('Plan: go.'));
		assert.equal(good.out.at(-1), 'Every layout plans.');

		// A warning not accepted in the file stops the deploy, so it fails here too.
		writeFileSync(join(s.root, LAYOUTS_DIR, 'production.yaml'), grouped.replace('api: 2', 'api: 1'));
		const warned = collect();
		assert.equal(checkPlans({ ...warned, root: s.root }), 1);
		assert.ok(warned.out.some((line) => line.includes('! warns: One copy of the API instead of two.')));
		assert.equal(warned.out.at(-1), '1 layout file would stop the deploy.');

		// A file that is not an environment's, and a part placed twice.
		writeFileSync(join(s.root, LAYOUTS_DIR, 'qa.yaml'), grouped);
		writeFileSync(
			join(s.root, LAYOUTS_DIR, 'development.yaml'),
			grouped
				.replace('environment: production', 'environment: development')
				.replace('[api, worker]', '[api, worker, redis]'),
		);
		const stopped = collect();
		assert.equal(checkPlans({ ...stopped, root: s.root }), 1);
		assert.ok(
			stopped.out.some((line) =>
				line.includes('✗ stops: redis is placed on app-1 and db-1, but copies.redis is 1'),
			),
		);
		assert.ok(stopped.err.some((line) => line.startsWith('FAILED: Name the environment')));
		assert.equal(stopped.out.at(-1), '3 layout files would stop the deploy.');
		assert.deepEqual(
			layoutFiles(s.root).map((item) => item.environment),
			['development', 'production', 'qa', 'staging'],
		);
	} finally {
		s.clean();
	}
});

test("links: the link's own image, and every layout with more than one server, the examples too", () => {
	assert.match(linkImage(ROOT), /^nginx:[0-9.]+-alpine$/);
	assert.deepEqual(
		linkedLayouts(ROOT).map((item) => item.name),
		['examples/apart', 'examples/api-with-database', 'examples/grouped'],
	);
	const s = scratch();
	try {
		mkdirSync(join(s.root, 'docker/production/parts'), { recursive: true });
		writeFileSync(join(s.root, 'docker/production/parts/link.yaml'), 'services:\n  link:\n    command: [nginx]\n');
		assert.throws(() => linkImage(s.root), /names no image/);
		// No examples folder: the environments' files only.
		writeFileSync(join(s.root, LAYOUTS_DIR, 'production.yaml'), grouped);
		assert.deepEqual(
			linkedLayouts(s.root).map((item) => item.name),
			['production'],
		);
		writeFileSync(join(s.root, LAYOUTS_DIR, 'staging.yaml'), 'version: 1\n');
		assert.throws(
			() => linkedLayouts(s.root),
			(error) => error instanceof LayoutError && /staging is not a valid layout/.test(error.message),
		);
	} finally {
		s.clean();
	}
});

test('links: each linked server gets its certificate and settings, and nginx -t in the image decides', () => {
	/** @type {string[][]} */
	const calls = [];
	/** @type {string[]} */
	const confs = [];
	const failOn = 'db-1';
	const run = (/** @type {string} */ command, /** @type {string[]} */ args) => {
		calls.push([command, ...args]);
		if (command === 'docker') {
			const dir = args[args.indexOf('--volume') + 1].split(':')[0];
			confs.push(readFileSync(join(dir, 'nginx.conf'), 'utf8'));
			if (dir.endsWith(`examples-grouped/${failOn}`)) {
				return {
					status: 1,
					stdout: '',
					stderr: 'nginx: [emerg] unknown directive "x"\nnginx: configuration file test failed',
				};
			}
		}
		return { status: 0, stdout: '', stderr: '' };
	};
	const io = collect();
	assert.equal(checkLinks({ ...io, run, image: 'nginx:test' }), 1);
	const tls = calls.filter((call) => call[0] === 'bash');
	// One authority for production (every example with links is production's), one certificate per linked server.
	assert.equal(tls.filter((call) => call[2] === 'ca').length, 1);
	assert.equal(tls.filter((call) => call[2] === 'issue').length, 12);
	const issueDb = tls.find((call) => call[2] === 'issue' && call[4].endsWith('examples-grouped/db-1/certs'));
	assert.deepEqual(issueDb?.slice(5), [
		'db-1.production.internal',
		'mongo.production.internal',
		'redis.production.internal',
		'search.production.internal',
		'db-1.mongo.production.internal',
		'db-1.redis.production.internal',
		'db-1.search.production.internal',
	]);
	const docker = calls.filter((call) => call[0] === 'docker');
	assert.equal(docker.length, 12);
	assert.deepEqual(docker[0].slice(1, 5), ['run', '--rm', '--network', 'none']);
	assert.deepEqual(docker[0].slice(-5), ['nginx:test', 'nginx', '-t', '-c', '/etc/nginx/link/nginx.conf']);
	assert.ok(confs.every((conf) => conf.startsWith('# ') && conf.includes('stream {')));
	assert.ok(io.out.includes('✓ examples/grouped · app-1: nginx -t passes'));
	assert.deepEqual(io.err, [
		'✗ examples/grouped · db-1: nginx -t fails',
		'    nginx: [emerg] unknown directive "x"',
		'    nginx: configuration file test failed',
	]);
	assert.equal(io.out.at(-1), "1 of 12 links' settings fail nginx -t in nginx:test.");
	// The temporary folder is gone.
	assert.ok(!existsSync(docker[0][docker[0].indexOf('--volume') + 1].split(':')[0]));

	const passing = collect();
	assert.equal(checkLinks({ ...passing, run: () => ({ status: 0, stdout: '', stderr: '' }) }), 0);
	assert.match(
		passing.out.at(-1) ?? '',
		/^The links' settings pass nginx -t in nginx:[0-9.]+-alpine \(12 servers; a layout with links has two or more\)\.$/,
	);

	// Another root: its own layout file and its own link image.
	const s = scratch();
	try {
		mkdirSync(join(s.root, 'docker/production/parts'), { recursive: true });
		writeFileSync(join(s.root, 'docker/production/parts/link.yaml'), '    image: nginx:one\n');
		writeFileSync(
			join(s.root, LAYOUTS_DIR, 'production.yaml'),
			// Every app part on one server at its scaling maximum needs 8 GB.
			grouped
				.replace(/ {2}web-1: .*\n/, '')
				.replace(/(app-1: .*)s-2vcpu-4gb(.*)\[api, worker\]/, '$1s-4vcpu-8gb$2[api, worker, shop, admin]'),
		);
		const one = collect();
		assert.equal(checkLinks({ ...one, root: s.root, run: () => ({ status: 0, stdout: '', stderr: '' }) }), 0);
		assert.equal(
			one.out.at(-1),
			"The links' settings pass nginx -t in nginx:one (2 servers; a layout with links has two or more).",
		);
	} finally {
		s.clean();
	}

	// internal-tls.sh failing stops the check, naming the step.
	assert.throws(
		() =>
			checkLinks({
				...collect(),
				image: 'nginx:test',
				run: (command) => ({
					status: command === 'bash' ? 1 : 0,
					stdout: '',
					stderr: 'FAILED: openssl is needed.\n',
				}),
			}),
		/internal-tls\.sh ca failed: FAILED: openssl is needed\./,
	);
});

test(
	'links for real: the examples pass nginx -t in the pinned image',
	{ skip: !imagePresent && 'the link image is not on this machine' },
	() => {
		const io = collect();
		assert.equal(main(['links'], io), 0, io.err.join('\n'));
		assert.match(io.out.at(-1) ?? '', /pass nginx -t/);
	},
);

test('runCommand gives the status and the output, and no output when the command is missing', () => {
	assert.deepEqual(runCommand(process.execPath, ['-e', 'process.stdout.write("out"); process.stderr.write("err")']), {
		status: 0,
		stdout: 'out',
		stderr: 'err',
	});
	assert.deepEqual(runCommand('saha-textile-no-such-command', []), { status: null, stdout: '', stderr: '' });
});

test('the command: plans, links, or why not', () => {
	const io = collect();
	assert.equal(main(['other'], io), 2);
	assert.equal(main(['links', '--image'], io), 2);
	assert.equal(main(['links', '--image', '--plans'], io), 2);
	assert.deepEqual(io.err, [
		'FAILED: Usage: layout-check.mjs plans | links [--image <image>]',
		'FAILED: --image needs a value.',
		'FAILED: --image needs a value.',
	]);
	assert.equal(main(['plans'], collect()), 0);
	// Anything else is not the layout's fault: it is thrown, never reworded.
	assert.throws(() => main(['plans'], { ...collect(), root: join(tmpdir(), 'layout-check-no-such-root') }), /ENOENT/);
	assert.equal(
		main(['links', '--image', 'nginx:test'], { ...collect(), run: () => ({ status: 0, stdout: '', stderr: '' }) }),
		0,
	);

	const script = join(ROOT, 'scripts/deploy/layout-check.mjs');
	const usage = spawnSync(process.execPath, [script], { encoding: 'utf8' });
	assert.equal(usage.status, 2);
	assert.match(usage.stderr, /Usage: layout-check\.mjs plans/);
	const plans = spawnSync(process.execPath, [script, 'plans'], { encoding: 'utf8' });
	assert.equal(plans.status, 0);
});
