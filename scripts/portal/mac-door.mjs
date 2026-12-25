/**
 * The portal's own sign-in on the Mac: the same program that guards the server's portal (apps/portal-service), asked
 * by `pnpm portal:persistent` as Nginx asks it there (docker/developer-portal/nginx/portal.conf). Loopback only.
 */
import { spawn } from 'node:child_process';
import { request as httpRequest } from 'node:http';
import { join } from 'node:path';
import { pipeline } from 'node:stream';

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

/** The addresses the program answers itself: the sign-in page and every open page ask them. */
export const PROGRAM = /^\/__portal\/(?:who|find|enter|alive|lock|machine)$/;

export function assertLoopbackHost(host) {
	if (!LOOPBACK.has(host))
		throw new Error(
			`The developer portal is local-only. Refusing non-loopback host "${host}"; use 127.0.0.1, localhost, or ::1.`,
		);
}

export function formatPortalOrigin(host, port) {
	assertLoopbackHost(host);
	return `http://${host === '::1' ? '[::1]' : host}:${port}`;
}

/** A page the browser shows, or a file a page asks for: a page is sent to the sign-in, a file is refused. */
export function isPage(headers) {
	const kind = headers['sec-fetch-dest'];
	if (kind) return ['document', 'iframe', 'frame'].includes(kind);
	return `${headers.accept}`.includes('text/html');
}

/** What the browser sent, without anything only Cloudflare may say. */
function passable(headers) {
	return Object.fromEntries(Object.entries(headers).filter(([name]) => !name.startsWith('cf-')));
}

/** Asks the program about one request: 204 yes, 401 sign in, 403 not theirs, anything else (0: no answer) closed. */
export function askDoor(program, request) {
	return new Promise((done) => {
		const { cookie, host = program.host } = request.headers;
		const asked = httpRequest(
			{
				hostname: program.hostname,
				port: program.port,
				path: '/__portal/check',
				headers: { host, 'x-portal-uri': request.url, ...(cookie ? { cookie } : {}) },
			},
			(reply) => {
				reply.resume();
				reply.on('end', () => done(reply.statusCode));
			},
		);
		asked.on('error', () => done(0));
		asked.end();
	});
}

/**
 * Passes a request to the program and streams its reply back (server-sent events included). The browser's own Host is
 * kept, so it matches the page's Origin, and its session cookie, which names the person.
 */
export function passOn(program, request, response) {
	const upstream = httpRequest(
		{
			hostname: program.hostname,
			port: program.port,
			method: request.method,
			path: request.url,
			headers: passable(request.headers),
		},
		(reply) => {
			response.writeHead(reply.statusCode, reply.headers);
			// A reply cut off half-way ends the browser's answer too, never leaves it waiting.
			pipeline(reply, response, () => {});
		},
	);
	upstream.on('error', () => {
		if (response.headersSent) return;
		response.writeHead(502, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
		response.end('{"error":"answers_unreachable","message":"The portal\'s own program is not answering."}\n');
	});
	response.on('close', () => upstream.destroy());
	request.pipe(upstream);
}

/**
 * Keeps the program running beside the Mac's portal: starts it when nothing answers on its address (`pnpm
 * portal:answers` may already run it), and again when it ended, at most once every ten seconds.
 */
export function programKeeper({ root, program, log, start = spawn, now = Date.now }) {
	let child = null;
	let triedAt = -Infinity;
	return {
		async ensure() {
			if (child !== null || now() - triedAt < 10_000) return;
			triedAt = now();
			if ((await askDoor(program, { headers: {}, url: '/' })) !== 0) return;
			log("starting the portal's own program (apps/portal-service)");
			const started = start(process.execPath, [join(root, 'apps/portal-service/mac.mjs')], {
				cwd: root,
				env: { ...process.env, PORTAL_ANSWERS_PORT: program.port },
				stdio: 'inherit',
			});
			child = started;
			started.once('error', (error) => log(`the portal's own program did not start: ${error.message}`));
			started.once('exit', () => {
				child = null;
				log("the portal's own program ended; the portal is closed until it runs again");
			});
		},
		stop() {
			child?.kill('SIGTERM');
		},
	};
}
