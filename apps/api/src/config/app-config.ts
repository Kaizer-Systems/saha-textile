import { redisSentinelListSchema } from '@saha-textile/adapters-queue-bullmq';
import { onDomain } from '@saha-textile/core-domain';
import { z } from 'zod';

import { DEPLOY_ENVS, DeploymentConfigError, deploymentHardeningProblems } from './deployment-hardening';
import { SandboxConfigError, sandboxModeProblems } from './sandbox-mode';
import { serviceAccountKey } from './service-account-key';

/**
 * Parses 'true'/'false' env strings into a real boolean.
 *
 * `z.coerce.boolean()` cannot be used: it applies JavaScript truthiness, under which the
 * string `'false'` is `true` — so an operator disabling a flag would silently enable it.
 *
 * Unset (and blank, which `withoutBlankSettings` makes unset) is the fallback. `true`, `1`, `false` and `0` are
 * read in any letter case. Anything else refuses to start: a flag written `yes` or `on` is never quietly taken
 * as off, which for an opt-out flag such as COOKIE_SECURE would be the unsafe value.
 */
const boolStringWithDefault = (name: string, fallback: 'true' | 'false') =>
	z
		.string()
		.optional()
		.transform((given, ctx) => {
			const value = (given ?? fallback).trim().toLowerCase();
			if (value === 'true' || value === '1') return true;
			if (value === 'false' || value === '0') return false;
			ctx.addIssue({ code: 'custom', message: `${name} must be true or false` });
			return z.NEVER;
		});

/** Opt-IN flag: absent means off. */
const boolString = (name: string) => boolStringWithDefault(name, 'false');

/** Opt-OUT flag: absent means on, so a forgotten variable fails closed rather than open. */
const secureBoolString = (name: string) => boolStringWithDefault(name, 'true');

/** An absolute URL. `URL.canParse` rather than a regex: the platform already owns this grammar. */
const AbsoluteUrl = z
	.string()
	.min(1)
	.refine((value) => URL.canParse(value), { message: 'must be an absolute URL' });

/**
 * DigitalOcean Spaces — the S3-compatible store behind `StoragePort` (owner lock, Media).
 *
 * Every credential field is optional so a developer or CI job with no Spaces access still
 * boots; media routes then fail loudly at the point of use instead of taking the whole API
 * down. What is NOT tolerated is a HALF-configured store: a bucket with no secret, or a
 * secret with no bucket, is a typo, and letting it through would surface hours later as an
 * opaque 403 from the object store that reads like a credentials problem. The refinement
 * below turns that into a boot-time error that names the missing variables.
 *
 * `endpoint` is derived from `region` when unset. It carries the region but NOT the bucket
 * — the SDK prepends the bucket for virtual-hosted addressing — whereas `SPACES_CDN_URL`
 * DOES include the bucket, because the CDN is a different host. They are separate settings
 * because they are genuinely different URLs, not two spellings of one.
 */
const SpacesConfigSchema = z
	.object({
		key: z.string().min(1).optional(),
		secret: z.string().min(1).optional(),
		bucket: z.string().min(1).optional(),
		region: z.string().min(1).default('sgp1'),
		endpoint: AbsoluteUrl.optional(),
		cdnUrl: AbsoluteUrl.optional(),
	})
	.superRefine((spaces, ctx) => {
		const required = [
			['SPACES_KEY', spaces.key],
			['SPACES_SECRET', spaces.secret],
			['SPACES_BUCKET', spaces.bucket],
		] as const;
		const missing = required.filter(([, value]) => !value).map(([name]) => name);
		if (missing.length > 0 && missing.length < required.length) {
			ctx.addIssue({
				code: 'custom',
				message:
					`Media storage is partially configured — missing ${missing.join(', ')}. ` +
					'Set all of SPACES_KEY, SPACES_SECRET and SPACES_BUCKET, or none of them.',
			});
		}
	})
	.transform((spaces) => ({
		...spaces,
		endpoint: spaces.endpoint ?? `https://${spaces.region}.digitaloceanspaces.com`,
		/** True only when the store is fully configured; the DI factory switches on this. */
		configured: Boolean(spaces.key && spaces.secret && spaces.bucket),
	}));

/**
 * CCAvenue, the INR gateway behind `PaymentGatewayPort`.
 *
 * Unconfigured is a normal state: the API boots and a payment call answers "not configured".
 * Half-configured is a typo and refuses to boot, naming the variables and never a value. The
 * hosts default to the test system, so a forgotten variable can never reach the live gateway.
 * The adapter applies the stricter rules for each value when it is built.
 */
const CcavenueConfigSchema = z
	.object({
		merchantId: z.string().min(1).optional(),
		accessCode: z.string().min(1).optional(),
		workingKey: z.string().min(1).optional(),
		returnUrl: z.string().min(1).optional(),
		baseUrl: AbsoluteUrl.default('https://test.ccavenue.com'),
		apiUrl: AbsoluteUrl.default('https://apitest.ccavenue.com'),
	})
	.superRefine((ccavenue, ctx) => {
		const required = [
			['CCAVENUE_MERCHANT_ID', ccavenue.merchantId],
			['CCAVENUE_ACCESS_CODE', ccavenue.accessCode],
			['CCAVENUE_WORKING_KEY', ccavenue.workingKey],
			['CCAVENUE_RETURN_URL', ccavenue.returnUrl],
		] as const;
		const missing = required.filter(([, value]) => !value).map(([name]) => name);
		if (missing.length > 0 && missing.length < required.length) {
			ctx.addIssue({
				code: 'custom',
				message:
					`CCAvenue is partially configured — missing ${missing.join(', ')}. ` +
					'Set all four of them, or none.',
			});
		}
	})
	.transform(({ merchantId, accessCode, workingKey, returnUrl, baseUrl, apiUrl }) =>
		merchantId && accessCode && workingKey && returnUrl
			? { configured: true as const, merchantId, accessCode, workingKey, returnUrl, baseUrl, apiUrl }
			: { configured: false as const, baseUrl, apiUrl },
	);

/** Runtime configuration, validated once at boot from process.env. */
const ConfigSchema = z.object({
	nodeEnv: z.enum(['development', 'test', 'production']).default('development'),
	/**
	 * Where this process runs — `local`, `development` (a development server), `staging` or
	 * `production` (`DEPLOY_ENV`). Optional, and
	 * its absence is NOT leniency: with `NODE_ENV=production` an unset value is treated as a
	 * deployment, so the hardening rules in `deployment-hardening.ts` apply unless the operator
	 * says `DEPLOY_ENV=local` (the mode-3 Docker stack does).
	 */
	deployEnv: z.enum(DEPLOY_ENVS).optional(),
	port: z.coerce.number().int().positive().default(4000),
	corsAllowedOrigins: z
		.string()
		.default('http://localhost:4200,http://localhost:4300,http://127.0.0.1:3457,http://localhost:3457')
		.transform((s) =>
			s
				.split(',')
				.map((o) => o.trim())
				.filter(Boolean),
		),
	// Behind Cloudflare → Nginx in deploys: trust the proxy chain and read the
	// real client IP from CLIENT_IP_HEADER (cf-connecting-ip) for rate-limit/audit.
	trustProxy: boolString('TRUST_PROXY'),
	clientIpHeader: z.string().optional(),
	/** Pino level for request/application logs. `silent` is used by tests. */
	logLevel: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
	/**
	 * `json`: one JSON line per event (deployed containers, read by the console's agent).
	 * `pretty`: Nest's coloured lines for a terminal. Unset means `json` in production.
	 */
	logFormat: z.enum(['json', 'pretty']).optional(),
	rateLimitMax: z.coerce.number().int().positive().default(100),
	rateLimitWindow: z.string().default('1 minute'),
	/**
	 * Delivery-report calls a minute that carry the right key (DELIVERY_REPORT_RATE_LIMIT_MAX), all callers together: the
	 * message provider calls once per message, so one campaign is thousands. A call without the key never counts here: it
	 * is held to `rateLimitMax` a minute (`DeliveryReportTokenGuard`).
	 */
	deliveryReportRateLimitMax: z.coerce.number().int().positive().default(6000),
	// Transitional bearer JWT until Chunk D moves auth to httpOnly cookie sessions.
	jwt: z.object({
		accessSecret: z.string().min(1),
		refreshSecret: z.string().min(1),
		/**
		 * The keys before the last planned change, accepted for 30 days so nobody is signed out
		 * (Release Path brief, 2026-11-23); blank after a leak. New tokens always use the current key.
		 */
		accessSecretPrevious: z.string().min(1).optional(),
		refreshSecretPrevious: z.string().min(1).optional(),
		accessTtl: z.string().default('15m'),
		refreshTtl: z.string().default('30d'),
	}),
	// Cookie-session + double-submit CSRF placeholders; fully wired in Chunk D.
	cookies: z.object({
		domain: z.string().optional(),
		accessName: z.string().default('st_access'),
		refreshName: z.string().default('st_refresh'),
		csrfName: z.string().default('st_csrf'),
		guestName: z.string().default('st_guest'),
		/**
		 * Ties an in-progress signup to one browser before any account exists.
		 *
		 * Needed because the pending-signup record is the SERVER's memory of what has been
		 * proven, and it has to be findable without a session — there is no customer to
		 * authenticate yet. httpOnly like the rest: a script that could read it could resume
		 * somebody else's half-finished signup.
		 */
		signupName: z.string().default('st_signup'),
		csrfHeader: z.string().default('x-csrf-token'),
		csrfSecret: z.string().optional(),
		/** The CSRF key before the last planned change, still matched for 30 days (`TokenHasher`). */
		csrfSecretPrevious: z.string().optional(),
		/** When everyone was signed out after a key leak; the sign-in pages say so for 30 days. */
		sessionsResetAt: z.string().datetime().optional(),
		/**
		 * Whether session cookies carry `Secure` (and so may use the `__Host-` prefix).
		 *
		 * **Defaults to `true`, and that default is the point.** This used to be derived from
		 * `nodeEnv === 'production'`, which meant local development silently ran a second,
		 * weaker cookie model — no `Secure`, no `__Host-` — that no developer and no test
		 * ever exercised. Now local development serves TLS (`pnpm setup:local-https`) and
		 * gets the production attributes, so the two agree by default and opting out is an
		 * explicit, visible `COOKIE_SECURE=false`.
		 *
		 * It is deliberately NOT inferred from whether this process terminates TLS: in
		 * production Nginx does that, and the API speaks plain HTTP behind it while the
		 * browser is still on HTTPS. Only the browser-facing scheme matters here.
		 */
		secure: secureBoolString('COOKIE_SECURE'),
	}),
	/**
	 * Optional TLS for the API's own listener — local development only.
	 *
	 * Absent in deploys, where Nginx terminates TLS. Both must be set or neither; a
	 * half-configured pair is a configuration error rather than a silent downgrade.
	 */
	tls: z
		.object({
			certFile: z.string().optional(),
			keyFile: z.string().optional(),
		})
		.superRefine((tls, ctx) => {
			// One half alone would leave the listener on plain HTTP while its settings ask for HTTPS.
			if (tls.certFile && !tls.keyFile)
				ctx.addIssue({
					code: 'custom',
					path: ['keyFile'],
					message:
						'TLS_CERT_FILE is set and TLS_KEY_FILE is missing: the API will not serve plain HTTP in its place. ' +
						'Set TLS_KEY_FILE to the private key file as well, or unset TLS_CERT_FILE.',
				});
			if (tls.keyFile && !tls.certFile)
				ctx.addIssue({
					code: 'custom',
					path: ['certFile'],
					message:
						'TLS_KEY_FILE is set and TLS_CERT_FILE is missing: the API will not serve plain HTTP in its place. ' +
						'Set TLS_CERT_FILE to the certificate file as well, or unset TLS_KEY_FILE.',
				});
		}),
	// MSG91 is the primary provider behind NotificationPort (SMS/WhatsApp/Email).
	// `console` logs instead of sending (local/test). Email fallback adapters are
	// optional and never primary.
	notifications: z.object({
		provider: z.enum(['console', 'msg91']).default('console'),
		msg91AuthKey: z.string().optional(),
		// The SMS sender: SAHAT, the header approved on DLT on 26 Nov 2026 (SAHATX was taken), in every environment
		// (owner, 23 Dec 2026, templates brief question d). Blank = SAHAT.
		msg91SenderId: z.string().default('SAHAT'),
		// One From address per group on Settings › Communications (owner decision round
		// 2026-11-20). All four are Google Workspace aliases of wecare@sahatextile.com, so a reply to
		// any of them reaches customer care. MSG91 must have the address's domain verified.
		msg91EmailFrom: z.object({
			account: z.email().default('no-reply@sahatextile.com'),
			orders: z.email().default('orders@sahatextile.com'),
			shop: z.email().default('notifications@sahatextile.com'),
			marketing: z.email().default('newsletter@sahatextile.com'),
		}),
		msg91EmailDomain: z.string().optional(),
		msg91WhatsappNumber: z.string().optional(),
		emailFallbackProvider: z.enum(['disabled', 'resend', 'ses', 'smtp']).default('disabled'),
		resendApiKey: z.string().optional(),
	}),
	/**
	 * Storefront social providers (`DEC-SIGNUP-VERIFICATION`).
	 *
	 * Every field optional, and that is deliberate: a provider is either fully configured or
	 * unavailable. A half-configured one must never half-work — the verifiers throw
	 * `OAuthProviderUnavailableError` rather than skipping a check they lack the material for.
	 *
	 * The client id and app id are PUBLIC and also reach the browser through `config.json`.
	 * The secrets are API-only and must never appear in a bundle, a log or a response.
	 * Admin has no social login and never will, so there is no admin equivalent here.
	 */
	oauth: z.object({
		googleClientId: z.string().optional(),
		googleClientSecret: z.string().optional(),
		facebookAppId: z.string().optional(),
		facebookAppSecret: z.string().optional(),
	}),
	otp: z.object({
		ttlSeconds: z.coerce.number().int().positive().default(600),
		maxAttempts: z.coerce.number().int().positive().default(5),
		/**
		 * A fixed six-digit code issued in place of a random one — local development ONLY.
		 *
		 * Exists because no notification provider is wired yet, so every flow that asks for a
		 * code (signup, one-time-code login, step-up, contact change) would otherwise be
		 * undrivable by a person at a browser. Only the GENERATION changes: the code is still
		 * stored as an HMAC, still single-use, still attempt-capped and still expires, so every
		 * rule around it runs exactly as it will in production.
		 *
		 * Refused at boot in production and whenever a real provider would deliver it — see
		 * `RuntimeConfigSchema` below.
		 */
		localFixedCode: z
			.string()
			.regex(/^\d{6}$/, 'OTP_LOCAL_FIXED_CODE must be exactly six digits')
			.optional(),
	}),
	/**
	 * Meilisearch. Unset leaves the index unreachable and search answers 503. `hosts` (MEILISEARCH_HOSTS,
	 * comma-separated) lists every copy when there are several (owner pick R2-D a), this server's own first; without it
	 * `host` (MEILISEARCH_HOST) is the one copy, exactly as before. The parsed `hosts` is always the list in use.
	 */
	search: z
		.object({
			host: AbsoluteUrl.optional(),
			hosts: z
				.string()
				.optional()
				.transform((value) =>
					(value ?? '')
						.split(',')
						.map((entry) => entry.trim())
						.filter(Boolean),
				)
				.pipe(z.array(AbsoluteUrl)),
			apiKey: z.string().min(1).optional(),
			/** Separate names keep test runs out of the working index on a shared server. */
			index: z
				.string()
				.regex(/^[a-z0-9_-]+$/)
				.default('products'),
		})
		.transform((search) => ({
			...search,
			// The first copy stands for "search is set up" wherever one address is asked for.
			host: search.host ?? search.hosts[0],
			hosts: search.hosts.length ? search.hosts : search.host ? [search.host] : [],
		})),
	spaces: SpacesConfigSchema,
	payments: z.object({
		ccavenue: CcavenueConfigSchema,
		/**
		 * PayPal (orders brief; owner 2026-11-20: PAYPAL_ENV sandbox for dev and staging, live for
		 * production). Read as given; `parsePayPalConfig` decides at startup whether PayPal is on, and a
		 * mismatch with DEPLOY_ENV leaves it off. Never logged.
		 */
		paypal: z
			.object({
				clientId: z.string().min(1).optional(),
				clientSecret: z.string().min(1).optional(),
				env: z.string().min(1).optional(),
				webhookId: z.string().min(1).optional(),
			})
			.default({}),
	}),
	/** The daily exchange-rate fetch (shipping rules brief fx01): the open tier needs no key. Never logged. */
	fx: z.object({ exchangeRateApiKey: z.string().min(1).optional() }).default({}),
	/**
	 * Country, State, phone and PIN data (owner, 2026-11-20: kept in Spaces). Read from this
	 * environment's bucket under `geo/`; `dataDir` (GEO_DATA_DIR) reads a local folder written by
	 * scripts/geo/build.mjs instead, for work without Spaces.
	 */
	geo: z.object({ dataDir: z.string().min(1).optional() }).default({}),
	/**
	 * The operations address, `/ops` (approved manifest brief, screens 3 and 8), and its two bearer keys.
	 * `token` (OPS_TOKEN) is the servers' own key (the server scripts, the scaler): it opens every route.
	 * `consoleToken` (OPS_CONSOLE_TOKEN) is the Release Console's key: it opens the console's reads and its one
	 * notice, and nothing the servers do. A route answers 404 while no key that opens it is set, and the two keys
	 * are never the same value.
	 * `msg91ReceiptToken` (MSG91_RECEIPT_TOKEN) is the key of the address MSG91 posts delivery reports to,
	 * `POST /notifications/delivery-reports/:channel` (`DeliveryReportTokenGuard`): sent in the
	 * `x-delivery-report-token` header, or as the address's `token` value, which every log shows as `{{token}}`. The
	 * address answers 404 while it is unset. None of the three is ever logged.
	 */
	ops: z
		.object({
			token: z.string().min(1).optional(),
			consoleToken: z.string().min(1).optional(),
			msg91ReceiptToken: z.string().min(1).optional(),
			/**
			 * `sealKey` (OPS_SEAL_KEY, 32 bytes base64) seals the key of the environment's public certificate the edges hand
			 * over (F-CERT-ONCE). Optional: without it `/ops/certificates/public` answers 404 and each edge renews its own.
			 */
			sealKey: z
				.string()
				.optional()
				.refine((value) => value === undefined || Buffer.from(value, 'base64').length === 32, {
					message: 'OPS_SEAL_KEY must be 32 bytes, base64',
				}),
			/** The key before the last planned change: a key sealed with it is sealed again under the new one when read. */
			sealKeyPrevious: z
				.string()
				.optional()
				.refine((value) => value === undefined || Buffer.from(value, 'base64').length === 32, {
					message: 'OPS_SEAL_KEY_PREVIOUS must be 32 bytes, base64',
				}),
		})
		.refine((ops) => !ops.sealKeyPrevious || !!ops.sealKey, {
			message: 'OPS_SEAL_KEY_PREVIOUS goes only with OPS_SEAL_KEY.',
			path: ['sealKeyPrevious'],
		})
		// One value for both would hand the console the servers' key again.
		.refine((ops) => !ops.consoleToken || ops.consoleToken !== ops.token, {
			message: 'OPS_CONSOLE_TOKEN must not be the same value as OPS_TOKEN.',
			path: ['consoleToken'],
		})
		.default({}),
	/**
	 * The shop's server calling the API's internal routes (`/internal/critical-css`, droplet brief round 3,
	 * F-SHARED-CSS) over the private network. `token` (SHOP_SERVER_TOKEN) is the bearer key the shop's server sends;
	 * blank means those routes answer 404 and each shop copy keeps its own critical CSS. Never logged, never in a page.
	 */
	shopServer: z.object({ token: z.string().min(1).optional() }).default({}),
	/**
	 * The API sandbox (portal brief A5, sandbox brief S1–S7): this process is the separate copy of the
	 * API the portal's reference sends to, on demo data. `enabled` (SANDBOX_MODE=true) adds the
	 * sign-in-as, outbox and reset routes and swaps every outside service for the outbox; it refuses to
	 * start unless the database's name ends in `_sandbox` (`sandbox/sandbox-mode.ts`). `snapshotFile`
	 * (SANDBOX_SNAPSHOT_FILE) is the saved demo copy a reset puts back.
	 */
	sandbox: z
		.object({
			enabled: z
				.enum(['true', 'false'])
				.default('false')
				.transform((value) => value === 'true'),
			snapshotFile: z.string().min(1).optional(),
		})
		.default({ enabled: false }),
	/**
	 * Redis, used solely as the BullMQ broker for media derivative and transcode jobs.
	 *
	 * Not a cache and not a session store — sessions live in Mongo and are cookie-bound, so
	 * nothing here is on the request path. Defaults point at a local instance because the
	 * queue is infrastructure the API expects to find beside it, not an optional provider.
	 */
	/**
	 * Business documents as PDF (owner decision 2026-11-17): headless Chromium in the worker.
	 * Locally the installed Chrome (`PDF_CHROMIUM_CHANNEL=chrome`); in the image Alpine's own
	 * Chromium (`PDF_CHROMIUM_EXECUTABLE`), sandbox off as containers require.
	 */
	documents: z.object({
		chromiumChannel: z.string().optional(),
		chromiumExecutable: z.string().optional(),
		noSandbox: z
			.enum(['true', 'false'])
			.default('false')
			.transform((value) => value === 'true'),
		renderTimeoutMs: z.coerce.number().int().min(2_000).max(120_000).default(30_000),
	}),
	/**
	 * `sentinels` (REDIS_SENTINELS, comma-separated `host:port`), `masterName` (REDIS_MASTER_NAME) and
	 * `sentinelPassword` (REDIS_SENTINEL_PASSWORD) let every queue and the shared request limits follow the main Redis
	 * the Sentinels name, once a layout runs standbys (owner pick R3-D a: three servers). Unset means the one Redis at
	 * `host` and `port`, exactly as before. The list and its master name come together or not at all.
	 */
	redis: z
		.object({
			host: z.string().min(1).default('127.0.0.1'),
			port: z.coerce.number().int().positive().default(6379),
			password: z.string().optional(),
			db: z.coerce.number().int().nonnegative().default(0),
			sentinels: redisSentinelListSchema,
			masterName: z.string().min(1).optional(),
			sentinelPassword: z.string().min(1).optional(),
		})
		.refine((redis) => !redis.sentinels === !redis.masterName, {
			message: 'REDIS_SENTINELS and REDIS_MASTER_NAME are set together or not at all.',
			path: ['masterName'],
		}),
	/**
	 * Many copies (droplet brief round 3). `jobSpeed` (JOB_SPEED, default 1) divides every timed job's interval, for
	 * the two-copies CI job that makes rounds collide (60 there; never set in a deployment). `drainDelayMs`
	 * (DRAIN_DELAY_MS, default 0) is how long a stopping copy keeps serving while its readiness already answers 503.
	 */
	cluster: z
		.object({
			jobSpeed: z.coerce.number().int().min(1).max(3_600).default(1),
			drainDelayMs: z.coerce.number().int().min(0).max(30_000).default(0),
		})
		.default({ jobSpeed: 1, drainDelayMs: 0 }),
	/**
	 * Media pipeline (owner log § Media). The worker runs the same image as the API with a
	 * different command; these settings are read by both.
	 *
	 * - `workerConcurrency` stays at 2 on the shared droplet so an upload burst never starves
	 *   the storefront's SSR.
	 * - `gcLive` must be switched on explicitly: until it is, the daily GC runs as a dry run
	 *   that only writes its audit record of what it WOULD delete.
	 * - Cloudflare purge credentials are both-or-neither (a half pair is a typo); absent, purges
	 *   are logged instead — the dev setting, since dev has no Cloudflare in front.
	 * - Without a YouTube key the rail refresh is skipped and Validate answers "unavailable".
	 */
	/**
	 * Locales this deployment serves (owner lock: en + fr during development; Bengali joins
	 * once development is complete, as a data change). Gates banner and media alt-text
	 * completeness and the storefront's locale-resolved responses.
	 */
	locales: z
		.string()
		.default('en,bn')
		.transform((value) =>
			value
				.split(',')
				.map((locale) => locale.trim())
				.filter(Boolean),
		)
		.pipe(z.array(z.string().regex(/^[a-z]{2,3}(?:-[A-Z]{2})?$/)).min(1))
		.refine((locales) => locales.includes('en'), { message: 'ACTIVE_LOCALES must include en' }),
	/**
	 * Gmail mailboxes in the admin (owner log § page headings, deep trails and Gmail on Google
	 * Cloud, 2026-11-09). The client comes from a second, free Google Cloud project with Internal
	 * consent; no Pub/Sub and no billing. All-or-nothing like the payment and storage pairs:
	 * without every value the mailbox screens answer "not set up", and without the Contact Us key below
	 * Contact Us messages wait
	 * in `contactMessages` instead of being lost.
	 *
	 * - `tokenKey`: 32 random bytes, base64 (`openssl rand -base64 32`). It encrypts the stored
	 *   refresh tokens; changing it means reconnecting every mailbox.
	 * - `redirectUri`: the API's `/admin/mailboxes/oauth/callback`, registered on the client.
	 * - `adminUrl`: where the browser returns after Google's sign-in.
	 * - `contactKey` (`GOOGLE_CONTACT_MAIL_KEY`): a service account's JSON key file as one base64 line
	 *   (`base64 -i <file>`). It may only add mail, so a Contact Us message reaches Gmail whether or not a
	 *   mailbox is connected (the developer, 2 Jan 2027).
	 * - `contactAddress` (`CONTACT_MAIL_ADDRESS`): where those messages go while no mailbox is chosen.
	 */
	mail: z
		.object({
			googleClientId: z.string().min(1).optional(),
			googleClientSecret: z.string().min(1).optional(),
			redirectUri: z.string().url().optional(),
			tokenKey: z
				.string()
				.optional()
				.refine((value) => value === undefined || Buffer.from(value, 'base64').length === 32, {
					message: 'MAILBOX_TOKEN_KEY must be 32 bytes, base64',
				}),
			/** The mailbox key before the last planned change: stored tokens are moved to the new key when read. */
			tokenKeyPrevious: z
				.string()
				.optional()
				.refine((value) => value === undefined || Buffer.from(value, 'base64').length === 32, {
					message: 'MAILBOX_TOKEN_KEY_PREVIOUS must be 32 bytes, base64',
				}),
			adminUrl: z.string().url().optional(),
			domain: z.string().min(3).default('sahatextile.com'),
			contactKey: z.string().transform(serviceAccountKey).optional(),
			contactAddress: z
				.string()
				.trim()
				.toLowerCase()
				.email('CONTACT_MAIL_ADDRESS must be an email address')
				.optional(),
		})
		.superRefine((mail, ctx) => {
			if (Boolean(mail.contactKey) !== Boolean(mail.contactAddress)) {
				ctx.addIssue({
					code: 'custom',
					message: 'Set GOOGLE_CONTACT_MAIL_KEY and CONTACT_MAIL_ADDRESS together, or neither.',
					path: ['contactKey'],
				});
			}
			if (mail.contactAddress && !onDomain(mail.contactAddress, mail.domain)) {
				ctx.addIssue({
					code: 'custom',
					message: 'CONTACT_MAIL_ADDRESS must be a mailbox on MAILBOX_DOMAIN.',
					path: ['contactAddress'],
				});
			}
			if (mail.tokenKeyPrevious && !mail.tokenKey) {
				ctx.addIssue({
					code: 'custom',
					message: 'MAILBOX_TOKEN_KEY_PREVIOUS goes only with MAILBOX_TOKEN_KEY.',
					path: ['tokenKeyPrevious'],
				});
			}
			const set = [mail.googleClientId, mail.googleClientSecret, mail.redirectUri, mail.tokenKey, mail.adminUrl];
			if (set.some(Boolean) && !set.every(Boolean)) {
				ctx.addIssue({
					code: 'custom',
					message:
						'Set GOOGLE_MAIL_CLIENT_ID, GOOGLE_MAIL_CLIENT_SECRET, GOOGLE_MAIL_REDIRECT_URI, MAILBOX_TOKEN_KEY and ADMIN_APP_URL together, or none.',
					path: ['googleClientId'],
				});
			}
		}),
	/**
	 * E-invoice and e-way bill (accounts brief addendum 2). `keysKey` (`EDOC_KEYS_KEY`, 32 bytes base64) seals the
	 * automatic paths' keys in `edocKeys` (AES-256-GCM). Optional: without it the by-hand path still works and the
	 * settings page says automatic paths need the server key first.
	 */
	edocs: z
		.object({
			keysKey: z
				.string()
				.optional()
				.refine((value) => value === undefined || Buffer.from(value, 'base64').length === 32, {
					message: 'EDOC_KEYS_KEY must be 32 bytes, base64',
				}),
			/** The key before the last planned change: keys sealed with it are sealed again under the new one when read. */
			keysKeyPrevious: z
				.string()
				.optional()
				.refine((value) => value === undefined || Buffer.from(value, 'base64').length === 32, {
					message: 'EDOC_KEYS_KEY_PREVIOUS must be 32 bytes, base64',
				}),
		})
		.refine((edocs) => !edocs.keysKeyPrevious || !!edocs.keysKey, {
			message: 'EDOC_KEYS_KEY_PREVIOUS goes only with EDOC_KEYS_KEY.',
			path: ['keysKeyPrevious'],
		})
		.default({}),
	/**
	 * Payroll (accounts brief S, decision D29). `piiKey` (`PAYROLL_PII_KEY`, 32 bytes base64) seals employees' Aadhaar and
	 * bank account numbers (AES-256-GCM). Optional: without it those two can't be saved; the rest of payroll works.
	 */
	payroll: z
		.object({
			piiKey: z
				.string()
				.optional()
				.refine((value) => value === undefined || Buffer.from(value, 'base64').length === 32, {
					message: 'PAYROLL_PII_KEY must be 32 bytes, base64',
				}),
		})
		.default({}),
	media: z
		.object({
			workerConcurrency: z.coerce.number().int().min(1).max(8).default(2),
			gcLive: boolString('MEDIA_GC_LIVE'),
			cloudflareZoneId: z.string().min(1).optional(),
			cloudflarePurgeToken: z.string().min(1).optional(),
			youtubeApiKey: z.string().min(1).optional(),
			/**
			 * The shop's own address (`SHOP_ORIGIN`), which the worker asks for pages just after a Page Builder switch (FX-8),
			 * and which the links in customer emails open.
			 */
			shopOrigin: AbsoluteUrl.optional(),
			/**
			 * The admin's own address (`ADMIN_ORIGIN`, set by Compose from `ADMIN_HOST` like `SHOP_ORIGIN`), which the staff
			 * emails' links open (a staff invitation, a staff password reset).
			 */
			adminOrigin: AbsoluteUrl.optional(),
		})
		.superRefine((media, ctx) => {
			if (!media.cloudflareZoneId !== !media.cloudflarePurgeToken) {
				ctx.addIssue({
					code: 'custom',
					message: 'Set both CLOUDFLARE_ZONE_ID and CLOUDFLARE_PURGE_TOKEN, or neither.',
					path: ['cloudflarePurgeToken'],
				});
			}
		}),
});

/**
 * Cross-field rules, applied after the shape is parsed.
 *
 * A predictable code is a skeleton key to every account it guards, so the escape hatch above
 * fails CLOSED: a production process, or one that would hand the code to a real SMS or email
 * provider, refuses to start rather than quietly accepting a value anyone could guess.
 */
const RuntimeConfigSchema = ConfigSchema.superRefine((config, ctx) => {
	if (!config.otp.localFixedCode) return;
	if (config.nodeEnv === 'production') {
		ctx.addIssue({ code: 'custom', message: 'OTP_LOCAL_FIXED_CODE is refused when NODE_ENV=production.' });
	}
	if (config.notifications.provider !== 'console') {
		ctx.addIssue({
			code: 'custom',
			message: 'OTP_LOCAL_FIXED_CODE is refused unless NOTIFICATION_PROVIDER=console.',
		});
	}
});

export type AppConfig = z.infer<typeof ConfigSchema>;

export const APP_CONFIG = Symbol('APP_CONFIG');

/** How much longer than the time a PDF may take to be drawn (`PDF_RENDER_TIMEOUT_MS`) the API waits for it: it may have to wait for others. */
export const PDF_WAIT_MS = 15_000;
/** How long the API waits for a PDF that is drawn in parts: the server in front of it gives an answer up after 60 seconds. */
export const LONG_PDF_WAIT_MS = 55_000;

/**
 * Parses and validates the configuration, then applies the deployment hardening rules.
 *
 * Throws on the first failure of shape (zod) and otherwise reports every hardening problem at
 * once (`DeploymentConfigError`). Both happen before anything connects or listens, so a strict
 * deployment that is misconfigured never serves a request.
 */
export function loadConfig(given: NodeJS.ProcessEnv = process.env): AppConfig {
	const env = withoutBlankSettings(given);
	const config = parseConfig(env);
	// Before the deployment rules, and on every machine: a sandbox that could reach live data never starts.
	const sandbox = sandboxModeProblems(config, env);
	if (sandbox.length > 0) throw new SandboxConfigError(sandbox);
	const problems = deploymentHardeningProblems(config, env);
	if (problems.length > 0) throw new DeploymentConfigError(problems);
	return config;
}

/**
 * Blank means unset, for every setting at once: a name left empty in a settings file (`COOKIE_SECURE=`), or holding
 * only spaces, is taken out before anything is parsed, so it gets the same value and the same rules as a name that
 * is not there. No setting can skip the rule by how it is read below, and an opt-out flag left blank keeps its safe
 * value. A value with text keeps its text as written.
 */
export function withoutBlankSettings(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	return Object.fromEntries(Object.entries(env).filter(([, value]) => value !== undefined && value.trim() !== ''));
}

function parseConfig(env: NodeJS.ProcessEnv): AppConfig {
	return RuntimeConfigSchema.parse({
		nodeEnv: env.NODE_ENV,
		deployEnv: env.DEPLOY_ENV || undefined,
		port: env.PORT,
		corsAllowedOrigins: env.CORS_ALLOWED_ORIGINS,
		trustProxy: env.TRUST_PROXY,
		clientIpHeader: env.CLIENT_IP_HEADER || undefined,
		logLevel: env.LOG_LEVEL || undefined,
		logFormat: env.LOG_FORMAT || undefined,
		rateLimitMax: env.RATE_LIMIT_MAX,
		rateLimitWindow: env.RATE_LIMIT_WINDOW,
		deliveryReportRateLimitMax: env.DELIVERY_REPORT_RATE_LIMIT_MAX,
		jwt: {
			// Development fallbacks only. A strict deployment refuses to start without real values
			// (`deployment-hardening.ts` reads the raw env, so these never satisfy it).
			accessSecret: env.JWT_ACCESS_SECRET || 'dev-access-secret-change-me',
			refreshSecret: env.JWT_REFRESH_SECRET || 'dev-refresh-secret-change-me',
			accessSecretPrevious: env.JWT_ACCESS_SECRET_PREVIOUS || undefined,
			refreshSecretPrevious: env.JWT_REFRESH_SECRET_PREVIOUS || undefined,
			accessTtl: env.JWT_ACCESS_TTL,
			refreshTtl: env.JWT_REFRESH_TTL,
		},
		cookies: {
			domain: env.COOKIE_DOMAIN || undefined,
			accessName: env.ACCESS_COOKIE_NAME,
			refreshName: env.REFRESH_COOKIE_NAME,
			csrfName: env.CSRF_COOKIE_NAME,
			guestName: env.GUEST_COOKIE_NAME,
			signupName: env.SIGNUP_COOKIE_NAME,
			csrfHeader: env.CSRF_HEADER_NAME,
			csrfSecret: env.CSRF_SECRET || undefined,
			csrfSecretPrevious: env.CSRF_SECRET_PREVIOUS || undefined,
			sessionsResetAt: env.SESSIONS_RESET_AT || undefined,
			secure: env.COOKIE_SECURE,
		},
		tls: {
			certFile: env.TLS_CERT_FILE || undefined,
			keyFile: env.TLS_KEY_FILE || undefined,
		},
		notifications: {
			provider: env.NOTIFICATION_PROVIDER || undefined,
			msg91AuthKey: env.MSG91_AUTH_KEY || undefined,
			msg91SenderId: env.MSG91_SENDER_ID || undefined,
			msg91EmailFrom: {
				account: env.MSG91_EMAIL_FROM_ACCOUNT || undefined,
				orders: env.MSG91_EMAIL_FROM_ORDERS || undefined,
				shop: env.MSG91_EMAIL_FROM_SHOP || undefined,
				marketing: env.MSG91_EMAIL_FROM_MARKETING || undefined,
			},
			msg91EmailDomain: env.MSG91_EMAIL_DOMAIN || undefined,
			msg91WhatsappNumber: env.MSG91_WHATSAPP_NUMBER || undefined,
			emailFallbackProvider: env.EMAIL_FALLBACK_PROVIDER || undefined,
			resendApiKey: env.RESEND_API_KEY || undefined,
		},
		oauth: {
			googleClientId: env.GOOGLE_OAUTH_CLIENT_ID || undefined,
			googleClientSecret: env.GOOGLE_OAUTH_CLIENT_SECRET || undefined,
			facebookAppId: env.FACEBOOK_OAUTH_APP_ID || undefined,
			facebookAppSecret: env.FACEBOOK_OAUTH_APP_SECRET || undefined,
		},
		otp: {
			ttlSeconds: env.OTP_TTL_SECONDS || undefined,
			maxAttempts: env.OTP_MAX_ATTEMPTS || undefined,
			localFixedCode: env.OTP_LOCAL_FIXED_CODE || undefined,
		},
		search: {
			host: env.MEILISEARCH_HOST || undefined,
			hosts: env.MEILISEARCH_HOSTS || undefined,
			apiKey: env.MEILISEARCH_API_KEY || undefined,
			index: env.MEILISEARCH_INDEX || undefined,
		},
		spaces: {
			key: env.SPACES_KEY || undefined,
			secret: env.SPACES_SECRET || undefined,
			bucket: env.SPACES_BUCKET || undefined,
			region: env.SPACES_REGION || undefined,
			endpoint: env.SPACES_ENDPOINT || undefined,
			cdnUrl: env.SPACES_CDN_URL || undefined,
		},
		payments: {
			ccavenue: {
				merchantId: env.CCAVENUE_MERCHANT_ID || undefined,
				accessCode: env.CCAVENUE_ACCESS_CODE || undefined,
				workingKey: env.CCAVENUE_WORKING_KEY || undefined,
				returnUrl: env.CCAVENUE_RETURN_URL || undefined,
				baseUrl: env.CCAVENUE_BASE_URL || undefined,
				apiUrl: env.CCAVENUE_API_URL || undefined,
			},
			paypal: {
				clientId: env.PAYPAL_CLIENT_ID || undefined,
				clientSecret: env.PAYPAL_CLIENT_SECRET || undefined,
				env: env.PAYPAL_ENV || undefined,
				webhookId: env.PAYPAL_WEBHOOK_ID || undefined,
			},
		},
		fx: { exchangeRateApiKey: env.EXCHANGERATE_API_KEY || undefined },
		geo: { dataDir: env.GEO_DATA_DIR || undefined },
		ops: {
			token: env.OPS_TOKEN || undefined,
			consoleToken: env.OPS_CONSOLE_TOKEN || undefined,
			msg91ReceiptToken: env.MSG91_RECEIPT_TOKEN || undefined,
			sealKey: env.OPS_SEAL_KEY || undefined,
			sealKeyPrevious: env.OPS_SEAL_KEY_PREVIOUS || undefined,
		},
		shopServer: { token: env.SHOP_SERVER_TOKEN || undefined },
		sandbox: { enabled: env.SANDBOX_MODE || undefined, snapshotFile: env.SANDBOX_SNAPSHOT_FILE || undefined },
		documents: {
			chromiumChannel: env.PDF_CHROMIUM_CHANNEL || undefined,
			chromiumExecutable: env.PDF_CHROMIUM_EXECUTABLE || undefined,
			noSandbox: env.PDF_CHROMIUM_NO_SANDBOX || undefined,
			renderTimeoutMs: env.PDF_RENDER_TIMEOUT_MS || undefined,
		},
		redis: {
			host: env.REDIS_HOST || undefined,
			port: env.REDIS_PORT || undefined,
			password: env.REDIS_PASSWORD || undefined,
			db: env.REDIS_DB || undefined,
			sentinels: env.REDIS_SENTINELS || undefined,
			masterName: env.REDIS_MASTER_NAME || undefined,
			sentinelPassword: env.REDIS_SENTINEL_PASSWORD || undefined,
		},
		cluster: {
			jobSpeed: env.JOB_SPEED || undefined,
			drainDelayMs: env.DRAIN_DELAY_MS || undefined,
		},
		locales: env.ACTIVE_LOCALES || undefined,
		mail: {
			googleClientId: env.GOOGLE_MAIL_CLIENT_ID || undefined,
			googleClientSecret: env.GOOGLE_MAIL_CLIENT_SECRET || undefined,
			redirectUri: env.GOOGLE_MAIL_REDIRECT_URI || undefined,
			tokenKey: env.MAILBOX_TOKEN_KEY || undefined,
			tokenKeyPrevious: env.MAILBOX_TOKEN_KEY_PREVIOUS || undefined,
			adminUrl: env.ADMIN_APP_URL || undefined,
			domain: env.MAILBOX_DOMAIN || undefined,
			contactKey: env.GOOGLE_CONTACT_MAIL_KEY || undefined,
			contactAddress: env.CONTACT_MAIL_ADDRESS || undefined,
		},
		edocs: { keysKey: env.EDOC_KEYS_KEY || undefined, keysKeyPrevious: env.EDOC_KEYS_KEY_PREVIOUS || undefined },
		payroll: { piiKey: env.PAYROLL_PII_KEY || undefined },
		media: {
			workerConcurrency: env.MEDIA_WORKER_CONCURRENCY || undefined,
			gcLive: env.MEDIA_GC_LIVE || undefined,
			cloudflareZoneId: env.CLOUDFLARE_ZONE_ID || undefined,
			cloudflarePurgeToken: env.CLOUDFLARE_PURGE_TOKEN || undefined,
			youtubeApiKey: env.YOUTUBE_API_KEY || undefined,
			shopOrigin: env.SHOP_ORIGIN || undefined,
			adminOrigin: env.ADMIN_ORIGIN || undefined,
		},
	});
}
