/**
 * The edge's settings (docker/production/nginx/edge.conf.template and proxy.conf; droplet brief R2-A and the micro-cache
 * of SC2): what the file says, Nginx's own check of it in the image the stack runs (`nginx -t`, both TLS modes, the
 * lists of copies written by bin/lib.sh in both forms), and a run of the edge in front of stand-in copies that shows
 * the spreading, the retries, the micro-cache and the per-copy log. The Docker parts are skipped where Docker is not
 * installed.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { ROOT } from './plan-layout.mjs';

const NGINX = join(ROOT, 'docker/production/nginx');
const LIB = join(ROOT, 'docker/production/bin/lib.sh');
const TEMPLATE = readFileSync(join(NGINX, 'edge.conf.template'), 'utf8');
const PROXY = readFileSync(join(NGINX, 'proxy.conf'), 'utf8');
/** The image the stack runs (docker/production/parts/edge.yaml). */
const IMAGE = /image: (nginx:[^\s]+)/.exec(readFileSync(join(ROOT, 'docker/production/parts/edge.yaml'), 'utf8'))?.[1];
const NODE_IMAGE = /^ARG NODE_IMAGE=(\S+)$/m.exec(readFileSync(join(ROOT, 'docker/images/Dockerfile'), 'utf8'))?.[1];
const docker = spawnSync('docker', ['version'], { encoding: 'utf8' }).status === 0;
const run = (command, args, options = {}) => spawnSync(command, args, { encoding: 'utf8', ...options });

/** The edge's folders as a server holds them: snippets (with the lists of copies), the template, certificates. */
function edgeFolder(lists = []) {
	const dir = mkdtempSync(join(tmpdir(), 'edge-config-'));
	const root = join(dir, 'root');
	const snippets = join(root, 'edge', 'snippets');
	mkdirSync(snippets, { recursive: true });
	mkdirSync(join(dir, 'templates'));
	mkdirSync(join(dir, 'certs'));
	for (const name of [
		'proxy.conf',
		'tls-cloudflare.conf',
		'tls-public.conf',
		'edge-cloudflare.conf',
		'edge-public.conf',
	])
		cpSync(join(NGINX, name), join(snippets, name));
	cpSync(join(NGINX, 'edge.conf.template'), join(dir, 'templates', 'default.conf.template'));
	const script = ['source "$LIB"', 'for s in storefront api admin; do write_upstream "$s"; done', ...lists].join(
		'\n',
	);
	const written = run('bash', ['-c', script], { env: { ...process.env, LIB, SAHA_TEXTILE_ROOT: root } });
	assert.equal(written.status, 0, written.stderr);
	// No scaler on this server: the scaler's line is an empty file (lib.sh sync_edge).
	writeFileSync(join(snippets, 'scaler-log.conf'), '');
	writeFileSync(join(snippets, 'private-health.conf'), '');
	const key = join(dir, 'certs', 'origin.key');
	const made = run('openssl', [
		'req',
		'-x509',
		'-newkey',
		'rsa:2048',
		'-nodes',
		'-keyout',
		key,
		'-out',
		join(dir, 'certs', 'origin.pem'),
		'-days',
		'2',
		'-subj',
		'/CN=edge.test',
	]);
	assert.equal(made.status, 0, made.stderr);
	cpSync(join(dir, 'certs', 'origin.pem'), join(dir, 'certs', 'cloudflare-client-ca.pem'));
	return { dir, root, snippets };
}

/** `docker run` arguments for the edge with these folders, as parts/edge.yaml mounts them. */
function edgeArgs(folder, { tls, subnet = '172.30.0.0/24', gateway = '172.30.0.1', fallback = '' }) {
	const env = {
		EDGE_PORT: '443',
		EDGE_TLS: tls,
		STOREFRONT_HOST: 'shop.test',
		ADMIN_HOST: 'admin.test',
		API_HOST: 'api.test',
		CDN_HOST: 'cdn.test',
		SPACES_HOST: 'spaces.test',
		CCAVENUE_HOST: 'pay.test',
		PAYMENT_RETURN_PATH: '/payments/ccavenue/return',
		PRIVATE_SUBNET: subnet,
		PRIVATE_GATEWAY: gateway,
	};
	return [
		...Object.entries(env).flatMap(([name, value]) => ['-e', `${name}=${value}`]),
		'-v',
		`${join(folder.dir, 'templates')}:/etc/nginx/templates:ro`,
		'-v',
		`${folder.snippets}:/etc/nginx/snippets:ro`,
		...['origin.pem', 'origin.key', 'cloudflare-client-ca.pem'].flatMap((name) => [
			'-v',
			`${join(folder.dir, 'certs', name)}:/etc/nginx/certs/${name}:ro`,
		]),
		...(fallback ? ['-v', `${fallback}:/etc/nginx/fallback:ro`] : []),
	];
}

/**
 * A stand-in copy: logs each request, drops the connection on /crash, answers its own 503 on /busy when BUSY, and
 * closes the connection after each answer when ONE_ANSWER_A_CONNECTION (the edge then keeps none to it).
 */
const STUB = `const http = require('http'); const os = require('os');
http.createServer((req, res) => {
	req.resume();
	req.on('end', () => {
		console.log(JSON.stringify({ method: req.method, url: req.url, connection: req.headers.connection || '' }));
		if (req.url.startsWith('/crash')) return req.socket.destroy();
		if (process.env.ONE_ANSWER_A_CONNECTION) res.setHeader('connection', 'close');
		// A copy whose page queue is full (the shop's own 503, no-store).
		if (process.env.BUSY && req.url.startsWith('/busy')) { res.statusCode = 503; res.setHeader('cache-control', 'no-store'); return res.end('busy'); }
		res.setHeader('content-type', 'application/json');
		res.end(JSON.stringify({ host: os.hostname(), cookie: req.headers.cookie || '' }));
	});
}).listen(Number(process.env.PORT));
`;

/** A client on the edge's network: each step [host, method, path, cookie] in turn, or all at once with `together`. */
const CLIENT = `const https = require('https');
const ask = ([host, method, path, cookie]) => new Promise((done) => {
	const req = https.request({ host: 'edge', port: 443, method, path, servername: host, rejectUnauthorized: false,
		agent: false, headers: { host, ...(cookie ? { cookie } : {}) } }, (res) => {
		let body = ''; res.on('data', (chunk) => (body += chunk));
		res.on('end', () => done({ status: res.statusCode, cache: res.headers['x-edge-cache'] || '', body }));
	});
	req.on('error', (error) => done({ error: error.message }));
	req.end();
});
const steps = JSON.parse(process.argv[2]);
(async () => {
	const out = [];
	if (process.argv[3] === 'together') out.push(...(await Promise.all(steps.map(ask))));
	else for (const step of steps) out.push(await ask(step));
	console.log(JSON.stringify(out));
})();
`;

/**
 * A stand-in for the server's own resolver, which Docker's DNS asks about a name no container answers to. It answers
 * every question with no record and the code in ANSWER: 3 is "no such name", 2 a failure.
 */
const RESOLVER = `const socket = require('dgram').createSocket('udp4');
socket.on('message', (question, from) => {
	// The header is 12 bytes; the name's labels end at a zero byte, and the type and class follow in 4 more.
	let end = 12;
	while (question[end]) end += question[end] + 1;
	const answer = Buffer.from(question.subarray(0, end + 5));
	// An answer, recursion asked for and on offer, the code; no answer, authority or extra record.
	answer[2] = 0x81; answer[3] = 0x80 | Number(process.env.ANSWER);
	answer.writeUInt16BE(0, 6); answer.writeUInt16BE(0, 8); answer.writeUInt16BE(0, 10);
	socket.send(answer, from.port, from.address);
}).bind(53);
`;

/**
 * What the edge itself wrote, for the output of a run that failed: its line for each request (every try's copy,
 * status and connect time) and its error lines (a copy that refused or did not answer, a list it could not read).
 */
function edgeEvidence(edge) {
	const logs = run('docker', ['logs', '--timestamps', edge]);
	const kept = (text, wanted) => (text ?? '').split('\n').filter(wanted);
	return [
		`What ${edge} wrote:`,
		...kept(logs.stdout, (line) => line.includes('"kind":"edge"')),
		...kept(logs.stderr, (line) => /\[(?:error|crit|alert|emerg)\]/.test(line)),
	].join('\n');
}

test('the edge file: an upstream per part from its lists, least busy first, kept connections, per-copy log', () => {
	for (const part of ['storefront', 'api', 'admin']) {
		const block = new RegExp(`upstream ${part} \\{([^}]*)\\}`).exec(TEMPLATE)?.[1] ?? '';
		assert.match(block, new RegExp(`zone ${part} `), part);
		assert.match(block, /least_conn;/, part);
		assert.match(block, new RegExp(`include /etc/nginx/snippets/upstreams/${part}\\.conf;`), part);
		assert.match(block, new RegExp(`include /etc/nginx/snippets/upstreams/${part}-backup\\.conf;`), part);
		assert.match(block, /keepalive \d+;/, part);
		assert.match(block, /keepalive_timeout \d+s;/, part);
		assert.match(TEMPLATE, new RegExp(`proxy_pass http://${part};`), part);
	}
	// No route finds a copy its own old way any more.
	assert.doesNotMatch(TEMPLATE, /set \$upstream/);
	assert.match(TEMPLATE, /^resolver 127\.0\.0\.11 valid=1s ipv6=off;$/m);
	// A list that could not be read is asked for again after a second, not after Nginx's own 30.
	assert.match(TEMPLATE, /^resolver_timeout 1s;$/m);
	// A plain request sends no Connection header, so the kept connection is reused.
	assert.match(TEMPLATE, /map \$http_upgrade \$connection_upgrade \{ default upgrade; '' ''; \}/);
	for (const field of [
		'"upstream":"$upstream_addr"',
		'"upstream_status":"$upstream_status"',
		'"edge_cache":"$upstream_cache_status"',
	])
		assert.ok(TEMPLATE.includes(field), field);
	// Retries: only before an answer began, three at most, within 10 s; PUT and DELETE once only.
	assert.match(PROXY, /^proxy_next_upstream\s+error timeout;$/m);
	assert.match(PROXY, /^proxy_next_upstream_tries\s+3;$/m);
	assert.match(PROXY, /^proxy_next_upstream_timeout\s+10s;$/m);
	assert.match(TEMPLATE, /map \$request_method \$api_send_once \{\s+default 0;\s+PUT\s+1;\s+DELETE\s+1;\s+\}/);
	for (const name of ['@api_once', '@auth_once']) {
		const block = new RegExp(`location ${name} \\{([^}]*)\\}`).exec(TEMPLATE)?.[1] ?? '';
		assert.match(block, /proxy_next_upstream off;/, name);
	}
	assert.match(new RegExp('location @auth_once \\{([^}]*)\\}').exec(TEMPLATE)?.[1] ?? '', /limit_req zone=sign_in/);
	// A read whose last try never connected is asked once more, from the list as it is then; nothing else ever is.
	const readMap = /map "\$request_method:\$upstream_connect_time" \$read_never_connected \{\n([^}]*)\}/.exec(
		TEMPLATE,
	)?.[1];
	assert.equal(readMap, '\tvolatile;\n\tdefault                    0;\n\t"~^(GET|HEAD):(.*[,:] )?-$" 1;\n');
	const never = new RegExp('^(GET|HEAD):(.*[,:] )?-$');
	assert.ok(never.test('GET:-') && never.test('HEAD:-, -') && never.test('GET:0.001, - : -'));
	assert.ok(!never.test('POST:-') && !never.test('GET:0.002') && !never.test('DELETE:-'));
	for (const [failed, again, otherwise] of [
		['storefront_failed', '@storefront_again', '@storefront_unavailable'],
		['api_failed', '@api_again', '@api_unavailable'],
		['auth_failed', '@auth_again', '@api_unavailable'],
	]) {
		const choice = new RegExp(`map \\$read_never_connected \\$${failed} \\{\\n([^}]*)\\}`).exec(TEMPLATE)?.[1];
		assert.equal(choice, `\t1       ${again};\n\tdefault ${otherwise};\n`, failed);
		assert.ok(TEMPLATE.includes(`error_page 502 503 504 = $${failed};`), failed);
		const block = new RegExp(`location ${again} \\{([^}]*)\\}`).exec(TEMPLATE)?.[1] ?? '';
		// Asked once only: its own failure is the back-in-a-moment page or the JSON 503, never another ask.
		assert.match(block, /error_page 502 503 504 =503 (?:@api_unavailable|\/__fallback\/)/, again);
		assert.doesNotMatch(block, /_failed/, again);
	}
	assert.doesNotMatch(/location @auth_again \{([^}]*)\}/.exec(TEMPLATE)?.[1] ?? 'limit_req', /limit_req/);
	// Every save still goes to @api_once, @auth_once or @storefront_send_once, none of which asks again.
	assert.doesNotMatch(/location @storefront_send_once \{([^}]*)\}/.exec(TEMPLATE)?.[1] ?? '_failed', /_failed/);
	// The status page listens on a port the edge never publishes.
	assert.match(TEMPLATE, /listen 8090;[\s\S]*?deny all;[\s\S]*?stub_status;/);
	assert.doesNotMatch(readFileSync(join(ROOT, 'docker/production/parts/edge.yaml'), 'utf8'), /8090/);
	// Brotli needs a module the official image does not carry: gzip it is.
	assert.match(TEMPLATE, /^gzip on;$/m);
	assert.doesNotMatch(TEMPLATE, /^\s*brotli\b/m);
});

test('the books import and the exports: a location each with its own request limit, the same as the API’s; the site keeps its own', () => {
	// The one ceiling (a 5 MB file) and the request limit that follows from it, as the contract states them.
	const contract = ['values.ts', 'books-import.ts', 'export-parts.ts']
		.map((file) => readFileSync(join(ROOT, 'packages/contracts/src', file), 'utf8'))
		.join('\n');
	const megabytes = (name) => {
		const found = new RegExp(`export const ${name} = (\\d+) \\* 1024 \\* 1024;`).exec(contract);
		assert.ok(found, `${name} is stated in megabytes in the contract`);
		return Number(found[1]);
	};
	const file = megabytes('IMPORT_FILE_MAX_BYTES');
	const body = megabytes('IMPORT_BODY_MAX_BYTES');
	// A file's text can double when written as JSON; the request holds that and the person's choices.
	assert.ok(body >= 2 * file + 1, `a ${file} MB file fits a ${body} MB request`);
	const rows = megabytes('EXPORT_BODY_MAX_BYTES');
	const stack = readFileSync(join(ROOT, 'docker/stack/nginx/edge.conf'), 'utf8');
	for (const [name, text] of [
		['the server template', TEMPLATE],
		['the stack', stack],
	]) {
		// The whole site's limit is untouched, and stated once.
		assert.deepEqual(text.match(/^client_max_body_size [^;]+;/gm), ['client_max_body_size 2m;'], name);
		// Two larger limits, and only inside the two routes' own locations.
		assert.deepEqual(
			text.match(/client_max_body_size [^;]+;/g)?.slice(1),
			[`client_max_body_size ${body}m;`, `client_max_body_size ${rows}m;`],
			name,
		);
		for (const [place, limit] of [
			['/admin/accounts/import', body],
			['= /admin/exports', rows],
		]) {
			const block = new RegExp(`location ${place} \\{([^}]*)\\}`).exec(text)?.[1] ?? '';
			assert.match(block, new RegExp(`client_max_body_size ${limit}m;`), `${name}: ${place}`);
		}
	}
	// In the template the location is `location /` of the API with the limit added: the same tries, limits and target.
	const lines = (name) =>
		(
			new RegExp(`\\tlocation ${name} \\{\\n([\\s\\S]*?)\\n\\t\\}`).exec(
				TEMPLATE.slice(TEMPLATE.indexOf('location /auth/')),
			)?.[1] ?? ''
		)
			.split('\n')
			.map((line) => line.trim())
			.filter((line) => !line.startsWith('client_max_body_size'));
	assert.ok(lines('/').length >= 5);
	assert.deepEqual(lines('/admin/accounts/import'), lines('/'));
	assert.deepEqual(lines('= /admin/exports'), lines('/'));
});

/** The edge's list of what under /ops it lets in ($ops_closed), as the template states it: [pattern, closed] in order. */
function opsClosedLines() {
	const block = /\nmap \$uri \$ops_closed \{\n([^}]*)\}/.exec(TEMPLATE)?.[1] ?? '';
	return block
		.split('\n')
		.map((line) => /^\t"(~\*?)(.+)" ([01]);$/.exec(line))
		.filter(Boolean)
		.map(([, kind, pattern, value]) => [new RegExp(pattern, kind === '~*' ? 'i' : ''), value === '1']);
}
/** Whether the edge answers 404 for this address under its list: Nginx takes the first pattern that matches. */
function opsClosedAtEdge(path) {
	return opsClosedLines().find(([pattern]) => pattern.test(path))?.[1] ?? false;
}

/**
 * The API's routes under /ops, read from its controllers: the method, the address with a sample value in each
 * parameter, and who calls it (`@OpsCaller` on the route, else on its controller, else the servers).
 */
function opsRoutes() {
	const folder = join(ROOT, 'apps/api/src/ops');
	const sample = { ':job': 'shop-payment-round', ':name': 'environment', ':watcher': 'web-1', ':server': 'web-1' };
	const routes = [];
	for (const file of readdirSync(folder).filter((name) => name.endsWith('.controller.ts'))) {
		const text = readFileSync(join(folder, file), 'utf8');
		const [head, body] = text.split(/^export class /m);
		const base = /@Controller\('(ops[^']*)'\)/.exec(head)?.[1];
		if (!base) continue;
		const ofClass = /@OpsCaller\('(console|servers)'\)/.exec(head)?.[1];
		// The class's members are set apart by an empty line; each route's decorators sit in its own member.
		const members = body.split('\n\n').filter((member) => /@(Get|Put|Post|Delete|Patch)\(/.test(member));
		assert.equal(members.length, body.match(/@(Get|Put|Post|Delete|Patch)\(/g).length, file);
		for (const member of members) {
			const [, method, sub] = /@(Get|Put|Post|Delete|Patch)\((?:'([^']*)')?\)/.exec(member);
			const address = `/${[base, sub].filter(Boolean).join('/')}`.replace(/:[a-z]+/g, (name) => {
				assert.ok(sample[name], `${file}: a sample value for ${name}`);
				return sample[name];
			});
			const caller = /@OpsCaller\('(console|servers)'\)/.exec(member)?.[1] ?? ofClass ?? 'servers';
			routes.push({ method: method.toUpperCase(), address, caller, file });
		}
	}
	return routes;
}

test('the operations address: only the Release Console’s routes come in through the edge; the servers’ own answer 404', () => {
	// The list, word for word: what the console asks for, then everything else under /ops.
	assert.equal(
		/\nmap \$uri \$ops_closed \{\n([^}]*)\}/.exec(TEMPLATE)?.[1],
		'\tdefault 0;\n\t"~^/ops/(jobs|messages|switches|jobs-paused|timed-jobs(/[a-z0-9-]+)?)$" 0;\n\t"~*^/ops(/|$)" 1;\n',
	);
	// Refused in the API's server block, before any location is chosen, and nowhere else.
	const apiServer = TEMPLATE.slice(TEMPLATE.indexOf('server_name ${API_HOST};'));
	assert.match(
		apiServer,
		/^server_name \$\{API_HOST\};\n\tinclude [^\n]+\n\tif \(\$origin_refused\) \{ return 403; \}\n(?:\t#[^\n]*\n)*\tif \(\$ops_closed\) \{ return 404; \}\n/,
	);
	assert.equal(TEMPLATE.match(/if \(\$ops_closed\)/g)?.length, 1);
	// The servers' routes, and every other spelling of an address under /ops, are closed.
	for (const path of [
		'/ops',
		'/ops/',
		'/ops/locks/environment/take',
		'/ops/locks/backup/renew',
		'/ops/locks/environment/release',
		'/ops/watch',
		'/ops/watch/web-1',
		'/ops/watch/web-1/claim',
		'/ops/watch/web-1/rotated',
		'/ops/certificates/public',
		'/ops/sale-events',
		'/ops/anything-added-later',
		'/ops/jobs/',
		'/ops/jobs/x',
		'/ops/jobs-paused/x',
		'/ops/timed-jobs/a/b',
		'/ops/timed-jobs/A',
		'/OPS/locks/environment/take',
		'/Ops/watch',
	])
		assert.equal(opsClosedAtEdge(path), true, path);
	for (const path of [
		'/ops/jobs',
		'/ops/messages',
		'/ops/switches',
		'/ops/jobs-paused',
		'/ops/timed-jobs',
		'/ops/timed-jobs/shop-payment-round',
		// Not under /ops at all.
		'/',
		'/opsx',
		'/admin/ops/locks',
		'/catalog/products',
	])
		assert.equal(opsClosedAtEdge(path), false, path);
	// In step with the API: a route is let in here exactly when the API marks it as the console's, so the console's
	// key and the edge open the same routes, and a route nobody marked is the servers' own in both places.
	const routes = opsRoutes();
	assert.ok(routes.length >= 17, `read ${routes.length} routes from the API's controllers`);
	assert.ok(routes.some((route) => route.caller === 'console') && routes.some((route) => route.caller === 'servers'));
	for (const route of routes)
		assert.equal(
			opsClosedAtEdge(route.address),
			route.caller === 'servers',
			`${route.method} ${route.address} (${route.file}) is the ${route.caller}' route`,
		);
	assert.deepEqual(
		routes
			.filter((route) => route.caller === 'console')
			.map((route) => `${route.method} ${route.address}`)
			.sort(),
		[
			'DELETE /ops/jobs-paused',
			'GET /ops/jobs',
			'GET /ops/jobs-paused',
			'GET /ops/messages',
			'GET /ops/switches',
			'GET /ops/timed-jobs',
			'GET /ops/timed-jobs/shop-payment-round',
			'PUT /ops/jobs-paused',
		],
	);
	// The servers' callers never go through the edge: the scripts' tools container and the scaler ask the API by its
	// name on the private network.
	assert.match(
		readFileSync(join(ROOT, 'docker/production/bin/env-lock.sh'), 'utf8'),
		/--request "\$method" "http:\/\/api:4000\$path"/,
	);
	assert.match(
		readFileSync(join(ROOT, 'apps/server-scaler/src/settings.ts'), 'utf8'),
		/OPS_URL: z\.url\(\)\.default\('http:\/\/api:4000'\)/,
	);
});

test('the micro-cache: anonymous shop pages for a minute, keyed by address, colour mode and currency', () => {
	const shop = /location \/ \{\n([\s\S]*?proxy_cache pages;[\s\S]*?)\n\t\}\n/.exec(TEMPLATE)?.[1] ?? '';
	assert.match(shop, /proxy_cache_key "\$host\$request_uri\|\$page_theme\|\$cookie_selectedCurrency";/);
	assert.match(shop, /proxy_cache_valid 200 301 302 60s;/);
	assert.match(shop, /proxy_cache_bypass \$page_cache_skip;/);
	assert.match(shop, /proxy_no_cache \$page_cache_skip;/);
	assert.match(shop, /proxy_cache_lock on;/);
	// An old page only while one request draws it again, never while no copy can answer (owner, 2026-12-19): nothing
	// stale on an error, and no background update, which would hand out the old page whatever the copies do.
	assert.match(shop, /proxy_cache_use_stale updating;/);
	assert.doesNotMatch(TEMPLATE, /proxy_cache_use_stale [^;]*(?:error|timeout|http_)/);
	assert.doesNotMatch(TEMPLATE, /proxy_cache_background_update/);
	// Nginx's own rules stay on: what the app marks private, no-store or answers with a cookie is never kept.
	assert.doesNotMatch(TEMPLATE, /proxy_ignore_headers/);
	assert.match(TEMPLATE, /map "\$cookie_st_access\$cookie_st_refresh\$cookie_st_preview" \$page_signed_in/);
	assert.match(TEMPLATE, /add_header X-Edge-Cache \$upstream_cache_status always;/);
	// Only the shop's pages are cached.
	assert.equal(TEMPLATE.match(/proxy_cache pages;/g)?.length, 1);
	// A page read moves on from a full page queue (503); anything else goes to one copy for an answer.
	assert.match(shop, /proxy_next_upstream error timeout http_503;/);
	assert.match(TEMPLATE, /if \(\$request_method !~ \^\(GET\|HEAD\)\$\) \{ return 418; \}/);
	assert.doesNotMatch(
		/location @storefront_send_once \{([^}]*)\}/.exec(TEMPLATE)?.[1] ?? 'missing',
		/http_503|missing/,
	);
});

test('the lists of copies, as bin/lib.sh writes them', () => {
	const folder = edgeFolder([
		'write_upstream api saha-textile-api-3 saha-textile-api-1:down',
		'write_upstream ops x',
	]);
	const list = (name) => readFileSync(join(folder.snippets, 'upstreams', name), 'utf8');
	assert.equal(
		list('storefront.conf'),
		"# The edge's copies of storefront, written by bin/lib.sh; a deploy writes it again.\nserver storefront:4200 resolve max_fails=3 fail_timeout=10s;\n",
	);
	assert.match(list('admin.conf'), /^server admin:8080 resolve max_fails=3 fail_timeout=10s;$/m);
	assert.equal(
		list('api.conf').split('\n').slice(1).join('\n'),
		'server saha-textile-api-3:4000 resolve max_fails=3 fail_timeout=10s;\nserver saha-textile-api-1:4000 resolve down;\n',
	);
	assert.equal(list('api-backup.conf'), '');
	// A later step's backup copies are its own: writing the list again keeps them.
	writeFileSync(join(folder.snippets, 'upstreams', 'api-backup.conf'), 'server api.other:4000 resolve backup;\n');
	run('bash', ['-c', 'source "$LIB"; write_upstream api'], {
		env: { ...process.env, LIB, SAHA_TEXTILE_ROOT: folder.root },
	});
	assert.equal(list('api-backup.conf'), 'server api.other:4000 resolve backup;\n');
	// A service the edge does not front gets no list.
	assert.throws(() => list('ops.conf'));
});

/** The private health listener as lib.sh's sync_edge writes it on a server of several. */
const PRIVATE_HEALTH = `${
	/cat >"\$edge\/snippets\/private-health\.conf" <<'NGINX'\n([\s\S]*?)\nNGINX\n/.exec(
		readFileSync(join(ROOT, 'docker/production/bin/lib.sh'), 'utf8'),
	)?.[1]
}\n`;

test('the private health listener: each part’s readiness through its own upstream, 404 for anything else', () => {
	assert.match(PRIVATE_HEALTH, /^server \{\n\tlisten 8091;\n/);
	for (const [path, target] of [
		['/ready/shop', 'http://storefront/health/ready'],
		['/ready/api', 'http://api/health/ready'],
		['/ready/admin', 'http://admin/'],
	]) {
		assert.match(PRIVATE_HEALTH, new RegExp(`location = ${path} \\{\\n\\t\\tproxy_pass ${target};`), path);
	}
	assert.match(PRIVATE_HEALTH, /location \/ \{\n\t\treturn 404;/);
	assert.match(
		readFileSync(join(ROOT, 'docker/production/nginx/edge.conf.template'), 'utf8'),
		/\ninclude \/etc\/nginx\/snippets\/private-health\.conf;\n/,
	);
});

test(
	'Nginx in the stack’s image takes the edge file, in both TLS modes and both forms of the lists',
	{ skip: !docker && 'Docker is not installed' },
	() => {
		assert.ok(IMAGE, 'parts/edge.yaml names the edge image');
		const folder = edgeFolder(['write_upstream api saha-textile-api-3 saha-textile-api-1:down']);
		writeFileSync(
			join(folder.snippets, 'upstreams', 'storefront-backup.conf'),
			'server storefront.db-1.test:4200 resolve backup;\n',
		);
		for (const tls of ['cloudflare', 'public']) {
			// With a scaler in the public run: the line to its address, as sync_edge writes it.
			writeFileSync(
				join(folder.snippets, 'scaler-log.conf'),
				tls === 'public'
					? 'access_log syslog:server=172.30.0.254:5514,tag=edge_upstream,nohostname edge_upstream if=$upstream_used;\n'
					: '',
			);
			// And, in the public run, the private health listener of a server of several (sync_edge's own text).
			writeFileSync(join(folder.snippets, 'private-health.conf'), tls === 'public' ? PRIVATE_HEALTH : '');
			const checked = run('docker', [
				'run',
				'--rm',
				...edgeArgs(folder, { tls }),
				IMAGE,
				'sh',
				'-c',
				'/docker-entrypoint.d/20-envsubst-on-templates.sh >/dev/null && nginx -t',
			]);
			assert.equal(checked.status, 0, `${tls}: ${checked.stderr}`);
			assert.match(checked.stderr, /test is successful/);
		}
	},
);

test(
	'the edge in front of stand-in copies: least busy, retries only before an answer, the cache, the log',
	{ skip: !docker && 'Docker is not installed', timeout: 180_000 },
	() => {
		assert.ok(IMAGE && NODE_IMAGE);
		const tag = `saha-textile-edge-test-${process.pid}`;
		const folder = edgeFolder();
		const stub = join(folder.dir, 'stub.js');
		writeFileSync(stub, STUB);
		const client = join(folder.dir, 'client.js');
		writeFileSync(client, CLIENT);
		const names = [];
		try {
			assert.equal(run('docker', ['network', 'create', tag]).status, 0);
			const subnet = JSON.parse(run('docker', ['network', 'inspect', tag]).stdout)[0].IPAM.Config[0];
			for (const [service, port] of [
				['storefront', 4200],
				['api', 4000],
				['admin', 8080],
			]) {
				for (const copy of [1, 2]) {
					const name = `${tag}-${service}-${copy}`;
					names.push(name);
					const started = run('docker', [
						'run',
						'-d',
						'--name',
						name,
						'--network',
						tag,
						'--network-alias',
						service,
						'-e',
						`PORT=${port}`,
						'-e',
						`BUSY=${service === 'storefront' && copy === 1 ? '1' : ''}`,
						'-v',
						`${stub}:/stub.js:ro`,
						NODE_IMAGE,
						'node',
						'/stub.js',
					]);
					assert.equal(started.status, 0, started.stderr);
				}
			}
			// A stand-in scaler: a UDP syslog listener on the private network that writes what it hears.
			const listener = join(folder.dir, 'listener.js');
			writeFileSync(
				listener,
				"require('dgram').createSocket('udp4').on('message', (m) => console.log(m.toString())).bind(5514);\n",
			);
			names.push(`${tag}-scaler`);
			assert.equal(
				run('docker', [
					'run',
					'-d',
					'--name',
					`${tag}-scaler`,
					'--network',
					tag,
					'-v',
					`${listener}:/listener.js:ro`,
					NODE_IMAGE,
					'node',
					'/listener.js',
				]).status,
				0,
			);
			const scalerIp = run('docker', [
				'inspect',
				'--format',
				'{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}',
				`${tag}-scaler`,
			]).stdout.trim();
			writeFileSync(
				join(folder.snippets, 'scaler-log.conf'),
				`access_log syslog:server=${scalerIp}:5514,tag=edge_upstream,nohostname edge_upstream if=$upstream_used;\n`,
			);
			names.push(`${tag}-edge`);
			const edge = run('docker', [
				'run',
				'-d',
				'--name',
				`${tag}-edge`,
				'--network',
				tag,
				'--network-alias',
				'edge',
				...edgeArgs(folder, { tls: 'public', subnet: subnet.Subnet, gateway: subnet.Gateway }),
				IMAGE,
			]);
			assert.equal(edge.status, 0, edge.stderr);
			const ask = (steps) => {
				for (let i = 0; i < 20; i += 1) {
					const asked = run('docker', [
						'run',
						'--rm',
						'--network',
						tag,
						'-v',
						`${client}:/client.js:ro`,
						NODE_IMAGE,
						'node',
						'/client.js',
						JSON.stringify(steps),
					]);
					const answers = JSON.parse(asked.stdout || '[]');
					if (answers.length && !answers.some((answer) => answer.error)) return answers;
					run('sleep', ['0.5']);
				}
				assert.fail('The edge did not answer.');
			};
			const shop = ask([
				['shop.test', 'GET', '/en/p/1'],
				['shop.test', 'GET', '/en/p/1'],
				['shop.test', 'GET', '/en/p/1', 'st_theme=dark'],
				['shop.test', 'GET', '/en/p/1', 'st_refresh=x'],
				['shop.test', 'GET', '/en/__preview/p/1'],
				['shop.test', 'POST', '/en/p/1'],
				['shop.test', 'GET', '/bn/p/1'],
			]);
			assert.deepEqual(
				shop.map((answer) => answer.cache),
				['MISS', 'HIT', 'MISS', 'BYPASS', 'BYPASS', '', 'MISS'],
			);
			// A full page queue on one copy: a page read goes on to the other; anything else is never asked twice.
			const busy = ask([
				['shop.test', 'GET', '/busy/1', 'st_refresh=x'],
				['shop.test', 'POST', '/busy/2'],
				['shop.test', 'POST', '/busy/3'],
			]);
			assert.equal(busy[0].status, 200);
			assert.deepEqual(
				busy
					.slice(1)
					.map((answer) => answer.status)
					.sort(),
				[200, 503],
			);
			// The apps' own routes between their servers never come in through the edge.
			for (const answer of ask([
				['api.test', 'GET', '/internal/critical-css'],
				['shop.test', 'POST', '/internal/x'],
				['admin.test', 'GET', '/internal/'],
			]))
				assert.equal(answer.status, 404);
			// Nor do the servers' own routes of the operations address, however the address is spelt.
			const closedOps = [
				['api.test', 'POST', '/ops/locks/environment/take'],
				['api.test', 'POST', '/ops/locks/backup/renew'],
				['api.test', 'GET', '/ops/watch'],
				['api.test', 'PUT', '/ops/watch/web-1'],
				['api.test', 'POST', '/ops/watch/web-1/claim'],
				['api.test', 'GET', '/ops/certificates/public'],
				['api.test', 'PUT', '/ops/certificates/public'],
				['api.test', 'GET', '/ops/sale-events'],
				['api.test', 'GET', '/ops/'],
				['api.test', 'GET', '/OPS/locks/environment/take'],
				['api.test', 'POST', '//ops//locks/environment/take'],
				['api.test', 'GET', '/ops/jobs/../certificates/public'],
				['api.test', 'GET', '/ops%2Fcertificates%2Fpublic'],
				['api.test', 'GET', '/ops/timed-jobs/..%2Fcertificates/public'],
				['api.test', 'GET', '/x/../ops/watch'],
			];
			for (const [index, answer] of ask(closedOps).entries())
				assert.equal(answer.status, 404, closedOps[index].join(' '));
			// The read that crashes its copy is the API's first request here, so each try opens a connection of its own.
			// A try on a connection the edge had kept is one Nginx does not count: the same read could then reach a copy
			// a second time, and how often that happens follows the number of worker processes (one per CPU).
			const api = ask([
				['api.test', 'GET', '/crash'],
				['api.test', 'GET', '/a'],
				['api.test', 'GET', '/b'],
				['api.test', 'PUT', '/crash'],
				['api.test', 'DELETE', '/crash'],
				['api.test', 'POST', '/crash'],
				['admin.test', 'GET', '/'],
			]);
			// Two copies take turns when neither is busy.
			assert.notEqual(JSON.parse(api[1].body).host, JSON.parse(api[2].body).host);
			for (const answer of [api[0], ...api.slice(3, 6)]) {
				assert.equal(answer.status, 503);
				assert.equal(answer.body, '{"error":"temporarily_unavailable"}');
			}
			assert.equal(api[6].status, 200);
			const lines = run('docker', ['logs', `${tag}-edge`])
				.stdout.split('\n')
				.filter((line) => line.includes('"kind":"edge"'))
				.map((line) => JSON.parse(line));
			const crash = (method) => lines.find((line) => line.method === method && line.uri === '/crash');
			const copyLogs = [1, 2].map((copy) => run('docker', ['logs', `${tag}-api-${copy}`]).stdout);
			const reached = (method) =>
				copyLogs.map((log) => log.split(`{"method":"${method}","url":"/crash"`).length - 1);
			// A read that failed before its answer went to the other copy: each copy once, by the edge's line and by
			// the copies' own.
			const tries = crash('GET').upstream.split(', ');
			assert.equal(tries.length, 2);
			assert.notEqual(tries[0], tries[1]);
			for (const one of tries) assert.match(one, /^\d+\.\d+\.\d+\.\d+:4000$/);
			assert.deepEqual(reached('GET'), [1, 1]);
			// A save that reached a copy never went again: one copy, once.
			for (const method of ['PUT', 'DELETE', 'POST']) {
				assert.match(crash(method).upstream, /^\d+\.\d+\.\d+\.\d+:4000$/, method);
				assert.deepEqual(reached(method).sort(), [0, 1], method);
			}
			assert.match(lines.find((line) => line.uri === '/a').upstream, /^\d+\.\d+\.\d+\.\d+:4000$/);
			assert.equal(lines.filter((line) => line.edge_cache === 'HIT').length, 1);
			assert.ok(lines.filter((line) => line.uri.startsWith('/internal/')).every((line) => line.upstream === ''));
			// None of the refused operations requests reached a copy: by the edge's lines and by the copies' own.
			const refusedOps = lines.filter((line) => line.host === 'api.test' && /ops/i.test(line.uri));
			assert.equal(refusedOps.length, 15);
			assert.ok(refusedOps.every((line) => line.status === 404 && line.upstream === ''));
			assert.ok(copyLogs.every((log) => !/ops/i.test(log)));
			// The copies were reached on kept connections: no request asked for the connection to close.
			const copyLog = copyLogs.join('');
			assert.ok(copyLog.includes('"connection":""'));
			assert.ok(!copyLog.includes('"connection":"close"'));
			// One copy taken out of traffic gets nothing new once the edge reloads.
			const out = run('bash', ['-c', `source "$LIB"; write_upstream api ${tag}-api-2 ${tag}-api-1:down`], {
				env: { ...process.env, LIB, SAHA_TEXTILE_ROOT: folder.root },
			});
			assert.equal(out.status, 0, out.stderr);
			assert.equal(
				run('docker', ['exec', `${tag}-edge`, 'sh', '-c', 'nginx -t -q && nginx -s reload']).status,
				0,
			);
			run('sleep', ['1']);
			const kept = run('docker', ['inspect', '--format', '{{.Config.Hostname}}', `${tag}-api-2`]).stdout.trim();
			for (const answer of ask([
				['api.test', 'GET', '/c'],
				['api.test', 'GET', '/d'],
				['api.test', 'GET', '/e'],
			]))
				assert.equal(JSON.parse(answer.body).host, kept);
			// The scaler heard one short line per request that reached a copy, named by the upstream, and none for a hit.
			const heard = run('docker', ['logs', `${tag}-scaler`])
				.stdout.split('\n')
				.filter((line) => line.includes('edge_upstream'))
				.map((line) => JSON.parse(line.slice(line.indexOf('{'))));
			assert.ok(heard.some((line) => line.part === 'api' && /:4000$/.test(line.copy) && line.status === 200));
			assert.ok(heard.some((line) => line.part === 'storefront'));
			assert.ok(heard.some((line) => line.part === 'admin'));
			assert.equal(
				heard.filter((line) => line.part === 'storefront').length,
				lines.filter((line) => line.host === 'shop.test' && line.upstream !== '').length,
			);
			// The status page answers on the private network.
			const status = run('docker', ['exec', `${tag}-edge`, 'wget', '-qO-', 'http://127.0.0.1:8090/edge-status']);
			assert.match(status.stdout, /Active connections: \d+/);
			// What the Release Console asks for still comes in through the edge and reaches a copy, a save once.
			const consoleOps = [
				['api.test', 'GET', '/ops/jobs'],
				['api.test', 'GET', '/ops/messages?hours=24'],
				['api.test', 'GET', '/ops/switches'],
				['api.test', 'GET', '/ops/timed-jobs'],
				['api.test', 'GET', '/ops/timed-jobs/shop-payment-round'],
				['api.test', 'GET', '/ops/jobs-paused'],
				['api.test', 'PUT', '/ops/jobs-paused'],
				['api.test', 'DELETE', '/ops/jobs-paused'],
			];
			for (const [index, answer] of ask(consoleOps).entries()) {
				assert.equal(answer.status, 200, consoleOps[index].join(' '));
				assert.equal(JSON.parse(answer.body).host, kept, consoleOps[index].join(' '));
			}
			const afterConsole = run('docker', ['logs', `${tag}-api-2`]).stdout;
			for (const [, method, path] of consoleOps)
				assert.equal(
					afterConsole.split(`{"method":"${method}","url":"${path}"`).length - 1,
					1,
					`${method} ${path}`,
				);
			// The servers' own callers do not go through the edge at all: on the private network the API answers
			// them by its name, as the scripts' tools container and the scaler ask it (http://api:4000).
			const inside = run('docker', [
				'run',
				'--rm',
				'--network',
				tag,
				NODE_IMAGE,
				'node',
				'-e',
				`Promise.all([['POST', '/ops/locks/environment/take'], ['PUT', '/ops/watch/web-1'], ['GET', '/ops/certificates/public']]
					.map(([method, path]) => fetch('http://api:4000' + path, { method }).then((res) => res.status)))
					.then((all) => console.log(JSON.stringify(all)))`,
			]);
			assert.equal(inside.stdout.trim(), '[200,200,200]', inside.stderr);
		} catch (error) {
			console.error(edgeEvidence(`${tag}-edge`));
			throw error;
		} finally {
			if (names.length) run('docker', ['rm', '-f', ...names]);
			run('docker', ['network', 'rm', tag]);
		}
	},
);

// While no container answers to a part's name, Docker's DNS passes the edge's question on to the server's own resolver,
// and what that says differs from one machine to the next. "No such name" empties the part's list. Anything else (a
// failure here) leaves the edge the list it had, and it asks again a second later (resolver_timeout): with Nginx's own
// 30 seconds the edge saw no copy come or go for that long, and the read below got the back-soon page. So the edge of
// this case has a resolver of its own, once with each answer.
for (const [said, code, heard] of [
	['no such name', 3, 'storefront could not be resolved (3: Host not found)'],
	['a failure', 2, 'storefront could not be resolved (2: Server failure)'],
])
	test(
		`when copies fail, and the server’s resolver says ${said} of a part with no copy: with none left the back-soon page, never an old page; a read whose try met a list that changed is asked again, a save never`,
		{ skip: !docker && 'Docker is not installed', timeout: 240_000 },
		() => {
			assert.ok(IMAGE && NODE_IMAGE);
			const tag = `saha-textile-edge-fail-${code}-${process.pid}`;
			const folder = edgeFolder();
			// Timing only, so each step lands inside its window on every run: a page runs out of the micro-cache after 2 s
			// instead of a minute, and a try to a copy that does not answer waits 5 s instead of 2.
			const template = join(folder.dir, 'templates', 'default.conf.template');
			writeFileSync(
				template,
				readFileSync(template, 'utf8').replace(
					'proxy_cache_valid 200 301 302 60s;',
					'proxy_cache_valid 200 301 302 2s;',
				),
			);
			writeFileSync(
				join(folder.snippets, 'proxy.conf'),
				PROXY.replace(/proxy_connect_timeout\s+2s;/, 'proxy_connect_timeout 5s;'),
			);
			const fallback = join(folder.dir, 'fallback');
			mkdirSync(join(fallback, 'storefront'), { recursive: true });
			mkdirSync(join(fallback, 'admin'));
			for (const name of ['en', 'bn', 'payment-en', 'payment-bn'])
				writeFileSync(join(fallback, 'storefront', `${name}.html`), `<p>Back soon (${name})</p>\n`);
			writeFileSync(join(fallback, 'admin', 'en.html'), '<p>Admin is restarting</p>\n');
			writeFileSync(join(folder.dir, 'stub.js'), STUB);
			writeFileSync(join(folder.dir, 'client.js'), CLIENT);
			writeFileSync(join(folder.dir, 'resolver.js'), RESOLVER);
			const names = [];
			const copy = (service, number, port, { alias = true, routes = false } = {}) => {
				const name = `${tag}-${service}-${number}`;
				names.push(name);
				const started = run('docker', [
					'run',
					'-d',
					'--name',
					name,
					// A copy still to come waits on Docker's default network, out of the edge's sight.
					...(alias ? ['--network', tag, '--network-alias', service] : []),
					// So the test can change its routes: the copy stops answering, and its address stays in the list.
					...(routes ? ['--cap-add', 'NET_ADMIN'] : []),
					'-e',
					`PORT=${port}`,
					// No connection to these copies is kept, so each try below opens its own and waits to connect. A read
					// sent on a kept connection to a copy that then stops answering has reached a copy as far as the edge
					// can tell: it waits for its answer and is not asked again, which is not what this test is about. Whether
					// a request meets a kept connection follows the number of worker processes (one per CPU).
					'-e',
					'ONE_ANSWER_A_CONNECTION=1',
					'-v',
					`${join(folder.dir, 'stub.js')}:/stub.js:ro`,
					NODE_IMAGE,
					'node',
					'/stub.js',
				]);
				assert.equal(started.status, 0, started.stderr);
				return name;
			};
			const clientArgs = (steps, mode = '') => [
				'--network',
				tag,
				'-v',
				`${join(folder.dir, 'client.js')}:/client.js:ro`,
				NODE_IMAGE,
				'node',
				'/client.js',
				JSON.stringify(steps),
				...(mode ? [mode] : []),
			];
			const ask = (steps) => {
				for (let i = 0; i < 20; i += 1) {
					const answers = JSON.parse(run('docker', ['run', '--rm', ...clientArgs(steps)]).stdout || '[]');
					if (answers.length && !answers.some((answer) => answer.error)) return answers;
					run('sleep', ['0.5']);
				}
				assert.fail('The edge did not answer.');
			};
			const hostOf = (name) => run('docker', ['inspect', '--format', '{{.Config.Hostname}}', name]).stdout.trim();
			const edgeLines = () =>
				run('docker', ['logs', `${tag}-edge`])
					.stdout.split('\n')
					.filter((line) => line.includes('"kind":"edge"'))
					.map((line) => JSON.parse(line));
			try {
				assert.equal(run('docker', ['network', 'create', tag]).status, 0);
				const subnet = JSON.parse(run('docker', ['network', 'inspect', tag]).stdout)[0].IPAM.Config[0];
				const shop1 = copy('storefront', 1, 4200, { routes: true });
				const shop2 = copy('storefront', 2, 4200, { alias: false });
				const api1 = copy('api', 1, 4000, { routes: true });
				const api2 = copy('api', 2, 4000, { alias: false });
				copy('admin', 1, 8080);
				names.push(`${tag}-resolver`);
				const resolver = run('docker', [
					'run',
					'-d',
					'--name',
					`${tag}-resolver`,
					'--network',
					tag,
					'-e',
					`ANSWER=${code}`,
					'-v',
					`${join(folder.dir, 'resolver.js')}:/resolver.js:ro`,
					NODE_IMAGE,
					'node',
					'/resolver.js',
				]);
				assert.equal(resolver.status, 0, resolver.stderr);
				const resolverAddress = run('docker', [
					'inspect',
					'--format',
					'{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}',
					`${tag}-resolver`,
				]).stdout.trim();
				names.push(`${tag}-edge`);
				const edge = run('docker', [
					'run',
					'-d',
					'--name',
					`${tag}-edge`,
					'--network',
					tag,
					'--network-alias',
					'edge',
					// The resolver Docker's DNS asks, for this container, about a name it does not know itself.
					'--dns',
					resolverAddress,
					...edgeArgs(folder, { tls: 'public', subnet: subnet.Subnet, gateway: subnet.Gateway, fallback }),
					IMAGE,
				]);
				assert.equal(edge.status, 0, edge.stderr);

				// No copy left to draw a page: the back-soon page (503), never the page the micro-cache held once it ran out.
				assert.deepEqual(
					ask([
						['shop.test', 'GET', '/en/p/1'],
						['shop.test', 'GET', '/en/p/1'],
					]).map((answer) => answer.cache),
					['MISS', 'HIT'],
				);
				run('sleep', ['2.5']);
				assert.equal(run('docker', ['stop', '--time', '1', shop1]).status, 0);
				// The edge asks for the shop's copies again within two seconds: wait until it has heard the resolver's answer,
				// so every run goes on from there and none from a list not yet asked for.
				const heardIt = () => run('docker', ['logs', `${tag}-edge`]).stderr.includes(heard);
				for (let i = 0; i < 100 && !heardIt(); i += 1) run('sleep', ['0.1']);
				assert.ok(heardIt(), `the edge wrote "${heard}"`);
				const [outage] = ask([['shop.test', 'GET', '/en/p/1']]);
				assert.equal(outage.status, 503);
				assert.equal(outage.body, '<p>Back soon (en)</p>\n');
				assert.notEqual(outage.cache, 'STALE');
				// "No such name" left the list empty, so there was no copy to try; a failure left the copy's address in it,
				// which was tried. Either way the read was asked once more and found the same.
				const tried = edgeLines().findLast((one) => one.uri === '/en/p/1').upstream;
				if (code === 3) assert.equal(tried, 'storefront : storefront');
				else assert.match(tried, /^(\d+\.\d+\.\d+\.\d+:4200) : \1$/);
				assert.equal(run('docker', ['start', shop1]).status, 0);
				for (let i = 0; i < 20 && ask([['shop.test', 'GET', '/en/p/2']])[0].status !== 200; i += 1)
					run('sleep', ['0.5']);

				// The only copy of the shop and of the API stops answering while a page read, an API read and an API save wait
				// on it; meanwhile its address leaves the list and another copy's joins (a copy that died, and one that came).
				// Nginx gives up a request's other tries when its list changes under it: each read is asked once more, from
				// the list as it is now; the save never.
				assert.equal(ask([['api.test', 'GET', '/a']])[0].status, 200);
				// Stops answering: whatever the copy sends to the edge is thrown away, so a try waits to connect for the
				// whole connect limit. Its link stays up and its network card still answers for its address. With the link
				// down, the edge loses the card's address within seconds and from then on gives a try up as unreachable
				// after 3 s, which on a slow machine was before the list had changed.
				const edgeAddress = run('docker', [
					'inspect',
					'--format',
					'{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}',
					`${tag}-edge`,
				]).stdout.trim();
				for (const name of [shop1, api1]) {
					const silent = run('docker', [
						'exec',
						name,
						'ip',
						'route',
						'add',
						'blackhole',
						`${edgeAddress}/32`,
					]);
					assert.equal(silent.status, 0, silent.stderr);
				}
				names.push(`${tag}-client`);
				const waiting = run('docker', [
					'run',
					'-d',
					'--name',
					`${tag}-client`,
					...clientArgs(
						[
							['shop.test', 'GET', '/en/q/1'],
							['api.test', 'GET', '/after'],
							['api.test', 'POST', '/after'],
						],
						'together',
					),
				]);
				assert.equal(waiting.status, 0, waiting.stderr);
				// The three tries are waiting once the edge holds their connections (and the status page's own).
				const waitingNow = () =>
					Number(
						/Active connections: (\d+)/.exec(
							run('docker', ['exec', `${tag}-edge`, 'wget', '-qO-', 'http://127.0.0.1:8090/edge-status'])
								.stdout,
						)?.[1] ?? 0,
					);
				for (let i = 0; i < 50 && waitingNow() < 4; i += 1) run('sleep', ['0.1']);
				assert.ok(waitingNow() >= 4, 'the three requests reached the edge');
				// The new copies first, so neither takes an address a waiting try is knocking on; then the old ones leave.
				for (const [come, service] of [
					[shop2, 'storefront'],
					[api2, 'api'],
				]) {
					const joined = run('docker', ['network', 'connect', '--alias', service, tag, come]);
					assert.equal(joined.status, 0, joined.stderr);
				}
				for (const gone of [shop1, api1]) {
					const left = run('docker', ['network', 'disconnect', '--force', tag, gone]);
					assert.equal(left.status, 0, left.stderr);
				}
				assert.equal(run('docker', ['wait', `${tag}-client`]).stdout.trim(), '0');
				const [page, read, save] = JSON.parse(run('docker', ['logs', `${tag}-client`]).stdout);
				assert.equal(page.status, 200);
				assert.equal(JSON.parse(page.body).host, hostOf(shop2));
				assert.equal(read.status, 200);
				assert.equal(JSON.parse(read.body).host, hostOf(api2));
				assert.equal(save.status, 503);
				assert.equal(save.body, '{"error":"temporarily_unavailable"}');
				const lines = edgeLines();
				const line = (method, uri) => lines.find((one) => one.method === method && one.uri === uri);
				// Asked again in a second group (`:` in the list of copies); the save reached no other copy.
				assert.equal(line('GET', '/en/q/1').upstream.split(' : ').length, 2);
				assert.equal(line('GET', '/after').upstream.split(' : ').length, 2);
				assert.match(line('POST', '/after').upstream, /^\d+\.\d+\.\d+\.\d+:4000$/);
				const later = run('docker', ['logs', api2]).stdout;
				assert.match(later, /"method":"GET","url":"\/after"/);
				assert.doesNotMatch(later, /"method":"POST"/);
			} catch (error) {
				console.error(edgeEvidence(`${tag}-edge`));
				throw error;
			} finally {
				if (names.length) run('docker', ['rm', '-f', ...names]);
				run('docker', ['network', 'rm', tag]);
			}
		},
	);
