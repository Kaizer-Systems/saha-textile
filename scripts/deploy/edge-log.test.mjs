/**
 * One-time links and logs: the edge's error log holds no request's address, and what bin/observe.sh gives the Release
 * Console is masked line by line. Nginx itself answers in the image the stack runs, with the line of
 * docker/production/nginx/edge.conf.template that decides it; that part is skipped where Docker is not installed.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { ROOT } from './plan-layout.mjs';

const read = (path) => readFileSync(join(ROOT, path), 'utf8');
const TEMPLATE = read('docker/production/nginx/edge.conf.template');
const ADMIN = read('docker/images/admin-nginx.conf');
const OBSERVE = join(ROOT, 'docker/production/bin/observe.sh');
const IMAGE = /image: (nginx:[^\s]+)/.exec(read('docker/production/parts/edge.yaml'))[1];
const run = (command, args, options = {}) => spawnSync(command, args, { encoding: 'utf8', ...options });
/** The image is here already: the test never waits for a download. */
const ready = run('docker', ['image', 'inspect', IMAGE]).status === 0;

test('the error log: the critical errors only, for the edge and for the admin behind it', () => {
	const line = /^\s*error_log \/var\/log\/nginx\/error\.log crit;$/m;
	// Outside every server block of the edge, so it holds for each of them.
	assert.match(TEMPLATE.slice(0, TEMPLATE.indexOf('\nserver {')), line);
	assert.match(ADMIN, line);
	assert.equal(TEMPLATE.match(/^\s*error_log /gm).length, 1);
});

test(
	'Nginx: a request that fails, is limited or asks for a missing file leaves no address in the error log',
	{ skip: !ready && `${IMAGE} is not on this machine` },
	() => {
		const setting = /^error_log .*$/m.exec(TEMPLATE)[0];
		const asked = [
			'/pay/ONE-TIME-1',
			'/auth/accept-invite?token=ONE-TIME-2',
			'/limited?code=ONE-TIME-3',
			'/limited?code=ONE-TIME-3',
			'/missing.js?key=ONE-TIME-4',
		];
		/** What the container wrote on its error log after the requests, with this line in the edge's place for it. */
		const errors = (line) => {
			const dir = mkdtempSync(join(tmpdir(), 'edge-log-'));
			writeFileSync(
				join(dir, 'default.conf'),
				`${line}
limit_req_zone $server_name zone=one:1m rate=1r/m;
server {
	listen 80;
	location / { proxy_pass http://127.0.0.1:9; }
	location /limited { limit_req zone=one; return 200; }
	location = /limited { limit_req zone=one; proxy_pass http://127.0.0.1:9; }
	location = /missing.js { root /usr/share/nginx/html; }
}
`,
			);
			const id = run('docker', [
				'run',
				'-d',
				'-v',
				`${join(dir, 'default.conf')}:/etc/nginx/conf.d/default.conf:ro`,
				IMAGE,
			]);
			assert.equal(id.status, 0, id.stderr);
			const container = id.stdout.trim();
			try {
				const ask = (path) =>
					run('docker', ['exec', container, 'wget', '-q', '-O', '-', `http://127.0.0.1${path}`]);
				for (let tries = 0; ask('/').stderr.includes('refused') && tries < 200; tries += 1)
					run('sleep', ['0.1']);
				for (const path of asked) assert.notEqual(ask(path).status, 0, path);
				return run('docker', ['logs', container]).stderr;
			} finally {
				run('docker', ['rm', '-f', '-v', container]);
			}
		};
		// Without the line Nginx writes every one of them, so the requests above are the ones that matter.
		const before = errors('');
		for (const secret of ['ONE-TIME-1', 'ONE-TIME-2', 'ONE-TIME-3', 'ONE-TIME-4'])
			assert.ok(before.includes(secret), secret);
		assert.doesNotMatch(errors(setting), /ONE-TIME/);
	},
);

test('observe.sh logs: a one-time value is a placeholder in every line it gives out, whoever wrote it', () => {
	const dir = mkdtempSync(join(tmpdir(), 'observe-'));
	const lines = [
		'2026/12/16 10:00:00 [crit] 7#7: *1 connect() failed, request: "GET /en/pay/ONE-TIME-1?lang=en HTTP/2.0", upstream: "http://10.0.0.2:4200/en/pay/ONE-TIME-1?lang=en", referrer: "https://admin.test/auth/accept-invite?token=ONE-TIME-2"',
		'{"kind":"edge","uri":"/auth/google?state=ONE-TIME-3&code=ONE-TIME-4&lang=en"}',
		'looked up /catalog/seo-route?path=%2Fpay%2FONE-TIME-5%3Ftoken%3DONE-TIME-6%26lang%3Den',
		'{"uri":"/en/pay/{{token}}?token={{token}}","level":"info"}',
		'GET /en/payments?page=2&sort=code and /products?q=token',
	];
	writeFileSync(join(dir, 'lines'), `${lines.join('\n')}\n`);
	mkdirSync(join(dir, 'bin'));
	writeFileSync(
		join(dir, 'bin', 'docker'),
		`#!/usr/bin/env bash\nif [[ "$1" == ps ]]; then echo c1; else cat "${dir}/lines" >&2; fi\n`,
	);
	chmodSync(join(dir, 'bin', 'docker'), 0o755);
	const asked = run('bash', [OBSERVE, 'logs edge'], {
		env: { ...process.env, PATH: `${dir}/bin:${process.env.PATH}` },
	});
	assert.equal(asked.status, 0, asked.stderr);
	const given = JSON.parse(asked.stdout).lines;
	assert.doesNotMatch(asked.stdout, /ONE-TIME/);
	assert.match(given[0], /"GET \/en\/pay\/\{\{token\}\}\?lang=en HTTP\/2\.0"/);
	assert.match(given[0], /accept-invite\?token=\{\{token\}\}"$/);
	assert.equal(given[1], '{"kind":"edge","uri":"/auth/google?state={{state}}&code={{code}}&lang=en"}');
	assert.equal(given[2], 'looked up /catalog/seo-route?path=%2Fpay%2F{{token}}%3Ftoken%3D{{token}}%26lang%3Den');
	// A line already masked, and an address with nothing to hide, stay as they are.
	assert.deepEqual(given.slice(3), lines.slice(3));
	// The names are the edge's own list.
	const names = /\(\?<log_a_name>([a-z_|]+)\)/.exec(TEMPLATE)[1];
	const here = /names = \('([a-z_|]+)'\s+'([a-z_|]+)'\)/.exec(readFileSync(OBSERVE, 'utf8'));
	assert.equal(`${here[1]}${here[2]}`, names);
});
