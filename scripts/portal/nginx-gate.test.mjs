import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

/**
 * The portal's Nginx (docker/developer-portal/nginx) and its question about every request: the settings that keep it
 * closed, and, when asked (PORTAL_NGINX_CHECK=1 on a machine with Docker), the pinned Nginx itself run with them in
 * front of a small program that answers as apps/portal-answers does.
 */
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const NGINX = join(ROOT, 'docker/developer-portal/nginx');
const conf = readFileSync(join(NGINX, 'portal.conf'), 'utf8');
const NGINX_IMAGE = /^ARG NGINX_IMAGE=(\S+)$/m.exec(
	readFileSync(join(ROOT, 'docker/developer-portal/Dockerfile'), 'utf8'),
)?.[1];

/** Each `location` of portal.conf with what is inside it. */
function locations() {
	return [...conf.matchAll(/^\tlocation (.+) \{\n([\s\S]*?)^\t\}/gm)].map(([, name, body]) => ({ name, body }));
}

test('the question is asked for the whole server, and only the sign-in’s own addresses go without it', () => {
	const beforeFirst = conf.slice(0, conf.indexOf('\tlocation '));
	assert.match(beforeFirst, /^\tauth_request \/__portal\/check;$/m);
	assert.match(beforeFirst, /^\terror_page 500 502 503 504 =503 @closed;$/m);
	const open = locations()
		.filter(({ body }) => body.includes('auth_request off;'))
		.map(({ name }) => name);
	assert.deepEqual(open, [
		'= /__portal/check',
		'~ ^/__portal/(who|find|enter|alive|lock|machine)$',
		'= /__portal/login',
		'^~ /__portal/login/',
		'= /__portal/session.js',
		'@sign_in',
		'@questions_page',
		'@closed',
		'@program_down',
		'= /__portal/health',
		'^~ /live/',
	]);
});

test('every settings file is in the image, and the sandbox never gets the person’s token or session', () => {
	const dockerfile = readFileSync(join(ROOT, 'docker/developer-portal/Dockerfile'), 'utf8');
	for (const file of readdirSync(NGINX))
		assert.ok(dockerfile.includes(`docker/developer-portal/nginx/${file}`), file);
	const sandbox = readFileSync(join(NGINX, 'sandbox-proxy.conf'), 'utf8');
	assert.match(sandbox, /^proxy_set_header Cf-Access-Jwt-Assertion "";$/m);
	assert.match(sandbox, /^proxy_set_header Cookie +\$portal_sandbox_cookies;$/m);
});

const docker = (...args) => spawnSync('docker', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
const asked = process.env.PORTAL_NGINX_CHECK === '1' && docker('info').status === 0;

/** Answers `check` by the cookie `as` (developer, guest), and everything else with what it was sent. */
const PROGRAM = `require('node:http').createServer((req, res) => {
	const as = /(?:^|; )as=(\\w+)/.exec(req.headers.cookie ?? '')?.[1];
	if (req.url === '/__portal/check') {
		const guest = as === 'guest' && !/^\\/assets\\/|questions-for-our-ca$/.test(req.headers['x-portal-uri']);
		res.writeHead(as === undefined ? 401 : guest ? 403 : 204).end();
	} else {
		res.writeHead(200, { 'content-type': 'application/json' });
		res.end(JSON.stringify({ url: req.url, method: req.method, host: req.headers.host, cookie: req.headers.cookie }));
	}
}).listen(8090, '0.0.0.0');`;

test(
	'the pinned Nginx: nothing opens without a yes, and a program that is down closes the portal',
	{ skip: asked ? false : 'set PORTAL_NGINX_CHECK=1 on a machine with Docker' },
	async () => {
		const name = `portal-nginx-check-${randomBytes(4).toString('hex')}`;
		const dir = mkdtempSync(join(tmpdir(), 'portal-nginx-'));
		const files = {
			'index.html': 'HOME',
			'404.html': 'NOT FOUND PAGE',
			'deep/page.html': 'DEEP',
			'engineering-live-context/questions-for-our-ca.html': 'QUESTIONS',
			'assets/js/main.js': 'SCRIPT',
			'storybook/index.html': 'STORYBOOK',
			'portal-build.json': '{}',
			'__portal/login/index.html': 'SIGN IN',
			'__portal/login/closed.html': 'CLOSED',
			'__portal/login/identity-loom.js': 'LOOM',
			'__portal/session.js': 'SESSION',
		};
		for (const [file, text] of Object.entries(files)) {
			mkdirSync(dirname(join(dir, 'site', file)), { recursive: true });
			writeFileSync(join(dir, 'site', file), text);
		}
		writeFileSync(join(dir, 'program.js'), PROGRAM);
		mkdirSync(join(dir, 'tmp'));
		// The sandbox block 40-portal-sandbox.sh writes, sent to the same small program.
		writeFileSync(
			join(dir, 'sandbox.conf'),
			'location /sandbox/api/ {\n\tset $sandbox http://portal-answers:8090;\n\tproxy_pass $sandbox;\n\tinclude /etc/nginx/portal/sandbox-proxy.conf;\n}\n',
		);
		const sandboxed = readFileSync(join(NGINX, 'portal.conf'), 'utf8').replace(
			'/tmp/portal-sandbox.conf',
			'/check/sandbox.conf',
		);
		writeFileSync(join(dir, 'portal.conf'), sandboxed);
		const mounts = readdirSync(NGINX)
			.filter((file) => file !== 'nginx.conf' && file !== 'portal.conf')
			.flatMap((file) => ['-v', `${join(NGINX, file)}:/etc/nginx/portal/${file}:ro`]);
		const ran = (result) => assert.equal(result.status, 0, result.stderr);
		try {
			ran(docker('network', 'create', name));
			const program = ['run', '-d', '--name', `${name}-program`, '--network', name];
			ran(
				docker(
					...program,
					...['--network-alias', 'portal-answers', '-v', `${dir}/program.js:/program.js:ro`],
					...['node:24.22.3-alpine', 'node', '/program.js'],
				),
			);
			ran(
				docker(
					...['run', '-d', '--name', `${name}-nginx`, '--network', name, '-p', '127.0.0.1::8081'],
					...['--read-only', '--tmpfs', '/tmp:uid=101,gid=101,mode=0700', '--user', 'nginx'],
					...[
						'-v',
						`${dir}/site:/usr/share/nginx/html:ro`,
						'-v',
						`${dir}/sandbox.conf:/check/sandbox.conf:ro`,
					],
					...['-v', `${join(NGINX, 'nginx.conf')}:/etc/nginx/nginx.conf:ro`],
					...['-v', `${dir}/portal.conf:/etc/nginx/portal/portal.conf:ro`, ...mounts],
					...[String(NGINX_IMAGE), 'nginx', '-g', 'daemon off;'],
				),
			);
			const port = docker('port', `${name}-nginx`, '8081/tcp').stdout.trim().split(':').at(-1);
			const ask = async (path, { as, page = false, ...init } = {}) => {
				const answer = await fetch(`http://127.0.0.1:${port}${path}`, {
					redirect: 'manual',
					...init,
					headers: {
						...(page ? { 'sec-fetch-dest': 'document' } : { 'sec-fetch-dest': 'script' }),
						...(as ? { cookie: `as=${as}` } : {}),
						...init.headers,
					},
				});
				return {
					status: answer.status,
					to: answer.headers.get('location'),
					cache: answer.headers.get('cache-control'),
					text: await answer.text(),
				};
			};
			for (let tries = 0; tries < 60; tries++) {
				const up = await ask('/__portal/health').catch(() => ({ text: '' }));
				if (up.text === 'ok\n' && (await ask('/', { as: 'developer' })).status === 200) break;
				await new Promise((done) => setTimeout(done, 250));
			}

			// Nobody: a page goes to the sign-in with its own address, a file is refused.
			for (const path of [
				'/',
				'/deep/page?a=1&b=2',
				'/storybook/',
				'/no/such/page',
				'/guides/',
				'/sandbox/api/x',
			]) {
				const answer = await ask(path, { page: true });
				assert.deepEqual([answer.status, answer.to], [303, `/__portal/login?next=${path}`]);
			}
			for (const path of ['/assets/js/main.js', '/portal-build.json', '/deep/page', '/.env', '/nothing.js']) {
				const answer = await ask(path);
				assert.equal(answer.status, 401, path);
				assert.doesNotMatch(answer.text, /SCRIPT|DEEP|NOT FOUND PAGE|\{\}/);
			}
			// A browser too old to say what it wants a file for: by what it takes.
			const older = { headers: { 'sec-fetch-dest': '', accept: 'text/html,*/*' } };
			assert.equal((await ask('/deep/page', older)).status, 303);
			assert.equal((await ask('/', { method: 'POST' })).status, 405);

			// A developer: everything, as before.
			const dev = { as: 'developer', page: true };
			assert.equal((await ask('/', dev)).text, 'HOME');
			assert.equal((await ask('/deep/page', dev)).text, 'DEEP');
			assert.equal((await ask('/storybook/', dev)).text, 'STORYBOOK');
			const missing = await ask('/no/such/page', dev);
			assert.deepEqual([missing.status, missing.text], [404, 'NOT FOUND PAGE']);
			assert.equal((await ask('/.env', dev)).status, 404);
			assert.match(String((await ask('/assets/js/main.js', { as: 'developer' })).cache), /immutable/);

			// An owner or a CA: their page and its files.
			const guest = { as: 'guest', page: true };
			assert.equal((await ask('/engineering-live-context/questions-for-our-ca', guest)).text, 'QUESTIONS');
			assert.equal((await ask('/assets/js/main.js', { as: 'guest' })).text, 'SCRIPT');
			const elsewhere = await ask('/deep/page', guest);
			assert.deepEqual([elsewhere.status, elsewhere.to], [303, '/engineering-live-context/questions-for-our-ca']);
			assert.equal((await ask('/portal-build.json', { as: 'guest' })).status, 403);

			// The sign-in's own files need no session; the question itself can't be asked from outside.
			assert.equal((await ask('/__portal/login?next=/x', { page: true })).text, 'SIGN IN');
			assert.equal((await ask('/__portal/login/identity-loom.js')).text, 'LOOM');
			assert.equal((await ask('/__portal/session.js')).text, 'SESSION');
			assert.equal((await ask('/__portal/check', { as: 'developer' })).status, 404);
			const who = JSON.parse((await ask('/__portal/who', { as: 'x' })).text);
			assert.deepEqual([who.url, who.host], ['/__portal/who', `127.0.0.1:${port}`]);
			assert.equal(JSON.parse((await ask('/live/state?since=3')).text).url, '/live/state?since=3');

			// The sandbox: its own cookies only.
			const cookie =
				'__Host-st_portal_session=abc; as=developer; CF_Authorization=ey.x.y; __Host-st_cart=1; st_portal_session=z';
			const sent = JSON.parse((await ask('/sandbox/api/x', { headers: { cookie } })).text);
			assert.equal(sent.cookie, '; as=developer; __Host-st_cart=1');

			// The program down: every address is closed, and the page says so.
			ran(docker('stop', '-t', '1', `${name}-program`));
			await new Promise((done) => setTimeout(done, 1500));
			for (const path of ['/', '/assets/js/main.js', '/portal-build.json', '/no/such/page']) {
				const answer = await ask(path, dev);
				assert.deepEqual([answer.status, answer.text], [503, 'CLOSED'], path);
			}
			const down = await ask('/__portal/who');
			assert.deepEqual([down.status, JSON.parse(down.text).error], [502, 'answers_unreachable']);
			assert.equal((await ask('/live/state')).status, 502);
			assert.equal((await ask('/__portal/login', { page: true })).text, 'SIGN IN');
			assert.equal((await ask('/__portal/health')).text, 'ok\n');

			// And back again.
			ran(docker('start', `${name}-program`));
			let back = { status: 0 };
			for (let tries = 0; tries < 60 && back.status !== 200; tries++) {
				await new Promise((done) => setTimeout(done, 500));
				back = await ask('/', dev);
			}
			assert.equal(back.status, 200);
		} finally {
			docker('rm', '-f', `${name}-program`, `${name}-nginx`);
			docker('network', 'rm', name);
			rmSync(dir, { recursive: true, force: true });
		}
	},
);
