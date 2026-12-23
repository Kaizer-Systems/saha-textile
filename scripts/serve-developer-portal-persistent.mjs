import { spawn } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { createServer, request as httpRequest } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { watch } from 'node:fs';

import {
	assertLoopbackHost,
	clearSessionCookie,
	createDeveloperPortalLocalAuth,
	createSessionCookie,
	developerPortalLoginAssets,
	environmentWithoutDeveloperPortalCredentials,
	formatPortalOrigin,
	hasExpectedPortalOrigin,
	readDeveloperPortalCredentials,
	readUrlEncodedBody,
	sanitizePortalReturnPath,
} from './developer-portal-local-auth.mjs';
import { buildPortalSite } from './portal/build-site.mjs';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const defaultPort = 3457;
const host = readArgument('--host') ?? '127.0.0.1';
const port = parsePort(readArgument('--port') ?? process.env.PORTAL_PORT ?? String(defaultPort));
const debounceMilliseconds = 450;
// The live CA questionnaire's answers program (apps/portal-answers, `pnpm portal:answers`), reached under /live/ as the
// tools server's Nginx reaches it. Only a loopback address is taken: this server never forwards anywhere else.
const answersOrigin = new URL(process.env.PORTAL_ANSWERS_URL ?? 'http://127.0.0.1:8090');
assertLoopbackHost(answersOrigin.hostname);

assertLoopbackHost(host);
const portalOrigin = formatPortalOrigin(host, port);

const temporaryBuildRoot = join(tmpdir(), 'saha-textile-developer-portal-');
const mountedChildRoots = new Set(['storybook', 'typedoc', 'api/reference', 'database/catalogue']);
const localAuthDirectory = join(repositoryRoot, 'apps', 'developer-portal', 'local-auth');
const localAuthEnvironmentPath = join(repositoryRoot, 'apps', 'developer-portal', '.env.local');
const portalRequire = createRequire(join(repositoryRoot, 'apps', 'developer-portal', 'package.json'));
const localCredentials = await readDeveloperPortalCredentials({
	environment: process.env,
	filePath: localAuthEnvironmentPath,
});
const localAuth = createDeveloperPortalLocalAuth(localCredentials);
const localAuthAssets = developerPortalLoginAssets({ repositoryRoot, resolveModule: portalRequire.resolve });

const watchTargets = [
	'apps/developer-portal',
	'apps/developer-portal-storybook',
	'apps/developer-portal-typedoc',
	'apps/developer-portal-scalar',
	'apps/storefront/src/app',
	'apps/storefront/src/scss',
	'apps/admin/src/app',
	'apps/admin/public/assets/scss',
	'apps/api/src',
	'packages/contracts/src',
	'packages/core-domain/src',
	'packages/adapters-db-mongo/src',
	'packages/adapters-db-mongo/catalogue',
	'packages/adapters-db-mongo/scripts',
	'docs',
];

const ignoredPathSegments = new Set([
	'.angular',
	'.docusaurus',
	'.generated',
	'.git',
	'.turbo',
	'build',
	'coverage',
	'dist',
	'node_modules',
	'storybook-static',
]);

const mimeTypes = new Map([
	['.css', 'text/css; charset=utf-8'],
	['.gif', 'image/gif'],
	['.html', 'text/html; charset=utf-8'],
	['.ico', 'image/x-icon'],
	['.jpeg', 'image/jpeg'],
	['.jpg', 'image/jpeg'],
	['.js', 'text/javascript; charset=utf-8'],
	['.json', 'application/json; charset=utf-8'],
	['.map', 'application/json; charset=utf-8'],
	['.mjs', 'text/javascript; charset=utf-8'],
	['.png', 'image/png'],
	['.svg', 'image/svg+xml'],
	['.txt', 'text/plain; charset=utf-8'],
	['.webmanifest', 'application/manifest+json; charset=utf-8'],
	['.woff', 'font/woff'],
	['.woff2', 'font/woff2'],
]);

let activeSiteDirectory;
let lastBuildFailed = false;
let activeBuildDirectory;
let buildInProgress = false;
let rebuildRequested = false;
let debounceTimer;
let shuttingDown = false;
let activeChild;
let buildSequence = 0;
const eventClients = new Set();
const watchers = [];

function readArgument(name) {
	const index = process.argv.indexOf(name);
	return index >= 0 ? process.argv[index + 1] : undefined;
}

function parsePort(value) {
	const parsed = Number.parseInt(value, 10);
	if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65_535) {
		throw new Error(`Invalid portal port: ${value}`);
	}
	return parsed;
}

function log(message) {
	const timestamp = new Date().toISOString();
	process.stdout.write(`[portal:persistent ${timestamp}] ${message}\n`);
}

function isIgnoredPath(filename) {
	if (!filename) {
		return false;
	}
	if (filename.endsWith('.gen.css')) {
		return true;
	}
	return filename
		.split(/[\\/]/u)
		.filter(Boolean)
		.some((segment) => ignoredPathSegments.has(segment));
}

function run(command, arguments_, options = {}) {
	return new Promise((resolvePromise, rejectPromise) => {
		log(`run: ${command} ${arguments_.join(' ')}`);
		const child = spawn(command, arguments_, {
			cwd: options.cwd ?? repositoryRoot,
			env: environmentWithoutDeveloperPortalCredentials({ ...process.env, ...options.env }),
			stdio: 'inherit',
		});
		activeChild = child;
		child.once('error', rejectPromise);
		child.once('exit', (code, signal) => {
			if (activeChild === child) {
				activeChild = undefined;
			}
			if (code === 0) {
				resolvePromise();
				return;
			}
			rejectPromise(
				new Error(
					`${command} ${arguments_.join(' ')} failed with ${signal ? `signal ${signal}` : `exit ${code}`}`,
				),
			);
		});
	});
}

async function buildCandidate() {
	const sequence = ++buildSequence;
	const candidateRoot = await mkdtemp(temporaryBuildRoot);
	try {
		// The same composite build the portal image runs (scripts/portal/build-site.mjs), here with this server's
		// own runner, so a shutdown can stop the step in progress.
		const siteDirectory = await buildPortalSite({
			work: candidateRoot,
			root: repositoryRoot,
			run,
			log: (message) => log(`build ${sequence}: ${message}`),
			buildSequence: sequence,
		});
		return { candidateRoot, sequence, siteDirectory };
	} catch (error) {
		await rm(candidateRoot, { force: true, recursive: true });
		throw error;
	}
}

function broadcastReload(sequence) {
	for (const response of eventClients) {
		response.write(`event: reload\ndata: ${JSON.stringify({ sequence })}\n\n`);
	}
}

async function promoteBuild(candidate) {
	const previousBuildDirectory = activeBuildDirectory;
	activeBuildDirectory = candidate.candidateRoot;
	activeSiteDirectory = candidate.siteDirectory;
	lastBuildFailed = false;
	log(`build ${candidate.sequence}: promoted; refreshing connected portal tabs`);
	broadcastReload(candidate.sequence);

	if (previousBuildDirectory && previousBuildDirectory !== activeBuildDirectory) {
		await rm(previousBuildDirectory, { force: true, recursive: true });
	}
}

async function rebuild(reason) {
	if (buildInProgress) {
		rebuildRequested = true;
		log(`change queued while a build is active: ${reason}`);
		return;
	}

	buildInProgress = true;
	log(`rebuild requested: ${reason}`);
	let candidate;
	try {
		candidate = await buildCandidate();
		await promoteBuild(candidate);
	} catch (error) {
		if (candidate?.candidateRoot) {
			await rm(candidate.candidateRoot, { force: true, recursive: true });
		}
		const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
		lastBuildFailed = true;
		if (activeSiteDirectory) {
			log(`build failed; keeping the last known good portal\n${message}`);
		} else {
			log(`build failed; no composite has been promoted yet\n${message}`);
		}
	} finally {
		buildInProgress = false;
		if (rebuildRequested && !shuttingDown) {
			rebuildRequested = false;
			void rebuild('queued changes');
		}
	}
}

function scheduleRebuild(reason) {
	clearTimeout(debounceTimer);
	debounceTimer = setTimeout(() => {
		void rebuild(reason);
	}, debounceMilliseconds);
}

async function startWatchers() {
	for (const target of watchTargets) {
		const absoluteTarget = resolve(repositoryRoot, target);
		const targetDetails = await stat(absoluteTarget);
		const watcher = watch(absoluteTarget, { recursive: targetDetails.isDirectory() }, (eventType, filename) => {
			const normalizedFilename = filename?.toString() ?? target;
			if (isIgnoredPath(normalizedFilename)) {
				return;
			}
			scheduleRebuild(`${eventType}: ${join(target, normalizedFilename)}`);
		});
		watcher.on('error', (error) => {
			log(`watch error for ${target}: ${error.message}`);
		});
		watchers.push(watcher);
	}
	log(`watching ${watchTargets.length} declared portal input scopes`);
}

function safeRequestPath(requestUrl) {
	const url = new URL(requestUrl ?? '/', portalOrigin);
	let decodedPath;
	try {
		decodedPath = decodeURIComponent(url.pathname);
	} catch {
		return undefined;
	}
	const relativePath = decodedPath.replace(/^\/+/u, '');
	if (relativePath.split('/').includes('..')) {
		return undefined;
	}
	return relativePath;
}

async function resolveStaticFile(siteDirectory, requestPath) {
	const candidates =
		requestPath === ''
			? [join(siteDirectory, 'index.html')]
			: [
					join(siteDirectory, requestPath),
					join(siteDirectory, requestPath, 'index.html'),
					join(siteDirectory, `${requestPath}.html`),
				];

	for (const candidate of candidates) {
		const relativeCandidate = relative(siteDirectory, candidate);
		if (relativeCandidate === '..' || relativeCandidate.startsWith(`..${sep}`) || isAbsolute(relativeCandidate)) {
			continue;
		}
		try {
			const details = await stat(candidate);
			if (details.isFile()) {
				return candidate;
			}
		} catch {
			// Try the next canonical static-file shape.
		}
	}
	return undefined;
}

function injectReloadClient(html) {
	const client = `<script data-portal-persistent-reload>
(() => {
	const events = new EventSource('/__portal/events');
	events.addEventListener('reload', () => window.location.reload());
})();
</script>`;
	return html.includes('</body>') ? html.replace('</body>', `${client}</body>`) : `${html}${client}`;
}

function sendSecurityHeaders(response) {
	response.setHeader('X-Content-Type-Options', 'nosniff');
	response.setHeader('Referrer-Policy', 'no-referrer');
	response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
}

function sendLocalAuthSecurityHeaders(response) {
	sendSecurityHeaders(response);
	response.setHeader(
		'Content-Security-Policy',
		"default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
	);
	response.setHeader('Cache-Control', 'no-store');
	response.setHeader('X-Frame-Options', 'DENY');
}

function escapeHtmlAttribute(value) {
	return value
		.replaceAll('&', '&amp;')
		.replaceAll('"', '&quot;')
		.replaceAll("'", '&#39;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;');
}

function requestAcceptsHtml(request) {
	return request.headers['x-portal-request'] !== 'identity-loom';
}

function sendJson(response, statusCode, payload, headers = {}) {
	response.writeHead(statusCode, {
		'Cache-Control': 'no-store',
		'Content-Type': 'application/json; charset=utf-8',
		...headers,
	});
	response.end(`${JSON.stringify(payload)}\n`);
}

async function serveLocalAuthAsset(request, response, filePath) {
	if (request.method !== 'GET' && request.method !== 'HEAD') {
		response.writeHead(405, { Allow: 'GET, HEAD' });
		response.end();
		return;
	}

	sendLocalAuthSecurityHeaders(response);
	response.setHeader('Content-Type', mimeTypes.get(extname(filePath).toLowerCase()) ?? 'application/octet-stream');
	response.writeHead(200);
	if (request.method === 'HEAD') {
		response.end();
		return;
	}
	createReadStream(filePath).pipe(response);
}

async function serveLocalAuthPage(request, response, requestUrl) {
	if (request.method !== 'GET' && request.method !== 'HEAD') {
		response.writeHead(405, { Allow: 'GET, HEAD' });
		response.end();
		return;
	}

	const returnPath = sanitizePortalReturnPath(requestUrl.searchParams.get('next'));
	if (localAuth.hasSession(request.headers.cookie)) {
		response.writeHead(303, { 'Cache-Control': 'no-store', Location: returnPath });
		response.end();
		return;
	}

	const html = (await readFile(join(localAuthDirectory, 'index.html'), 'utf8')).replace(
		'__PORTAL_RETURN_PATH__',
		escapeHtmlAttribute(returnPath),
	);
	sendLocalAuthSecurityHeaders(response);
	response.setHeader('Content-Type', 'text/html; charset=utf-8');
	response.writeHead(200);
	response.end(request.method === 'HEAD' ? undefined : html);
}

async function handleLocalAuthLogin(request, response) {
	if (request.method !== 'POST') {
		response.writeHead(405, { Allow: 'POST' });
		response.end();
		return;
	}

	sendLocalAuthSecurityHeaders(response);
	if (!hasExpectedPortalOrigin(request, portalOrigin)) {
		sendJson(response, 403, { ok: false });
		return;
	}
	if (!request.headers['content-type']?.startsWith('application/x-www-form-urlencoded')) {
		sendJson(response, 415, { ok: false });
		return;
	}

	let body;
	try {
		body = await readUrlEncodedBody(request);
	} catch (error) {
		sendJson(response, error?.statusCode === 413 ? 413 : 400, { ok: false });
		return;
	}

	const returnPath = sanitizePortalReturnPath(body.get('next'));
	const authenticated = localAuth.authenticate(body.get('username'), body.get('password'));
	if (!authenticated) {
		if (requestAcceptsHtml(request)) {
			response.writeHead(303, {
				'Cache-Control': 'no-store',
				Location: `/__portal/login?error=1&next=${encodeURIComponent(returnPath)}`,
			});
			response.end();
			return;
		}
		sendJson(response, 401, { ok: false });
		return;
	}

	const session = localAuth.createSession();
	const sessionHeader = { 'Set-Cookie': createSessionCookie(session) };
	if (requestAcceptsHtml(request)) {
		response.writeHead(303, {
			'Cache-Control': 'no-store',
			Location: returnPath,
			...sessionHeader,
		});
		response.end();
		return;
	}
	sendJson(response, 200, { ok: true, next: returnPath }, sessionHeader);
}

async function handleLocalAuthLogout(request, response) {
	if (request.method !== 'POST') {
		response.writeHead(405, { Allow: 'POST' });
		response.end();
		return;
	}

	sendLocalAuthSecurityHeaders(response);
	if (!hasExpectedPortalOrigin(request, portalOrigin)) {
		sendJson(response, 403, { ok: false });
		return;
	}
	localAuth.destroySession(request.headers.cookie);
	const clearedSessionHeader = { 'Set-Cookie': clearSessionCookie() };
	if (requestAcceptsHtml(request)) {
		response.writeHead(303, {
			'Cache-Control': 'no-store',
			Location: '/__portal/login',
			...clearedSessionHeader,
		});
		response.end();
		return;
	}
	sendJson(response, 200, { ok: true }, clearedSessionHeader);
}

async function handleRequest(request, response) {
	sendSecurityHeaders(response);
	const requestUrl = new URL(request.url ?? '/', portalOrigin);
	const localAuthAsset = localAuthAssets.get(requestUrl.pathname);
	if (localAuthAsset) {
		await serveLocalAuthAsset(request, response, localAuthAsset);
		return;
	}
	if (requestUrl.pathname === '/__portal/login') {
		await serveLocalAuthPage(request, response, requestUrl);
		return;
	}
	if (requestUrl.pathname === '/__portal/auth/login') {
		await handleLocalAuthLogin(request, response);
		return;
	}
	if (requestUrl.pathname === '/__portal/auth/logout') {
		await handleLocalAuthLogout(request, response);
		return;
	}

	if (!localAuth.hasSession(request.headers.cookie)) {
		const returnPath = sanitizePortalReturnPath(`${requestUrl.pathname}${requestUrl.search}`);
		if (request.method === 'GET' || request.method === 'HEAD') {
			response.writeHead(303, {
				'Cache-Control': 'no-store',
				Location: `/__portal/login?next=${encodeURIComponent(returnPath)}`,
			});
			response.end();
			return;
		}
		sendJson(response, 401, { ok: false });
		return;
	}

	if (requestUrl.pathname.startsWith('/live/')) {
		proxyAnswers(request, response);
		return;
	}

	if (request.url?.startsWith('/__portal/events')) {
		response.writeHead(200, {
			'Cache-Control': 'no-cache, no-transform',
			Connection: 'keep-alive',
			'Content-Type': 'text/event-stream',
		});
		response.write('event: ready\ndata: {}\n\n');
		eventClients.add(response);
		request.on('close', () => eventClients.delete(response));
		return;
	}

	if (!activeSiteDirectory) {
		response.writeHead(503, {
			'Cache-Control': 'no-store',
			'Content-Type': 'text/html; charset=utf-8',
			'Retry-After': '2',
		});
		response.end(
			injectReloadClient(
				lastBuildFailed
					? '<!doctype html><title>Developer portal build failed</title><body><h1>Developer portal last build failed</h1><p>No composite has been promoted. See the terminal for the compile error, then retry.</p></body>'
					: '<!doctype html><title>Developer portal building</title><body><h1>Developer portal build in progress</h1><p>This page will refresh after the first verified build completes.</p></body>',
			),
		);
		return;
	}

	const requestPath = safeRequestPath(request.url);
	if (requestPath === undefined) {
		response.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
		response.end('Bad request');
		return;
	}

	if (mountedChildRoots.has(requestPath)) {
		const requestUrl = new URL(request.url ?? '/', portalOrigin);
		response.writeHead(308, {
			'Cache-Control': 'no-store',
			Location: `/${requestPath}/${requestUrl.search}`,
		});
		response.end();
		return;
	}

	const filePath = await resolveStaticFile(activeSiteDirectory, requestPath);
	if (!filePath) {
		response.writeHead(404, {
			'Cache-Control': 'no-store',
			'Content-Type': 'text/plain; charset=utf-8',
		});
		response.end('Not found');
		return;
	}

	const extension = extname(filePath).toLowerCase();
	const contentType = mimeTypes.get(extension) ?? 'application/octet-stream';
	response.setHeader('Content-Type', contentType);
	response.setHeader('Cache-Control', extension === '.html' ? 'no-cache' : 'public, max-age=0, must-revalidate');

	if (extension === '.html') {
		const html = await readFile(filePath, 'utf8');
		response.writeHead(200);
		response.end(injectReloadClient(html));
		return;
	}

	response.writeHead(200);
	createReadStream(filePath).pipe(response);
}

/**
 * Passes a /live/ request to the answers program and streams its reply back (server-sent events included). The
 * program sees a request from this computer, with no Cloudflare header and the browser's own loopback Host (kept, so
 * it matches the page's Origin), so it answers as the developer, who signed in here. The local session cookie stays
 * here.
 */
function proxyAnswers(request, response) {
	const headers = Object.fromEntries(
		Object.entries(request.headers).filter(([name]) => name !== 'cookie' && !name.startsWith('cf-')),
	);
	const upstream = httpRequest(
		{
			hostname: answersOrigin.hostname,
			port: answersOrigin.port,
			method: request.method,
			path: request.url,
			headers,
		},
		(reply) => {
			response.writeHead(reply.statusCode ?? 502, reply.headers);
			reply.pipe(response);
		},
	);
	upstream.on('error', () => {
		if (response.headersSent) {
			response.end();
			return;
		}
		sendJson(response, 502, { error: 'answers_unreachable', message: 'The answers program is not running.' });
	});
	response.on('close', () => upstream.destroy());
	request.pipe(upstream);
}

async function shutdown(signal) {
	if (shuttingDown) {
		return;
	}
	shuttingDown = true;
	log(`received ${signal}; shutting down`);
	clearTimeout(debounceTimer);
	for (const watcher of watchers) {
		watcher.close();
	}
	for (const response of eventClients) {
		response.end();
	}
	activeChild?.kill('SIGTERM');
	await new Promise((resolvePromise) => server.close(resolvePromise));
	if (activeBuildDirectory) {
		await rm(activeBuildDirectory, { force: true, recursive: true });
	}
}

const server = createServer((request, response) => {
	void handleRequest(request, response).catch((error) => {
		log(`request failed: ${error instanceof Error ? error.message : String(error)}`);
		if (!response.headersSent) {
			response.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
		}
		response.end('Internal server error');
	});
});

server.on('error', (error) => {
	log(`server failed: ${error.message}`);
	process.exitCode = 1;
});

server.listen(port, host, () => {
	log(`server listening at ${portalOrigin}; local Identity Loom gate active`);
	void startWatchers()
		.then(() => rebuild('initial composite build'))
		.catch((error) => {
			log(`watch setup failed: ${error instanceof Error ? error.message : String(error)}`);
			process.exitCode = 1;
			server.close();
		});
});

process.once('SIGINT', () => void shutdown('SIGINT'));
process.once('SIGTERM', () => void shutdown('SIGTERM'));
