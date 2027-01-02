import 'reflect-metadata';

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';

import compress from '@fastify/compress';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { NestFactory } from '@nestjs/core';
import { SwaggerModule } from '@nestjs/swagger';
import { CASH_SHEET_REASON_HEADER, ONCE_KEY_HEADER, REQUEST_LIMIT_HEADERS } from '@saha-textile/contracts';

import { AppModule, type AppModuleOptions } from './app.module';
import { SessionService } from './auth/session.service';
import type { RequestWithCookieAudience } from './common/cookies';
import { HttpExceptionFilter } from './common/http-exception.filter';
import { LargeRequests } from './common/large-requests';
import { REQUEST_ID_HEADER, attachRequestContext, resolveRequestId } from './common/request-context';
import { attachRequestLimitStore, requestLimitOptions, requestLimitStore } from './common/request-limit';
import { bodyLimitFromRouteConfig } from './common/route-body-limit';
import type { AppConfig } from './config/app-config';
import { Draining, attachReadinessDrain } from './infra/cluster/draining';
import { maskAddress } from './infra/log-masking';
import { createAppLogger } from './infra/structured-logger';
import { createOpenApiDocument } from './openapi';

/**
 * Application composition, separated from process startup.
 *
 * `main.ts` used to hold both, which meant the only way to exercise the real request
 * pipeline was to run the real server — so no test ever did, and the guards, the cookie
 * plugin, the correlation-id hook and the global error filter were only ever verified
 * through unit tests that mocked them away. A test that re-created this wiring itself would
 * be worse than none: it would prove an application that production does not run.
 *
 * Everything here is composition. The only thing `main.ts` adds is `listen()`.
 */

/**
 * Fields scrubbed from every log line.
 *
 * Secrets must never reach logs (AGENTS §5/§6), and logs are the easiest place to leak
 * them by accident: `authorization` and `cookie` carry live sessions, `set-cookie` echoes
 * freshly issued ones, and the body fields cover passwords, PINs, OTP codes, and CSRF
 * tokens. Redaction happens at the logger so no individual call site can forget.
 */
const REDACTED_LOG_PATHS = [
	'req.headers.authorization',
	'req.headers.cookie',
	'req.headers["x-csrf-token"]',
	'res.headers["set-cookie"]',
	'req.body.password',
	'req.body.newPassword',
	'req.body.currentPassword',
	'req.body.pin',
	'req.body.code',
	'req.body.token',
	'req.body.csrfToken',
];

/**
 * TLS material for the local development listener, or `null`.
 *
 * Local HTTPS exists to delete a branch rather than to add one: cookie attributes are the
 * same here as in production, so `Secure` and the `__Host-` prefix are exercised by every
 * developer instead of appearing for the first time on deploy. In production TLS terminates
 * at Nginx/Cloudflare and the API speaks plain HTTP on the internal network — so this is
 * read only when `TLS_CERT_FILE`/`TLS_KEY_FILE` are set, and its absence is not an error.
 *
 * Never falls back to a generated or bundled certificate: a server that silently serves TLS
 * nobody verified is worse than one that serves none. One half of the pair without the other never
 * reaches here: the configuration refuses it, naming the missing half (`app-config.ts`, `tls`).
 */
function readTlsMaterial(config: AppConfig): { key: Buffer; cert: Buffer } | null {
	if (!config.tls.certFile || !config.tls.keyFile) return null;
	return {
		key: readFileSync(config.tls.keyFile),
		cert: readFileSync(config.tls.certFile),
	};
}

/** The shop's or admin's build stamp; the edge logs it as client_build (Release Console screen 4). */
export const CLIENT_BUILD_HEADER = 'x-client-build';

/**
 * The request log (Fastify's pino): secrets redacted, the address masked, and the same line
 * shape as the application logger (ISO time, a level name, kind "request").
 */
export function requestLogOptions(config: Pick<AppConfig, 'nodeEnv' | 'logLevel'>) {
	return {
		level: config.nodeEnv === 'test' ? 'silent' : config.logLevel,
		redact: { paths: REDACTED_LOG_PATHS, censor: '[redacted]' },
		timestamp: () => `,"time":"${new Date().toISOString()}"`,
		formatters: { level: (label: string) => ({ level: label }) },
		mixin: () => ({ kind: 'request' }),
		// The address can carry an email, or a token in its query or path: secrets become placeholders.
		serializers: {
			req: (request: { method?: string; url?: string; hostname?: string; ip?: string }) => ({
				method: request.method,
				url: maskAddress(request.url ?? ''),
				hostname: request.hostname,
				remoteAddress: request.ip,
			}),
		},
	};
}

export function buildAdapter(config: AppConfig): FastifyAdapter {
	const tls = readTlsMaterial(config);
	return new FastifyAdapter({
		...(tls ? { https: tls } : {}),
		// Required behind Cloudflare → Nginx so `request.ip` and the protocol are the
		// client's, not the proxy's. Off by default: trusting proxy headers on a
		// directly-exposed origin lets any caller forge their address.
		trustProxy: config.trustProxy,
		// Correlation id for every request. An inbound id is only honoured from a trusted
		// proxy; otherwise a fresh UUID is generated. `genReqId` runs before Fastify wraps
		// the request, so this receives the raw Node `IncomingMessage`.
		genReqId: (request: IncomingMessage) =>
			resolveRequestId(request.headers[REQUEST_ID_HEADER], config.trustProxy, randomUUID()),
		logger: requestLogOptions(config),
	});
}

/**
 * Builds the fully-composed application without starting a listener.
 *
 * The returned app is NOT initialised: callers decide between `listen()` (production) and
 * `init()` plus Fastify's `inject()` (tests), and initialising here would take that choice
 * away.
 *
 * `config` configures the whole application: the HTTP adapter AND, through
 * `AppModule.forRoot`, every service that injects `APP_CONFIG`. It did not always — the
 * config module used to call `loadConfig()` itself, so the argument shaped the adapter while
 * the services read `process.env` behind it, and a harness that passed a one-second
 * `JWT_ACCESS_TTL` watched the access cookie refuse to expire.
 *
 * One exception remains, and it is not ours to fix here: the Mongo adapter reads its own
 * connection settings from `process.env` at connect time, so a caller redirecting the
 * database must still set `MONGODB_DB_NAME` in the environment.
 */
export async function createApp(config: AppConfig, options: AppModuleOptions = {}): Promise<NestFastifyApplication> {
	const app = await NestFactory.create<NestFastifyApplication>(
		AppModule.forRoot(config, options),
		buildAdapter(config),
		{
			bufferLogs: true,
			// Keeps each body's bytes beside the parsed one (`request.rawBody`): PayPal checks its webhook
			// signature over the exact bytes it sent, so the webhook route forwards those, not a re-encoding.
			rawBody: true,
		},
	);
	app.useLogger(createAppLogger(config));
	const instance = app.getHttpAdapter().getInstance();

	// A route that reads a whole file names its own request limit (books import); the rest keep the ordinary one.
	instance.addHook('onRoute', bodyLimitFromRouteConfig);
	// On those routes one large request at a time is read and worked on; the others wait before they are read.
	new LargeRequests(async (request) => {
		// All of them are the staff's; the guard that says so comes after the body.
		(request as RequestWithCookieAudience).cookieAudience = 'admin';
		return (await app.get(SessionService).resolveLiveSessionFromRequest(request)) !== null;
	}).attach(instance);
	// Echo the correlation id on every response, including successful ones, so a client
	// or a support ticket can always name the exact request. No API answer belongs in a search
	// engine, in any environment (owner, 2026-11-24).
	instance.addHook('onSend', (request, reply, payload, done) => {
		void reply.header(REQUEST_ID_HEADER, request.id);
		void reply.header('X-Robots-Tag', 'noindex, nofollow');
		done();
	});
	// Every log line written while a request is handled names that request.
	attachRequestContext(instance);
	// Ready, then drain (droplet brief round 3): once a stop begins, readiness answers 503 while open requests finish.
	attachReadinessDrain(instance, app.get(Draining));

	// Parses cookies for the CSRF guard and the session cookies. No secret is configured:
	// these cookies are not signed — session integrity comes from the opaque token's own
	// entropy and its server-side hash, not from a cookie signature.
	await app.register(cookie);
	// A mail app's one-click Unsubscribe posts a form body (consent brief, RFC 8058): Nest's Fastify adapter already
	// registers a reader for form-encoded bodies, so a second one here would stop the app at start-up.
	// Adds Accept-Encoding to Vary without losing Origin, so a shared cache keeps CORS right.
	await app.register(compress, { threshold: 1024, encodings: ['br', 'gzip'] });
	await app.register(helmet);
	// One count in Redis for every API copy (N-06); a Redis outage lets requests through uncounted.
	const limitStore = requestLimitStore(config);
	attachRequestLimitStore(instance, limitStore);
	await app.register(rateLimit, { ...requestLimitOptions(config), redis: limitStore });

	// Strict allowlist. `credentials: true` requires exact origins — never a wildcard —
	// because the browser refuses to send cookies to a wildcard origin anyway.
	app.enableCors({
		origin: config.corsAllowedOrigins,
		credentials: true,
		methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
		// x-client-build (the Release Console's Client versions screen) is allowed, but a GET that
		// carries it is no longer a simple request: the browser would send a preflight before each
		// new address, and a read the CDN serves would cost a trip to this server. Send it only on
		// requests that are preflighted anyway (writes), or on same-origin requests.
		allowedHeaders: [
			'content-type',
			'accept',
			config.cookies.csrfHeader,
			REQUEST_ID_HEADER,
			CLIENT_BUILD_HEADER,
			CASH_SHEET_REASON_HEADER,
			ONCE_KEY_HEADER,
		],
		// A browser reads only these of another origin's answer. By the limit's own a long export keeps out of the way.
		exposedHeaders: [REQUEST_ID_HEADER, ...Object.values(REQUEST_LIMIT_HEADERS)],
		maxAge: 600,
	});

	app.useGlobalFilters(new HttpExceptionFilter());
	app.enableShutdownHooks();

	const document = createOpenApiDocument(app, `http://127.0.0.1:${config.port}`);
	SwaggerModule.setup('docs', app, document, {
		jsonDocumentUrl: 'openapi.json',
		raw: ['json'],
		ui: false,
	});

	return app;
}
