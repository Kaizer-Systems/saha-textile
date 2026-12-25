import { spawn } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { watch } from 'node:fs';

import { buildPortalSite } from './portal/build-site.mjs';
import {
	PROGRAM,
	askDoor,
	assertLoopbackHost,
	formatPortalOrigin,
	isPage,
	passOn,
	programKeeper,
} from './portal/mac-door.mjs';
import { signInFiles } from './portal/sign-in-files.mjs';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const defaultPort = 3457;
const host = readArgument('--host') ?? '127.0.0.1';
const port = parsePort(readArgument('--port') ?? process.env.PORTAL_PORT ?? String(defaultPort));
const debounceMilliseconds = 450;
// The portal's own program (apps/portal-answers): its sign-in, asked about every request here as the tools server's
// Nginx asks it, and the live CA questionnaire under /live/. Only a loopback address is taken: this server never
// forwards anywhere else. It is started here unless PORTAL_ANSWERS_URL names one that runs elsewhere on this Mac.
const program = new URL(process.env.PORTAL_ANSWERS_URL ?? 'http://127.0.0.1:8090');
assertLoopbackHost(program.hostname);
const questionsPage = '/engineering-live-context/questions-for-our-ca';

assertLoopbackHost(host);
const portalOrigin = formatPortalOrigin(host, port);

const temporaryBuildRoot = join(tmpdir(), 'saha-textile-developer-portal-');
const mountedChildRoots = new Set(['storybook', 'typedoc', 'api/reference', 'database/catalogue']);
const signIn = signInFiles(repositoryRoot);
const keeper = process.env.PORTAL_ANSWERS_URL
	? { ensure: async () => {}, stop: () => {} }
	: programKeeper({ root: repositoryRoot, program, log });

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
			env: { ...process.env, ...options.env },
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

/** The sign-in's page and files answer without a session, and load nothing but each other. */
async function serveSignIn(request, response, filePath, statusCode = 200) {
	response.setHeader(
		'Content-Security-Policy',
		"default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'self'",
	);
	response.setHeader('Cache-Control', 'no-store');
	response.setHeader('Content-Type', mimeTypes.get(extname(filePath).toLowerCase()) ?? 'application/octet-stream');
	response.writeHead(statusCode);
	response.end(request.method === 'HEAD' ? undefined : await readFile(filePath));
}

function sendText(response, statusCode, text, headers = {}) {
	response.writeHead(statusCode, {
		'Cache-Control': 'no-store',
		'Content-Type': 'text/plain; charset=utf-8',
		...headers,
	});
	response.end(`${text}\n`);
}

/** Whether the program lets this request through; when it does not, the answer is sent here. */
async function mayPass(request, response) {
	const verdict = await askDoor(program, request);
	if (verdict === 204) return true;
	const page = isPage(request.headers);
	if (verdict === 401) {
		// Exactly the address asked for, after `next=`: the sign-in page takes all of it.
		if (page) sendText(response, 303, 'Sign in first.', { Location: `/__portal/login?next=${request.url}` });
		else sendText(response, 401, 'Sign in to the portal first.');
	} else if (verdict === 403) {
		if (page) sendText(response, 303, 'The questions page.', { Location: questionsPage });
		else sendText(response, 403, 'Your login opens the questions page only.');
	} else {
		void keeper.ensure();
		response.setHeader('Retry-After', '5');
		await serveSignIn(request, response, signIn.get('/__portal/login/closed.html'), 503);
	}
	return false;
}

async function handleRequest(request, response) {
	sendSecurityHeaders(response);
	const { pathname } = new URL(request.url ?? '/', portalOrigin);
	if (PROGRAM.test(pathname)) {
		passOn(program, request, response);
		return;
	}
	const live = pathname.startsWith('/live/');
	if (!live && request.method !== 'GET' && request.method !== 'HEAD') {
		sendText(response, 405, 'Method not allowed.', { Allow: 'GET, HEAD' });
		return;
	}
	const signInFile = signIn.get(pathname === '/__portal/login' ? '/__portal/login/index.html' : pathname);
	if (signInFile) {
		await serveSignIn(request, response, signInFile);
		return;
	}
	if (!(await mayPass(request, response))) return;

	if (live) {
		passOn(program, request, response);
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
		response.end(request.method === 'HEAD' ? undefined : injectReloadClient(html));
		return;
	}

	response.writeHead(200);
	if (request.method === 'HEAD') response.end();
	else createReadStream(filePath).pipe(response);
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
	keeper.stop();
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
	log(`server listening at ${portalOrigin}; sign in with a login of pnpm portal:logins`);
	void keeper.ensure();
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
