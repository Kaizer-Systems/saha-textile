import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import {
	chmodSync,
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

import { ROOT } from './inventory.mjs';

// Every made-up value carries this marker, so a test can prove no value reaches a message.
const MARK = 'zzmadeup';
const DIGEST = `@sha256:${'a'.repeat(64)}`;
const AGENT_KEY = generateKeyPairSync('ed25519').privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');
const AGENT_IMAGE = `registry.test/release-console-agent${DIGEST}`;

/**
 * A server agent folder as the release writes it (scripts/secrets/agent.mjs), with `agent.env` overrides
 * (undefined drops a line), extra `lines`, its `mode`, and AGENT_IMAGE in release.env (`image: null` leaves it out).
 */
function writeAgent(release, { env = {}, lines = [], mode = 0o600, image = AGENT_IMAGE, compose = true } = {}) {
	mkdirSync(join(release, 'agent/env'), { recursive: true, mode: 0o700 });
	const settings = {
		CONSOLE_URL: `https://console.${MARK}.test`,
		AGENT_SERVER: 'saha-textile-staging',
		AGENT_ENVIRONMENT: 'staging',
		AGENT_KEY,
		CF_ACCESS_CLIENT_ID: `${MARK}id.access`,
		CF_ACCESS_CLIENT_SECRET: `${MARK}secret`,
		...env,
	};
	const text = [
		'# Written from Infisical (test).',
		...Object.entries(settings)
			.filter(([, value]) => value !== undefined)
			.map(([name, value]) => `${name}=${value}`),
		...lines,
	].join('\n');
	writeFileSync(join(release, 'agent/env/agent.env'), `${text}\n`);
	chmodSync(join(release, 'agent/env/agent.env'), mode);
	if (compose) cpSync(join(ROOT, 'docker/release-console-agent/compose.yaml'), join(release, 'agent/compose.yaml'));
	if (image !== null) writeFileSync(join(release, 'release.env'), `AGENT_IMAGE=${image}\n`, { flag: 'a' });
}

/** A complete release folder, with made-up values, that passes every check. */
function withRelease(change, fn) {
	const dir = mkdtempSync(join(tmpdir(), 'release-check-'));
	try {
		const release = join(dir, 'release');
		mkdirSync(join(release, 'secrets'), { recursive: true });
		cpSync(join(ROOT, 'docker/production/bin'), join(release, 'bin'), { recursive: true });
		cpSync(join(ROOT, 'docker/production/required-secrets.txt'), join(release, 'required-secrets.txt'));
		const vars = {
			API_IMAGE: `registry.test/api${DIGEST}`,
			STOREFRONT_IMAGE: `registry.test/storefront${DIGEST}`,
			ADMIN_IMAGE: `registry.test/admin${DIGEST}`,
			OPS_IMAGE: `registry.test/ops${DIGEST}`,
			DEPLOY_ENV: 'staging',
			EDGE_PORT: '443',
			STOREFRONT_HOST: 'shop.example.test',
			ADMIN_HOST: 'admin.example.test',
			API_HOST: 'api.example.test',
			CDN_HOST: 'cdn.example.test',
			SPACES_HOST: 'sgp1.example.test',
			CCAVENUE_HOST: 'test.ccavenue.com',
			SITE_URL: 'https://shop.example.test',
			API_URL: 'https://api.example.test',
			ADMIN_URL: 'https://admin.example.test',
			...change.release,
		};
		const required = readFileSync(join(release, 'required-secrets.txt'), 'utf8')
			.split('\n')
			.filter((line) => line && !line.startsWith('#'))
			.map((line) => line.split(/\s+/)[0]);
		const api = Object.fromEntries(required.map((name) => [name, `${MARK}-${name.toLowerCase()}`]));
		Object.assign(api, {
			SPACES_CDN_URL: 'https://cdn.example.test',
			SPACES_ENDPOINT: 'https://sgp1.example.test',
			ADMIN_APP_URL: 'https://admin.example.test/',
			...change.api,
		});
		const lines = (entries) =>
			Object.entries(entries)
				.filter(([, value]) => value !== undefined)
				.map(([name, value]) => `${name}=${value}`)
				.join('\n') + '\n';
		writeFileSync(join(release, 'release.env'), lines(vars));
		writeFileSync(join(release, 'secrets/api.env'), lines(api));
		for (const name of [
			'backup.env',
			'mongo-keyfile',
			'mongo-root-username',
			'mongo-root-password',
			'mongo-app-password',
			'redis-password',
			'meilisearch.toml',
		]) {
			writeFileSync(join(release, 'secrets', name), `${MARK}\n`);
		}
		// Always carried, empty when the monitor login is not set up (Release Path brief Q9).
		writeFileSync(join(release, 'secrets/mongo-monitor-password'), '');
		for (const [path, content] of Object.entries(change.files ?? {})) {
			mkdirSync(dirname(join(release, path)), { recursive: true });
			writeFileSync(join(release, path), content);
		}
		if (change.agent) writeAgent(release, change.agent);
		fn(release, join(dir, 'root'));
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

function check(release, root, args = ['--check-only'], env = {}) {
	const run = spawnSync('bash', [join(release, 'bin/deploy.sh'), ...args, release], {
		encoding: 'utf8',
		env: { ...process.env, SAHA_TEXTILE_ROOT: root, ...env },
	});
	const output = `${run.stdout}${run.stderr}`;
	assert.ok(!output.includes(MARK), 'a value reached the output');
	for (const host of ['example.test', 'ccavenue.com']) assert.ok(!output.includes(host), 'a host reached the output');
	return { status: run.status, output };
}

test('--check-only passes a complete folder and starts nothing; a full deploy still needs the droplet certificates', () => {
	withRelease({}, (release, root) => {
		const ok = check(release, root);
		assert.equal(ok.status, 0, ok.output);
		assert.match(ok.output, /The release folder passed every check\. Nothing was started\./);
		const full = check(release, root, []);
		assert.equal(full.status, 1);
		assert.match(full.output, /certs\/origin\.pem is missing or empty/);
	});
});

test('a URL and its host that disagree are refused, naming the settings only (owner decision D3)', () => {
	const cases = [
		[
			{ release: { SITE_URL: 'https://other.example.test:8443' } },
			/SITE_URL and STOREFRONT_HOST in release\.env must name the same host/,
		],
		[{ release: { ADMIN_HOST: 'admin2.example.test' } }, /ADMIN_URL and ADMIN_HOST/],
		[{ release: { API_URL: 'https://api2.example.test/v1' } }, /API_URL and API_HOST/],
		[
			{ api: { SPACES_CDN_URL: 'https://cdn2.example.test' } },
			/CDN_HOST in release\.env must be the host of SPACES_CDN_URL/,
		],
		[
			{ api: { SPACES_ENDPOINT: 'https://blr1.example.test' } },
			/SPACES_HOST in release\.env must be the host of SPACES_ENDPOINT/,
		],
		[
			{ api: { ADMIN_APP_URL: 'https://admin.example.test:4300' } },
			/ADMIN_APP_URL in secrets\/api\.env must be ADMIN_URL/,
		],
	];
	for (const [change, message] of cases) {
		withRelease(change, (release, root) => {
			const result = check(release, root);
			assert.equal(result.status, 1, `expected a refusal for ${message}`);
			assert.match(result.output, message);
		});
	}
});

test('a port in an address is allowed, and the optional addresses may be unset', () => {
	withRelease(
		{
			release: { SITE_URL: 'https://shop.example.test:8443', EDGE_PORT: '8443' },
			api: { SPACES_ENDPOINT: undefined, ADMIN_APP_URL: undefined },
		},
		(release, root) => assert.equal(check(release, root).status, 0),
	);
});

test('the folder checks still refuse an image without a digest, a missing setting, file or required name', () => {
	const cases = [
		[{ release: { API_IMAGE: 'registry.test/api:latest' } }, /API_IMAGE must be pinned by digest/],
		[{ release: { CDN_HOST: undefined } }, /CDN_HOST is missing from release\.env/],
		[{ api: { MSG91_AUTH_KEY: '' } }, /MSG91_AUTH_KEY has no value in secrets\/api\.env/],
		[{ release: { DEPLOY_ENV: 'local' }, api: { CSRF_SECRET: '' } }, /CSRF_SECRET has no value/],
	];
	for (const [change, message] of cases) {
		withRelease(change, (release, root) => {
			const result = check(release, root);
			assert.equal(result.status, 1);
			assert.match(result.output, message);
		});
	}
	withRelease({}, (release, root) => {
		rmSync(join(release, 'secrets/mongo-keyfile'));
		assert.match(check(release, root).output, /secrets\/mongo-keyfile is missing or empty/);
	});
});

test('on a local machine the server-only MSG91_AUTH_KEY may be blank; on a server it may not', () => {
	withRelease({ release: { DEPLOY_ENV: 'local' }, api: { MSG91_AUTH_KEY: '' } }, (release, root) =>
		assert.equal(check(release, root).status, 0),
	);
	withRelease({ release: { DEPLOY_ENV: 'development' }, api: { MSG91_AUTH_KEY: '' } }, (release, root) =>
		assert.match(check(release, root).output, /MSG91_AUTH_KEY has no value/),
	);
});

test('a server deploy may leave a tagged name blank when allowed-blank.txt and the API both name it', () => {
	const blankKeys = { MSG91_AUTH_KEY: '', SPACES_KEY: '', SPACES_SECRET: '', SPACES_BUCKET: '' };
	const allowed = {
		api: { ...blankKeys, RELEASE_ALLOWED_BLANK: 'MSG91_AUTH_KEY,SPACES_BUCKET,SPACES_KEY,SPACES_SECRET' },
		files: { 'allowed-blank.txt': 'MSG91_AUTH_KEY\nSPACES_BUCKET\nSPACES_KEY\nSPACES_SECRET\n' },
	};
	withRelease(allowed, (release, root) => {
		const ok = check(release, root);
		assert.equal(ok.status, 0, ok.output);
		assert.match(
			ok.output,
			/Deploying with these blank, as asked: MSG91_AUTH_KEY, SPACES_BUCKET, SPACES_KEY, SPACES_SECRET/,
		);
	});
	// Without the record, the same blanks stop the deploy as before.
	withRelease({ api: blankKeys }, (release, root) =>
		assert.match(check(release, root).output, /MSG91_AUTH_KEY has no value/),
	);
	// Allowing one name does not allow the others.
	withRelease(
		{
			api: { ...blankKeys, RELEASE_ALLOWED_BLANK: 'MSG91_AUTH_KEY' },
			files: { 'allowed-blank.txt': 'MSG91_AUTH_KEY\n' },
		},
		(release, root) => assert.match(check(release, root).output, /SPACES_KEY has no value/),
	);
});

test('allowed-blank.txt is refused for an untagged name, a mismatch with the API, or a release on this computer', () => {
	const cases = [
		[
			{
				api: { JWT_ACCESS_SECRET: '', RELEASE_ALLOWED_BLANK: 'JWT_ACCESS_SECRET' },
				files: { 'allowed-blank.txt': 'JWT_ACCESS_SECRET\n' },
			},
			/JWT_ACCESS_SECRET may never be deployed blank/,
		],
		[
			{
				api: { MSG91_AUTH_KEY: '' },
				files: { 'allowed-blank.txt': 'MSG91_AUTH_KEY\n' },
			},
			/RELEASE_ALLOWED_BLANK in secrets\/api\.env must list the names in allowed-blank\.txt/,
		],
		[
			{ api: { RELEASE_ALLOWED_BLANK: 'x' }, files: { 'allowed-blank.txt': 'msg91 key\n' } },
			/allowed-blank\.txt holds a line that is not a setting name/,
		],
		[{ files: { 'allowed-blank.txt': '\n' } }, /allowed-blank\.txt is empty/],
		[
			{
				release: { DEPLOY_ENV: 'local' },
				api: { MSG91_AUTH_KEY: '', RELEASE_ALLOWED_BLANK: 'MSG91_AUTH_KEY' },
				files: { 'allowed-blank.txt': 'MSG91_AUTH_KEY\n' },
			},
			/allowed-blank\.txt is for a server deploy/,
		],
	];
	for (const [change, message] of cases) {
		withRelease(change, (release, root) => {
			const result = check(release, root);
			assert.equal(result.status, 1, result.output);
			assert.match(result.output, message);
		});
	}
});

test('a CDN address that is not https is refused: the admin reads its map files there', () => {
	withRelease({ api: { SPACES_CDN_URL: 'http://cdn.example.test' } }, (release, root) => {
		const result = check(release, root);
		assert.equal(result.status, 1, result.output);
		assert.match(result.output, /SPACES_CDN_URL in secrets\/api\.env must start with https:\/\//);
	});
});

/**
 * A deploy up to its public config, with a stand-in for Docker: `compose ... run ... -T ops <command>` runs the
 * command here (jq), anything else fails, so the deploy stops at the data services.
 */
function deployToPublicConfig(release, root) {
	const bin = join(root, '..', 'stand-in-bin');
	mkdirSync(join(root, 'certs'), { recursive: true });
	for (const name of ['origin.pem', 'origin.key', 'origin-ca.pem', 'cloudflare-client-ca.pem'])
		writeFileSync(join(root, 'certs', name), `${MARK}\n`);
	mkdirSync(bin, { recursive: true });
	writeFileSync(
		join(bin, 'docker'),
		[
			'#!/usr/bin/env bash',
			'args=("$@")',
			'for ((i = 0; i < ${#args[@]} - 1; i++)); do',
			'	if [[ "${args[i]}" == -T && "${args[i + 1]}" == ops ]]; then exec "${args[@]:i+2}"; fi',
			'done',
			'exit 3',
			'',
		].join('\n'),
		{ mode: 0o755 },
	);
	const result = check(release, root, [], { PATH: `${bin}:${process.env.PATH}`, PULL_IMAGES: '0' });
	assert.match(result.output, /Writing public config/);
	assert.match(result.output, /Starting data services/);
	assert.notEqual(result.status, 0, 'the stand-in refuses the data services');
	return JSON.parse(readFileSync(join(release, 'public/admin.config.json'), 'utf8'));
}

test("the admin's config names this environment's map files on its own CDN, with one slash", () => {
	for (const cdn of ['https://cdn.example.test', 'https://cdn.example.test//']) {
		withRelease({ api: { SPACES_CDN_URL: cdn } }, (release, root) => {
			assert.deepEqual(deployToPublicConfig(release, root), {
				apiUrl: 'https://api.example.test',
				adminUrl: 'https://admin.example.test',
				siteUrl: 'https://shop.example.test',
				mapsUrl: 'https://cdn.example.test/maps/order-atlas',
			});
		});
	}
});

test('--check-only checks a server agent folder when the release has one, and never prints its values', () => {
	withRelease({ agent: {} }, (release, root) => {
		const ok = check(release, root);
		assert.equal(ok.status, 0, ok.output);
		assert.match(ok.output, /Server agent: in this release/);
		assert.doesNotMatch(ok.output, /WARNING/);
		assert.ok(!ok.output.includes(AGENT_KEY));
	});
	// Without one, nothing about an agent is said.
	withRelease({}, (release, root) => assert.doesNotMatch(check(release, root).output, /agent/i));
});

test('a server agent folder that cannot be used is a warning naming settings only: the release still passes', () => {
	const cases = [
		[{ mode: 0o644 }, /agent\/env\/agent\.env may be read by everyone/],
		[{ compose: false }, /agent\/compose\.yaml is missing or empty/],
		[{ image: null }, /AGENT_IMAGE in release\.env is not pinned by digest/],
		[
			{ image: 'registry.test/release-console-agent:latest' },
			/AGENT_IMAGE in release\.env is not pinned by digest/,
		],
		[{ lines: [`OTHER=${MARK}`] }, /holds a line that is not one of its six settings/],
		[{ lines: [`AGENT_KEY=${MARK}`] }, /must hold AGENT_KEY once/],
		[{ env: { CF_ACCESS_CLIENT_SECRET: undefined } }, /must hold CF_ACCESS_CLIENT_SECRET once/],
		[{ env: { AGENT_KEY: '' } }, /AGENT_KEY has no value in agent\/env\/agent\.env/],
		[
			{ env: { CONSOLE_URL: `http://console.${MARK}.test` } },
			/CONSOLE_URL in agent\/env\/agent\.env must start with https:\/\//,
		],
		[
			{ env: { AGENT_ENVIRONMENT: 'production' } },
			/AGENT_ENVIRONMENT in agent\/env\/agent\.env must be DEPLOY_ENV/,
		],
		[{ env: { AGENT_SERVER: 'Saha_Textile' } }, /AGENT_SERVER in agent\/env\/agent\.env is not a server name/],
		[
			{ env: { CF_ACCESS_CLIENT_ID: '' } },
			/CF_ACCESS_CLIENT_ID and CF_ACCESS_CLIENT_SECRET in agent\/env\/agent\.env go together/,
		],
	];
	for (const [agent, message] of cases) {
		withRelease({ agent }, (release, root) => {
			const result = check(release, root);
			assert.equal(result.status, 0, result.output);
			assert.match(result.output, /WARNING: The server agent in this release cannot be started: /);
			assert.match(result.output, message);
			assert.match(result.output, /The release folder passed every check/);
			assert.ok(!result.output.includes(AGENT_KEY));
		});
	}
	withRelease({ release: { DEPLOY_ENV: 'local' }, agent: { env: { AGENT_ENVIRONMENT: 'local' } } }, (release, root) =>
		assert.match(check(release, root).output, /an agent is for a server, not a release on this computer/),
	);
	withRelease({ files: { 'agent/env/agent.env': '' } }, (release, root) =>
		assert.match(check(release, root).output, /agent\/env\/agent\.env is missing or empty/),
	);
});

/**
 * A stand-in for Docker that writes each call (with the three settings the agent's Compose part reads) to a
 * log and answers: the agent's containers from STAND_IN_RUNNING, `image inspect` as STAND_IN_ON_DISK says,
 * and a failed `up` of the agent when STAND_IN_FAIL_UP=1. Everything else succeeds, printing nothing.
 */
function standInDocker(dir) {
	const bin = join(dir, 'stand-in-bin');
	mkdirSync(bin, { recursive: true });
	writeFileSync(
		join(bin, 'docker'),
		[
			'#!/usr/bin/env bash',
			'printf "%s\\n" "AGENT_IMAGE=${AGENT_IMAGE:-} DOCKER_GID=${DOCKER_GID:-} :: $*" >>"$STAND_IN_LOG"',
			'case " $* " in',
			'*" ps --all --quiet --filter label=com.docker.compose.project="*) if [[ -n "${STAND_IN_RUNNING:-}" ]]; then echo "$STAND_IN_RUNNING"; fi ;;',
			'*" image inspect "*) [[ "${STAND_IN_ON_DISK:-0}" == 1 ]] || exit 1 ;;',
			'*" compose "*release-console-agent*" up "*) [[ "${STAND_IN_FAIL_UP:-0}" != 1 ]] || exit 1 ;;',
			'esac',
			'exit 0',
			'',
		].join('\n'),
		{ mode: 0o755 },
	);
	const socket = join(dir, 'docker.sock');
	writeFileSync(socket, '');
	return { bin, socket, log: join(dir, 'docker.log') };
}

/** Runs lib.sh's sync_agent on a release, with the stand-in Docker. */
function syncAgent(release, env = {}) {
	const dir = dirname(release);
	const { bin, socket, log } = standInDocker(dir);
	writeFileSync(log, '');
	const run = spawnSync(
		'bash',
		['-c', 'source "$1/bin/lib.sh"; sync_agent "$1"; echo "answered $?"', 'job', release],
		{
			encoding: 'utf8',
			env: {
				...process.env,
				PATH: `${bin}:${process.env.PATH}`,
				SAHA_TEXTILE_ROOT: join(dir, 'root'),
				AGENT_SOCKET: socket,
				STAND_IN_LOG: log,
				...env,
			},
		},
	);
	const output = `${run.stdout}${run.stderr}`;
	assert.ok(!output.includes(MARK) && !output.includes(AGENT_KEY), 'a value reached the output');
	assert.match(run.stdout, /answered 0\n$/, 'sync_agent always answers 0');
	return { ...run, output, calls: readFileSync(log, 'utf8'), gid: String(statSync(socket).gid) };
}

test('after a deploy the agent is started from its release folder: image by digest, socket group, project beside the stack', () => {
	withRelease({ agent: {} }, (release) => {
		const { output, calls, gid } = syncAgent(release);
		assert.match(output, /Server agent started or updated/);
		assert.match(calls, new RegExp(`:: pull --quiet ${AGENT_IMAGE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\n`));
		const up = calls.split('\n').find((line) => / compose .* up /.test(line)) ?? '';
		assert.ok(up.startsWith(`AGENT_IMAGE=${AGENT_IMAGE} DOCKER_GID=${gid} :: compose`), up);
		assert.ok(
			up.includes(
				`--project-name saha-textile-release-console-agent --project-directory ${release}/agent --file ${release}/agent/compose.yaml up --detach --no-build --pull never`,
			),
			up,
		);
		// Only the agent's group (the socket's) may read its settings, besides root.
		assert.equal(statSync(join(release, 'agent/env/agent.env')).mode & 0o777, 0o640);
		assert.equal(String(statSync(join(release, 'agent/env/agent.env')).gid), gid);
	});
	// Its image already on disk (a rollback has no registry sign-in): no pull.
	withRelease({ agent: {} }, (release) => {
		assert.doesNotMatch(syncAgent(release, { STAND_IN_ON_DISK: '1' }).calls, / pull /);
	});
	// Another stack's project (the production proof's) gets its own agent project, never the server's.
	withRelease({ agent: {} }, (release) => {
		assert.match(
			syncAgent(release, { COMPOSE_PROJECT: 'saha-textile-proof' }).calls,
			/--project-name saha-textile-proof-release-console-agent /,
		);
	});
});

test('an agent that does not start, or a folder that cannot be used, is a warning: the deploy still answers 0', () => {
	withRelease({ agent: {} }, (release) => {
		const { stderr } = syncAgent(release, { STAND_IN_FAIL_UP: '1' });
		assert.match(
			stderr,
			/^WARNING: The server agent did not start: read its log over SSH\. The release is live all the same\.$/m,
		);
	});
	withRelease({ agent: { env: { CONSOLE_URL: `http://console.${MARK}.test` } } }, (release) => {
		const { stderr, calls } = syncAgent(release);
		assert.match(
			stderr,
			/WARNING: The server agent was not started: CONSOLE_URL in agent\/env\/agent\.env must start with https:\/\//,
		);
		assert.equal(calls, '', 'Docker is not asked for anything');
	});
});

test('a release without an agent stops and removes one still running; with none running it says nothing', () => {
	withRelease({}, (release) => {
		const { stdout, calls } = syncAgent(release, { STAND_IN_RUNNING: 'abc123' });
		assert.match(stdout, /Server agent: none in this release, so the one running was stopped and removed/);
		assert.match(
			calls,
			/:: ps --all --quiet --filter label=com\.docker\.compose\.project=saha-textile-release-console-agent\n/,
		);
		assert.match(calls, /:: rm --force abc123\n/);
		assert.match(calls, /:: network rm saha-textile-release-console-agent_default\n/);
	});
	withRelease({}, (release) => {
		const { stdout, stderr, calls } = syncAgent(release);
		assert.equal(`${stdout}${stderr}`, 'answered 0\n');
		assert.doesNotMatch(calls, / rm /);
	});
	// Never on this computer: Docker is not even asked.
	withRelease({ release: { DEPLOY_ENV: 'local' } }, (release) => {
		assert.equal(syncAgent(release, { STAND_IN_RUNNING: 'abc123' }).calls, '');
	});
});

test('a rollback brings back the agent of the release it returns to, or stops it when that release had none', () => {
	for (const withAgent of [true, false]) {
		withRelease(withAgent ? { agent: {} } : {}, (previous) => {
			const dir = dirname(previous);
			const root = join(dir, 'root');
			const current = join(dir, 'current-release');
			cpSync(previous, current, { recursive: true });
			rmSync(join(current, 'agent'), { recursive: true, force: true });
			for (const release of [previous, current]) {
				cpSync(join(ROOT, 'docker/production/nginx'), join(release, 'nginx'), { recursive: true });
				mkdirSync(join(release, 'public'), { recursive: true });
				writeFileSync(join(release, 'public/storefront.config.json'), '{}\n');
			}
			mkdirSync(root, { recursive: true });
			symlinkSync(current, join(root, 'current'));
			symlinkSync(previous, join(root, 'previous'));
			const { bin, socket, log } = standInDocker(dir);
			writeFileSync(log, '');
			const run = spawnSync('bash', [join(current, 'bin/rollback.sh')], {
				encoding: 'utf8',
				env: {
					...process.env,
					PATH: `${bin}:${process.env.PATH}`,
					SAHA_TEXTILE_ROOT: root,
					AGENT_SOCKET: socket,
					STAND_IN_LOG: log,
					STAND_IN_RUNNING: withAgent ? '' : 'abc123',
					HEALTH_TIMEOUT: '5',
				},
			});
			const output = `${run.stdout}${run.stderr}`;
			assert.equal(run.status, 0, output);
			assert.match(output, /Rollback finished/);
			assert.ok(!output.includes(MARK) && !output.includes(AGENT_KEY));
			const calls = readFileSync(log, 'utf8');
			if (withAgent) {
				assert.match(output, /Server agent started or updated/);
				assert.ok(calls.includes(`--project-directory ${previous}/agent`), calls);
			} else {
				assert.match(output, /Server agent: none in this release, so the one running was stopped and removed/);
				assert.match(calls, /:: rm --force abc123\n/);
			}
			assert.ok(existsSync(join(root, 'current')));
		});
	}
});
