import { SearchUnavailableError } from '@saha-textile/core-domain';
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';

type Repo = Record<string, Mock>;

/**
 * Every process entry point and local tool, run against mocks.
 *
 * `dotenv` and every adapter are replaced before a script loads, so nothing here can reach a
 * database, a queue, a bucket or the demo data on disk.
 */
interface Harness {
	customers: Repo;
	identities: Repo;
	adminAuth: Repo;
	customerAuth: Repo;
	products: Repo;
	variants: Repo;
	assets: Repo;
	media: Repo;
	mongo: { connect: Mock; disconnect: Mock };
	nest: { create: Mock; context: Mock };
	worker: { close: Mock; compose: Mock; health?: Mock; healthClose?: Mock };
	search: {
		rebuild: Mock;
		categories?: Mock;
		state?: string;
		settings?: Mock;
		down?: boolean | 'other';
		built?: number | null;
		record?: { startedAt: string; caughtUpAt: string | null } | null;
		changes?: unknown[];
		caughtUp?: Mock;
	};
	failStep?: string;
	/** The release lease: held by another runner when `heldBy` is set; raised topics and the migration claimant seen. */
	release: { heldBy?: string; bumped: string[]; claimant?: () => { holder: string; token: string } };
	openingStockMoves: boolean[];
	files: { read: Mock; write: Mock; mkdir: Mock };
	sharp: { metadata: Mock };
	queue: { close: Mock };
	config: Record<string, unknown>;
	boot: { failed: unknown[] };
	invite: { deliver: boolean; asked?: { roleId: string; by: string }; roles?: string[] };
	createApp: Mock;
	firstAdmin: Mock;
	firstRun: Mock;
	format: Mock;
	purge: Mock;
	resolveImage: Mock;
	openapi: Mock;
}

const h = vi.hoisted(
	() =>
		({
			customers: {},
			identities: {},
			adminAuth: {},
			customerAuth: {},
			products: {},
			variants: {},
			assets: {},
			media: {},
			mongo: {},
			nest: {},
			worker: {},
			search: {},
			files: {},
			sharp: {},
			queue: {},
			config: {},
			boot: { failed: [] },
			invite: { deliver: true },
			release: { bumped: [] },
			openingStockMoves: [],
		}) as unknown as Harness,
);

vi.mock('dotenv/config', () => ({}));
vi.mock('@saha-textile/adapters-db-mongo', () => {
	const repository = (target: () => object) =>
		class {
			constructor() {
				return target();
			}
		};
	const blank = repository(() => ({}));
	return {
		seedFirstRun: () => h.firstRun(),
		connectMongo: () => h.mongo.connect(),
		disconnectMongo: () => h.mongo.disconnect(),
		MongoCustomerRepository: repository(() => h.customers),
		MongoAuthIdentityRepository: repository(() => h.identities),
		MongoAdminUserAuthRepository: repository(() => h.adminAuth),
		MongoCustomerAuthRepository: repository(() => h.customerAuth),
		MongoProductRepository: repository(() => h.products),
		MongoProductVariantRepository: repository(() => h.variants),
		MongoAttributeDefinitionRepository: repository(() => ({ listAll: async () => [] })),
		MongoCategoryRepository: repository(() => ({
			tree: async () => [{ id: 'cat_1', path: ['cat_1'], name: { en: 'Sarees', bn: 'শাড়ি' }, ancestors: [] }],
		})),
		MongoSearchTermRepository: repository(() => ({ listLive: async () => [] })),
		MongoShopEventRepository: repository(() => ({ listPublished: async () => [] })),
		// Settings › Languages: a release reads the stored list (here: none yet, so it is seeded).
		MongoLanguageRepository: repository(() => ({ seedIfEmpty: async () => true, list: async () => [] })),
		MongoSiteSettingsRepository: repository(() => ({ get: async () => null })),
		MongoMediaAssetRepository: repository(() => h.assets),
		MongoMediaRoleRepository: blank,
		// The storage check the demo uploads pass (composeMongoMediaService).
		MongoMediaFolderRepository: blank,
		MongoStorageLedgerRepository: blank,
		MongoRoleRepository: repository(() => ({
			listAll: async () =>
				[
					{
						id: 'role_admin',
						key: 'administrator',
						label: 'Administrator',
						isSystem: true,
						baseRole: 'admin',
					},
					{ id: 'role_staff', key: 'staff', label: 'Staff', isSystem: true, baseRole: 'staff' },
					{
						id: 'role_manager',
						key: 'store-manager',
						label: 'Store manager',
						isSystem: false,
						baseRole: 'staff',
					},
				].filter((role) => h.invite.roles?.includes(role.key) ?? true),
		})),
		MongoAdminUserRoleAssignmentRepository: repository(() => ({
			listActiveForRole: async (roleId: string) => (roleId === 'role_admin' ? [{ userId: 'adm_owner' }] : []),
		})),
		MongoAdminUserExtraPermissionRepository: blank,
		MongoLocationRepository: blank,
		MongoPendingAccountMessageRepository: blank,
		MongoStaffIdReservationRepository: blank,
		MongoAdminInviteRepository: blank,
		MongoAdminUserRepository: blank,
		MongoAuditLogRepository: blank,
		MongoAuthRateLimitRepository: blank,
		MongoAuthSessionRepository: blank,
		MongoEmailVerificationTokenRepository: blank,
		MongoOtpChallengeRepository: blank,
		MongoPasswordResetTokenRepository: blank,
		MongoTransactionManager: blank,
		MongoWaitingMessageRepository: blank,
		AdminUserModel: {},
		ADMINISTRATOR_ROLE_KEY: 'administrator',
		ensureSystemRoles: async () => undefined,
		sessionFrom: () => undefined,
		MongoSearchOutboxRepository: repository(() => ({
			changedSince: async () => h.search.changes?.splice(0) ?? [],
			due: async () => h.search.changes?.splice(0) ?? [],
			markDone: async () => undefined,
			markFailed: async () => undefined,
			recordCheck: async () => undefined,
			lastCheck: async () => null,
			request: async () => undefined,
			writeLists: async () => 0,
		})),
		lastBuiltSearchVersion: async () => h.search.built ?? null,
		recordSearchVersionBuilt: async (version: number) => {
			h.search.built = version;
		},
		systemRolesStep: () => fakeStep('system-roles'),
		databaseIndexesStep: () => fakeStep('database-indexes', false),
		dataMigrationsStep: (
			_migrations: unknown,
			_clock: unknown,
			claimant: () => { holder: string; token: string },
		) => {
			h.release.claimant = claimant;
			return fakeStep('data-migrations', false);
		},
		MongoJobLeaseRepository: repository(() => {
			const lease = {
				name: 'release',
				holder: 'me',
				token: 'tok-release',
				acquiredAt: new Date(0),
				until: new Date(0),
				nextRunAt: null,
				mark: null,
			};
			return {
				acquire: async () => (h.release.heldBy ? null : lease),
				renew: async () => lease,
				release: async () => undefined,
				read: async () => ({ ...lease, holder: h.release.heldBy, until: new Date('2026-12-16T05:00:00Z') }),
			};
		}),
		MongoChangeSignalRepository: repository(() => ({
			bump: async (topic: string) => h.release.bumped.push(topic),
		})),
		giftCardLineKeyStep: () => fakeStep('gift-card-line-key', false),
		couponCountsStep: () => fakeStep('coupon-counts', false),
		refundMoneyCheckStep: () => fakeStep('refund-money-check', false),
		invoicedLineKeyStep: () => fakeStep('invoiced-line-key', false),
		orderToInvoiceCheckStep: () => fakeStep('order-to-invoice-check', false),
		openingStockDayStep: ({ move }: { move: boolean }) => {
			h.openingStockMoves.push(move);
			return fakeStep('opening-stock-day', false);
		},
	};
});
/** A release step that does nothing, or fails when `h.failStep` names it. */
function fakeStep(key: string, needed = true) {
	return {
		key,
		label: key,
		cadence: 'every-release',
		needed: async () => ({ needed, reason: 'test' }),
		run: async () => 'ran',
		check: async () => (h.failStep === key ? { ok: false, detail: `${key} broke` } : { ok: true, detail: 'fine' }),
	};
}
vi.mock('@saha-textile/adapters-queue-bullmq', () => ({
	BullMqMediaJobQueue: class {
		close = () => h.queue.close();
	},
}));
vi.mock('@saha-textile/adapters-storage-spaces', () => ({
	SpacesStorageAdapter: class {
		getUrl = (key: string) => `cdn/${key}`;
	},
}));
vi.mock('@saha-textile/core-domain', async (original) => ({
	...(await original<object>()),
	rebuildSearchIndex: (...args: unknown[]) => h.search.rebuild(...args),
	purgeAsset: (...args: unknown[]) => h.purge(...args),
	resolveImage: (input: { getUrl: (key: string) => string }) => {
		input.getUrl('k');
		return h.resolveImage(input);
	},
}));
vi.mock('@nestjs/core', async (original) => ({
	...(await original<object>()),
	NestFactory: {
		create: (...args: unknown[]) => h.nest.create(...args),
		createApplicationContext: (...args: unknown[]) => h.nest.context(...args),
	},
}));
vi.mock('node:fs/promises', () => ({
	readFile: (...args: unknown[]) => h.files.read(...args),
	writeFile: (...args: unknown[]) => h.files.write(...args),
	mkdir: (...args: unknown[]) => h.files.mkdir(...args),
}));
vi.mock('prettier', () => ({
	resolveConfig: async () => ({}),
	format: (...args: unknown[]) => h.format(...args),
}));
vi.mock('sharp', () => ({ default: () => ({ metadata: () => h.sharp.metadata() }) }));
vi.mock('../src/app.module', () => ({ AppModule: { forRoot: () => 'module' } }));
vi.mock('../src/config/app-config', () => ({ APP_CONFIG: Symbol('AppConfig'), loadConfig: () => h.config }));
vi.mock('../src/config/boot-failure', () => ({
	exitOnDeploymentConfigError: (error: unknown) => h.boot.failed.push(error),
}));
vi.mock('../src/bootstrap', () => ({ createApp: (...args: unknown[]) => h.createApp(...args) }));
vi.mock('../src/worker/media-worker', () => ({
	composeMediaWorker: (...args: unknown[]) => h.worker.compose(...args),
	WORKER_DRAIN_MS: 75_000,
}));
vi.mock('../src/worker/worker-health', () => ({
	WORKER_HEALTH_PORT: 4001,
	startWorkerHealth: (...args: unknown[]) => h.worker.health?.(...args),
}));
vi.mock('../src/search/meilisearch-search', () => ({
	noProductsLoaded: async () => [],
	MeilisearchSearch: class {
		constructor(_host: string, _key: string, categories: () => Promise<unknown[]>) {
			h.search.categories = vi.fn(categories);
		}
		readonly index = 'products_v1';
		readonly copies = [{ name: 'http://search' }];
		readonly copyNames = ['http://search'];
		updateSynonyms = async () => undefined;
		buildState = async () => {
			if (h.search.down === 'other') throw new Error('engine said no');
			if (h.search.down) throw new SearchUnavailableError('Search is unavailable');
			return h.search.state ?? 'missing';
		};
		copyStates = async () => ({ 'http://search': h.search.down ? 'down' : (h.search.state ?? 'missing') });
		whyNotBuilt = async () => ['no build record'];
		applyCurrentSettings = async () => {
			h.search.settings?.();
			return this.copyNames;
		};
		rebuildCopies = async (pages: AsyncIterable<unknown[]>, copies: string[]) => {
			const entries: unknown[] = [];
			for await (const page of pages) entries.push(...page);
			await h.search.rebuild(entries);
			return copies;
		};
		buildRecord = async () => h.search.record ?? null;
		recordCatchUp = async (at: Date) => h.search.caughtUp?.(at);
		applyChanges = async () => undefined;
		async *indexedIds() {
			yield ['p1', 'zombie'];
		}
		indexedAmong = async (ids: string[]) => ids.filter((id) => id === 'p1');
	},
}));
vi.mock('../src/openapi', () => ({ createOpenApiDocument: (...args: unknown[]) => h.openapi(...args) }));
vi.mock('../src/insights/postal-places-release', () => ({
	postalPlacesReleaseStep: () => fakeStep('postal-places', false),
}));
// RI: the law rule sets step, which says which release it records installs against.
vi.mock('../src/accounts-templates/template-installs-release', () => ({
	releaseIdOf: (argv: string[]) => (argv.includes('--release') ? argv[argv.indexOf('--release') + 1] : 'local-test'),
	templateInstallsReleaseStep: (release: string) => ({
		...fakeStep('accounts-templates', false),
		needed: async () => ({ needed: false, reason: `release ${release}` }),
	}),
}));
vi.mock('../src/infra/argon2-jwt.auth', () => ({
	Argon2JwtAuth: class {
		hashPassword = async (value: string) => `hash:${value}`;
	},
}));
vi.mock('../src/auth/auth.service', () => ({ AuthService: class {} }));
vi.mock('../src/auth/admin-invite.service', () => ({
	AdminInviteService: class {
		constructor(...parts: unknown[]) {
			this.notifications = parts[5] as typeof this.notifications;
		}
		notifications: {
			send: (message: unknown) => Promise<unknown>;
			isChannelEnabled: () => Promise<boolean>;
		};
		async create(input: { request: { email: string; roleId: string }; invitedByUserId: string }) {
			h.invite.asked = { roleId: input.request.roleId, by: input.invitedByUserId };
			await this.notifications.isChannelEnabled();
			if (h.invite.deliver) await this.notifications.send({ variables: { token: 'tok_1' } });
			return { emailNormalized: input.request.email, staffId: null, expiresAt: 'soon' };
		}
	},
}));
vi.mock('../src/media/media.service', () => ({
	MediaService: class {
		constructor(...parts: unknown[]) {
			h.media.audit = parts[4] as never;
			return h.media;
		}
	},
}));
vi.mock('../src/first-admin', () => ({
	FirstAdminAlreadyExistsError: class extends Error {},
	bootstrapFirstAdmin: (...args: unknown[]) => h.firstAdmin(...args),
}));

const scripts = {
	main: () => import('../src/main.js'),
	worker: () => import('../src/worker.js'),
	rebuild: () => import('../src/rebuild-search-index.js'),
	releaseSteps: () => import('../src/release-steps.js'),
	firstRun: () => import('../src/first-run-setup.js'),
	openapi: () => import('../src/generate-openapi.js'),
	firstAdmin: () => import('../src/create-first-admin.js'),
	reset: () => import('../src/reset-local-customer.js'),
	invite: () => import('../src/invite-local-admin.js'),
	credentials: () => import('../src/set-local-test-credentials.js'),
	accounts: () => import('../src/seed-local-auth-accounts.js'),
	photos: () => import('../src/seed-local-catalog-photos.js'),
};

const heldArgv = process.argv;
let out = '';
let err = '';

const flush = async () => {
	for (let i = 0; i < 6; i += 1) await new Promise((done) => setImmediate(done));
};

const run = async (script: keyof typeof scripts, argv: string[] = [], env: Record<string, string | undefined> = {}) => {
	vi.resetModules();
	process.argv = ['node', script, ...argv];
	for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value as string);
	await scripts[script]();
	await flush();
	return { out, err, code: process.exitCode };
};

beforeEach(() => {
	out = '';
	err = '';
	vi.spyOn(process.stdout, 'write').mockImplementation(((text: string) => ((out += text), true)) as never);
	vi.spyOn(process.stderr, 'write').mockImplementation(((text: string) => ((err += text), true)) as never);
	vi.stubEnv('NODE_ENV', 'development');
	vi.stubEnv('MONGODB_HOST', '127.0.0.1');
	vi.stubEnv('MONGODB_DB_NAME', 'shop_local');
	h.mongo.connect = vi.fn(async () => undefined);
	h.mongo.disconnect = vi.fn(async () => undefined);
	h.queue.close = vi.fn(async () => undefined);
	h.config = { locales: ['en', 'bn'] };
});

afterEach(() => {
	process.argv = heldArgv;
	process.exitCode = undefined;
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
});

// Each run loads a whole script; the first load is slow on a busy machine.
vi.setConfig({ testTimeout: 60_000 });

describe('local-only refusals', () => {
	const tools = [
		['reset', 'reset-local-customer failed'],
		['invite', 'invite-local-admin failed'],
		['credentials', 'set-local-test-credentials failed'],
		['accounts', 'seed-local-auth-accounts failed'],
	] as const;

	it.each(tools)('%s needs the local flag', async (script, prefix) => {
		const result = await run(script);
		expect(result.err).toContain(`${prefix}: Refused: pass --i-am-local`);
		expect(result.code).toBe(1);
		expect(h.mongo.connect).not.toHaveBeenCalled();
	});

	it.each(tools)('%s refuses production', async (script) => {
		const result = await run(script, ['--i-am-local'], { NODE_ENV: 'production' });
		expect(result.err).toContain('Refused: NODE_ENV=production.');
	});

	it.each(tools)('%s refuses a remote database', async (script) => {
		const result = await run(script, ['--i-am-local'], { MONGODB_HOST: 'Db.Example.Test' });
		expect(result.err).toContain('Refused: MONGODB_HOST=db.example.test is not a loopback host.');
	});

	it.each(tools)('%s treats an unset host as local', async (script) => {
		const result = await run(script, ['--i-am-local'], { MONGODB_HOST: '' });
		expect(result.err).not.toContain('loopback');
	});
});

describe('main', () => {
	const listen = () => {
		const app = { listen: vi.fn(async () => undefined) };
		h.createApp = vi.fn(async () => app);
		return app;
	};
	const logged = async () => {
		const { Logger } = await import('@nestjs/common');
		return {
			log: vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined),
			warn: vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined),
		};
	};

	it('listens, announcing a local run with a label', async () => {
		const app = listen();
		const { log } = await logged();
		h.config = { port: 3000, nodeEnv: 'development', deployEnv: 'local', otp: {} };
		await run('main');
		expect(app.listen).toHaveBeenCalledWith({ port: 3000, host: '0.0.0.0' });
		// Only the long-running API runs timed jobs and follows change signals.
		expect(h.createApp).toHaveBeenCalledWith(h.config, { background: true });
		expect(log).toHaveBeenCalledWith('Non-strict environment (NODE_ENV=development, DEPLOY_ENV=local).');
	});

	it('announces a local run with no label, and warns about a fixed code', async () => {
		listen();
		const { log, warn } = await logged();
		h.config = { port: 3000, nodeEnv: 'test', otp: { localFixedCode: '123456' } };
		await run('main');
		expect(log).toHaveBeenCalledWith('Non-strict environment (NODE_ENV=test).');
		expect(warn).toHaveBeenCalledOnce();
	});

	it('announces a strict deployment, labelled or by default', async () => {
		listen();
		const { log } = await logged();
		h.config = { port: 3000, nodeEnv: 'production', deployEnv: 'staging', otp: {} };
		await run('main');
		expect(log).toHaveBeenCalledWith('Strict deployment (staging): hardening checks passed.');
		h.config = { port: 3000, nodeEnv: 'production', otp: {} };
		await run('main');
		expect(log).toHaveBeenCalledWith('Strict deployment (production by default): hardening checks passed.');
	});

	it('hands a failed boot to the boot-failure handler', async () => {
		const failure = new Error('boot');
		h.boot.failed.length = 0;
		h.createApp = vi.fn(async () => {
			throw failure;
		});
		await logged();
		h.config = { port: 3000, nodeEnv: 'test', otp: {} };
		await run('main');
		expect(h.boot.failed).toEqual([failure]);
	});
});

describe('worker', () => {
	const begin = async () => {
		const { Logger } = await import('@nestjs/common');
		vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
		const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
		const handlers = new Map<string, () => void>();
		vi.spyOn(process, 'once').mockImplementation(((name: string, handler: () => void) => {
			handlers.set(name, handler);
			return process;
		}) as never);
		const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
		h.worker.close = vi.fn(async () => undefined);
		h.worker.compose = vi.fn(async () => ({ close: h.worker.close, isReady: () => true }));
		h.worker.healthClose = vi.fn(async () => undefined);
		h.worker.health = vi.fn(async () => ({ port: 4001, close: h.worker.healthClose }));
		return { handlers, exit, warn };
	};

	it.each(['SIGTERM', 'SIGINT'])('answers its health, and on %s drains, then stops', async (signal) => {
		const { handlers, exit } = await begin();
		await run('worker');
		expect(h.mongo.connect).toHaveBeenCalledOnce();
		expect(h.worker.health).toHaveBeenCalledWith(expect.objectContaining({ isReady: expect.any(Function) }), 4001);
		handlers.get(signal)?.();
		await flush();
		expect(h.worker.close).toHaveBeenCalledOnce();
		expect(h.worker.healthClose).toHaveBeenCalledOnce();
		expect(h.mongo.disconnect).toHaveBeenCalledOnce();
		expect(exit).toHaveBeenCalledWith(0);
	});

	it('goes on without health answers when another worker on this machine has the port', async () => {
		const { handlers, exit, warn } = await begin();
		h.worker.health = vi.fn().mockRejectedValueOnce(new Error('listen EADDRINUSE')).mockRejectedValueOnce('taken');
		await run('worker');
		expect(warn).toHaveBeenCalledWith('Health answers off: port 4001 not free (listen EADDRINUSE)');
		handlers.get('SIGTERM')?.();
		await flush();
		expect(h.worker.close).toHaveBeenCalledOnce();
		expect(exit).toHaveBeenCalledWith(0);
		await run('worker');
		expect(warn).toHaveBeenLastCalledWith('Health answers off: port 4001 not free (taken)');
	});
});

describe('rebuild-search-index', () => {
	beforeEach(() => {
		h.config = { search: { host: 'http://search', apiKey: 'k' }, locales: ['en', 'bn'] };
		h.search.rebuild = vi.fn(async (products: unknown[]) => products.length);
		h.search.state = undefined;
		h.search.settings = vi.fn();
		h.variants = { listForProducts: vi.fn(async () => [{ productId: undefined }]) };
	});

	it('as a release step, skips the build when this search version is already built', async () => {
		h.search.state = 'ready';
		h.products.listAfter = vi.fn();
		const result = await run('rebuild', ['--release']);
		expect(result.out).toContain('products_v1 is already built');
		expect(h.search.settings).toHaveBeenCalledOnce();
		expect(h.products.listAfter).not.toHaveBeenCalled();
		expect(h.search.rebuild).not.toHaveBeenCalled();
	});

	it('as a release step, builds a search version that is missing', async () => {
		h.products.listAfter = vi.fn(async () => []);
		const result = await run('rebuild', ['--release']);
		expect(result.out).toContain('into products_v1;');
		expect(h.search.built).toBe(1);
		expect(h.search.rebuild).toHaveBeenCalledOnce();
		expect(h.search.settings).not.toHaveBeenCalled();
	});

	it('rebuilds by hand even when the version is built', async () => {
		h.search.state = 'ready';
		h.products.listAfter = vi.fn(async () => []);
		await run('rebuild');
		expect(h.search.rebuild).toHaveBeenCalledOnce();
	});

	it('reads the products page after page, each from the last id of the one before, until none is left', async () => {
		h.products.listAfter = vi
			.fn()
			.mockResolvedValueOnce([{ id: 'p1', status: 'live', categoryIds: ['cat_1', 'gone'], optionGroups: [] }])
			.mockResolvedValueOnce([
				{ id: 'p2', status: 'live', categoryIds: [], optionGroups: [] },
				{ id: 'p3', status: 'draft', categoryIds: [], optionGroups: [] },
			])
			.mockResolvedValueOnce([{ id: 'p4', status: 'live', showOnShop: false, categoryIds: [], optionGroups: [] }])
			.mockResolvedValueOnce([]);
		const result = await run('rebuild');
		expect(h.products.listAfter?.mock.calls).toEqual([
			['', 200],
			['p1', 200],
			['p3', 200],
			['p4', 200],
		]);
		expect(result.out).toContain(
			'Indexed 2 live products of 4 into products_v1; replayed 0 changes saved meanwhile.',
		);
		expect(h.search.rebuild.mock.calls[0]?.[0]).toMatchObject([{ categoryNames: ['Sarees', 'শাড়ি'] }, {}]);
		await expect(h.search.categories?.()).resolves.toEqual([]);
		expect(h.mongo.disconnect).toHaveBeenCalledOnce();
	});

	it.each([
		[new Error('down'), 'down'],
		['text', 'text'],
	])('reports a failure', async (failure, text) => {
		h.products.listAfter = vi.fn().mockRejectedValue(failure);
		const result = await run('rebuild');
		expect(result.err).toBe(`${text}\n`);
		expect(result.code).toBe(1);
		expect(h.mongo.disconnect).toHaveBeenCalledOnce();
	});
});

describe('release-steps', () => {
	beforeEach(() => {
		h.config = { search: { host: 'http://search', apiKey: 'k' }, locales: ['en', 'bn'] };
		h.search.rebuild = vi.fn(async (products: unknown[]) => products.length);
		h.search.state = 'ready';
		h.search.settings = vi.fn();
		h.search.down = false;
		h.search.built = null;
		h.search.record = null;
		h.failStep = undefined;
	});

	it('runs every step in order and says what happened', async () => {
		h.release = { bumped: [] };
		const result = await run('releaseSteps');
		// Under the release lease: migrations are claimed with its token, and the release topic is raised at the end.
		expect(h.release.claimant?.()).toEqual({
			holder: expect.stringMatching(/^release-steps:/),
			token: 'tok-release',
		});
		expect(h.release.bumped).toEqual(['release']);
		expect(result.out).toContain('▶ system-roles: test');
		expect(result.out).toContain('– database-indexes: test; fine');
		expect(result.out).toContain('✓ Search index: products_v1 is built and answering');
		expect(result.out).toContain('search version 1 unchanged: settings and search words only');
		expect(result.out).toContain('– gift-card-line-key: test; fine');
		expect(result.out).toContain('– coupon-counts: test; fine');
		expect(result.out).toContain('– accounts-templates: release local-test; fine');
		expect(result.out).toContain('Release steps done: 2 ran, 9 had nothing to do.');
		expect(h.mongo.disconnect).toHaveBeenCalledOnce();
	});

	it('records the law rule sets it installs against the release the deploy names (RI)', async () => {
		const result = await run('releaseSteps', ['--release', '20261212-090000-abcdef12']);
		expect(result.out).toContain('– accounts-templates: release 20261212-090000-abcdef12; fine');
	});

	it("adds the order globe's postal places only when the deploy asks for them", async () => {
		expect((await run('releaseSteps')).out).not.toContain('postal-places');
		const result = await run('releaseSteps', ['--postal-places']);
		expect(result.out).toContain('– postal-places: test; fine');
		expect(result.out).toContain('Release steps done: 2 ran, 10 had nothing to do.');
	});

	it('moves saved opening stock to its day only when a person asks for it', async () => {
		h.openingStockMoves = [];
		expect((await run('releaseSteps')).out).toContain('– opening-stock-day: test; fine');
		await run('releaseSteps', ['--opening-stock-day']);
		expect(h.openingStockMoves).toEqual([false, true]);
	});

	it('prints JSON events for the console, and can leave search out', async () => {
		const result = await run('releaseSteps', ['--json', '--without-search']);
		const events = result.out
			.trim()
			.split('\n')
			.map((line) => JSON.parse(line) as { type: string; step: string });
		expect(events.every((event) => event.type === 'release-step')).toBe(true);
		expect(events.some((event) => event.step === 'search-index')).toBe(false);
		expect(result.out).not.toContain('Release steps done');
	});

	it('stops at a failed step and exits 1', async () => {
		h.failStep = 'system-roles';
		const result = await run('releaseSteps');
		expect(result.out).toContain('✗ system-roles: system-roles broke');
		expect(result.out).not.toContain('database-indexes');
		expect(result.err).toBe('Release step "system-roles" failed: system-roles broke\n');
		expect(result.code).toBe(1);
	});

	it('stops before any step while another runner holds the release lease (S-07)', async () => {
		h.release = { bumped: [], heldBy: 'release-steps:server-b:41:abcd1234' };
		const result = await run('releaseSteps');
		expect(result.err).toBe(
			'Another release-steps run holds the release lock (release-steps:server-b:41:abcd1234, until 2026-12-16T05:00:00.000Z). Nothing was changed; run again once it has finished.\n',
		);
		expect(result.out).not.toContain('system-roles');
		expect(h.release.bumped).toEqual([]);
		expect(result.code).toBe(1);
		h.release = { bumped: [] };
	});

	it('reports a connection failure of any kind', async () => {
		h.mongo.connect = vi.fn(async () => Promise.reject('no database'));
		const result = await run('releaseSteps');
		expect(result.err).toBe('no database\n');
		expect(result.code).toBe(1);
	});

	it('goes ahead without search when the search version is unchanged', async () => {
		h.search.down = true;
		h.search.built = 1;
		const result = await run('releaseSteps');
		expect(result.out).toContain('search is unavailable; search version 1 is unchanged, so the release goes ahead');
		expect(result.out).toContain('skipped while search is down');
		expect(result.code).toBeFalsy();
	});

	it('stops on an unexpected search error', async () => {
		h.search.down = 'other';
		const result = await run('releaseSteps');
		expect(result.err).toContain('engine said no');
		expect(result.code).toBe(1);
	});

	it('stops when search is down and the release needs a new search version', async () => {
		h.search.down = true;
		h.search.built = null;
		const result = await run('releaseSteps');
		expect(result.err).toContain('this release needs search version 1 built first');
		expect(result.code).toBe(1);
	});

	it('replays changes saved during a build, from the build record', async () => {
		h.search.state = 'missing';
		h.search.record = { startedAt: '2026-11-10T00:00:00.000Z', caughtUpAt: null };
		h.search.changes = [{ productId: 'p1', changedAt: new Date() }];
		h.search.caughtUp = vi.fn();
		h.products.listAfter = vi.fn(async () => []);
		h.products.findById = vi.fn(async () => null);
		const result = await run('rebuild', ['--release']);
		expect(result.out).toContain('replayed 1 changes saved meanwhile');
		expect(h.search.caughtUp).toHaveBeenCalledOnce();
	});

	it('builds a new search version and fails when it is not recorded', async () => {
		h.search.state = 'missing';
		h.products.listAfter = vi.fn(async () => []);
		const result = await run('releaseSteps');
		expect(result.out).toContain('search version 1 is new: full build of products_v1');
		expect(result.err).toContain('products_v1 was not recorded as built: no build record');
		expect(result.code).toBe(1);
	});
});

describe('search queue pass and nightly check', () => {
	beforeEach(() => {
		h.config = { search: { host: 'http://search', apiKey: 'k' }, locales: ['en', 'bn'] };
		h.search.record = null;
	});

	it('sends waiting changes, compares the index with the database, and skips a catch-up with no record', async () => {
		vi.resetModules();
		const release = await import('../src/search/search-release.js');
		const search = release.releaseSearch();
		h.search.changes = [{ productId: 'p1', changedAt: new Date() }];
		h.products.findById = vi.fn(async () => ({ id: 'p1', status: 'live', categoryIds: [], optionGroups: [] }));
		h.variants = { listForProducts: vi.fn(async () => []) };
		await expect(release.drainSearchQueue(search)).resolves.toEqual({
			indexed: 1,
			removed: 0,
			failed: 0,
			rebuilt: [],
		});
		const live = ['p1', 'p2'].map((id) => ({ id, status: 'live' }));
		h.products.listStandings = vi.fn(async (which: { ids?: string[]; after?: string }) =>
			live.filter((row) => which.ids?.includes(row.id) ?? row.id > (which.after ?? '')),
		);
		await expect(release.nightlySearchCheck(search)).resolves.toMatchObject({
			live: 2,
			indexed: 2,
			missing: 1,
			extra: 1,
		});
		await expect(release.catchUpSearch(search)).resolves.toBe(0);
	});
});

describe('first-run-setup', () => {
	it('sets up the database and always disconnects', async () => {
		h.firstRun = vi.fn(async () => ({ currencies: 2, templates: 3 }));
		const result = await run('firstRun');
		expect(result.out).toContain('added 2 currencies and 3 templates');
		expect(h.mongo.disconnect).toHaveBeenCalled();
	});

	it('reports a failure with exit code 1', async () => {
		h.firstRun = vi.fn(async () => {
			throw new Error('no database');
		});
		const result = await run('firstRun');
		expect(result.err).toContain('no database');
		expect(result.code).toBe(1);
		expect(h.mongo.disconnect).toHaveBeenCalled();
	});

	it('reports something thrown that is not an Error', async () => {
		h.firstRun = vi.fn(async () => {
			throw 'text';
		});
		const result = await run('firstRun');
		expect(result.err).toContain('text');
	});
});

describe('generate-openapi', () => {
	const app = () => ({ init: vi.fn(async () => undefined), close: vi.fn(async () => undefined) });

	beforeEach(() => {
		h.openapi = vi.fn(() => ({ openapi: '3' }));
		h.files.mkdir = vi.fn(async () => undefined);
		h.files.write = vi.fn(async () => undefined);
	});

	it('writes to the default path', async () => {
		const parts = app();
		h.nest.create = vi.fn(async () => parts);
		const result = await run('openapi');
		expect(h.openapi).toHaveBeenCalledWith(parts, undefined);
		expect(String(h.files.write.mock.calls[0]?.[0])).toMatch(/dist\/openapi\.json$/);
		expect(result.out).toContain('Generated the OpenAPI document');
		expect(parts.close).toHaveBeenCalledOnce();
	});

	it('takes an output path and a server', async () => {
		h.nest.create = vi.fn(async () => app());
		await run('openapi', ['--output', '/tmp/x.json', '--server', 'https://api.example.test']);
		expect(h.files.write.mock.calls[0]?.[0]).toBe('/tmp/x.json');
		expect(h.openapi.mock.calls[0]?.[1]).toBe('https://api.example.test');
	});
});

describe('create-first-admin', () => {
	const context = () => ({ init: vi.fn(async () => undefined), close: vi.fn(async () => undefined) });

	it.each([[[]], [['--email', 'not-an-address']]])('needs an address %#', async (argv) => {
		const result = await run('firstAdmin', argv);
		expect(result.err).toContain('Usage: bootstrap:first-admin');
		expect(result.code).toBe(1);
	});

	it('prints the credential once', async () => {
		const app = context();
		h.nest.context = vi.fn(async () => app);
		h.firstAdmin = vi.fn(async () => ({ email: 'a@b.co', password: 'pw', roleKey: 'administrator' }));
		const result = await run('firstAdmin', ['--email', 'a@b.co']);
		expect(result.out).toContain('password: pw');
		expect(app.close).toHaveBeenCalledOnce();
	});

	it('says plainly when one already exists', async () => {
		h.nest.context = vi.fn(async () => context());
		h.firstAdmin = vi.fn(async () => {
			const { FirstAdminAlreadyExistsError } = await import('../src/first-admin.js');
			throw new FirstAdminAlreadyExistsError('already');
		});
		const result = await run('firstAdmin', ['--email', 'a@b.co']);
		expect(result.err).toContain('Refused: already');
		expect(result.code).toBe(1);
	});

	it.each([
		[new Error('down'), 'down'],
		['text', 'text'],
	])('reports any other failure', async (failure, text) => {
		h.nest.context = vi.fn(async () => context());
		h.firstAdmin = vi.fn(async () => {
			throw failure;
		});
		const result = await run('firstAdmin', ['--email', 'a@b.co']);
		expect(result.err).toContain(`first-admin bootstrap failed: ${text}`);
	});
});

describe('reset-local-customer', () => {
	beforeEach(() => {
		h.customers.findByEmail = vi.fn(async () => ({ id: 'c1' }));
		h.customers.findByPhone = vi.fn(async () => ({ id: 'c2' }));
		h.customers.setStatus = vi.fn(async () => undefined);
		h.identities.listForSubject = vi.fn(async () => []);
		h.identities.unlink = vi.fn(async () => true);
	});

	it('needs an address, ignoring a flag with no value', async () => {
		const result = await run('reset', ['--i-am-local', '--email']);
		expect(result.err).toContain('Usage: reset:local-customer');
		expect(result.code).toBe(1);
		expect(h.mongo.connect).not.toHaveBeenCalled();
	});

	it('resets matches and unlinks their providers', async () => {
		h.identities.listForSubject = vi.fn(async (_type: string, id: string) =>
			id === 'c1' ? [{ provider: 'google' }] : [],
		);
		const result = await run('reset', ['--i-am-local', '--email', ' A@B.CO ', '--phone', ' +91 ']);
		expect(h.customers.findByEmail).toHaveBeenCalledWith('a@b.co');
		expect(h.customers.findByPhone).toHaveBeenCalledWith('+91');
		expect(h.identities.unlink).toHaveBeenCalledWith('customer', 'c1', 'google');
		expect(result.out).toContain('unlinked: google');
		expect(result.out).toContain('unlinked: none');
		expect(h.customers.setStatus).toHaveBeenCalledTimes(2);
	});

	it('says when nothing matched', async () => {
		h.customers.findByEmail = vi.fn(async () => null);
		h.customers.findByPhone = vi.fn(async () => null);
		const result = await run('reset', ['--i-am-local', '--email', 'a@b.co', '--phone', '+91']);
		expect(result.out).toContain('No live customer matched');
		expect(h.mongo.disconnect).toHaveBeenCalledOnce();
	});

	it('reports a failure given as text', async () => {
		h.customers.findByEmail = vi.fn(async () => {
			throw 'text';
		});
		const result = await run('reset', ['--i-am-local', '--email', 'a@b.co']);
		expect(result.err).toContain('reset-local-customer failed: text');
	});
});

describe('invite-local-admin', () => {
	beforeEach(() => {
		h.invite.deliver = true;
		delete h.invite.roles;
		// Sent in the name of an active Administrator of this database.
		h.adminAuth.activeAmong = vi.fn(async (ids: string[]) => ids);
	});

	it('needs a local database name', async () => {
		const named = await run('invite', ['--i-am-local'], { MONGODB_DB_NAME: 'shop' });
		expect(named.err).toContain('MONGODB_DB_NAME must end in _local');
		err = '';
		const unset = await run('invite', ['--i-am-local'], { MONGODB_DB_NAME: undefined });
		expect(unset.err).toContain('MONGODB_DB_NAME must end in _local');
	});

	it.each([[[]], [['--email', 'nope']]])('needs an address %#', async (argv) => {
		const result = await run('invite', ['--i-am-local', ...argv]);
		expect(result.err).toContain('Refused: --email is required.');
	});

	it('prints the link, by default on the local admin host', async () => {
		const result = await run('invite', ['--i-am-local', '--email', 'a@b.co']);
		expect(result.out).toContain('https://localhost:4300/auth/accept-invite?token=tok_1');
		expect(result.out).toContain('role:    Staff');
		expect(h.invite.asked).toEqual({ roleId: 'role_staff', by: 'adm_owner' });
		expect(h.mongo.disconnect).toHaveBeenCalledOnce();
	});

	it('takes a role and a host', async () => {
		const result = await run('invite', [
			'--i-am-local',
			'--email',
			'a@b.co',
			'--role',
			'admin',
			'--admin-url',
			'https://admin.example.test',
		]);
		expect(result.out).toContain('https://admin.example.test/auth/accept-invite');
		expect(result.out).toContain('role:    Administrator');
		const keyed = await run('invite', ['--i-am-local', '--email', 'a@b.co', '--role-key', 'store-manager']);
		expect(keyed.out).toContain('role:    Store manager');
		expect(h.invite.asked).toEqual({ roleId: 'role_manager', by: 'adm_owner' });
	});

	it('refuses a role this database does not have, and a database with no active Administrator', async () => {
		const unknown = await run('invite', ['--i-am-local', '--email', 'a@b.co', '--role-key', 'owner']);
		expect(unknown.err).toContain('Refused: no role "owner" in this database');
		h.adminAuth.activeAmong = vi.fn(async () => []);
		const alone = await run('invite', ['--i-am-local', '--email', 'a@b.co']);
		expect(alone.err).toContain('no active Administrator to send it as');
	});

	it('names the level when the release steps have not made its role, and sends nothing with no Administrator role', async () => {
		h.invite.roles = [];
		const bare = await run('invite', ['--i-am-local', '--email', 'a@b.co']);
		expect(bare.err).toContain('Refused: no role "staff" in this database (run the release steps).');
		h.invite.roles = ['store-manager'];
		const alone = await run('invite', ['--i-am-local', '--email', 'a@b.co', '--role-key', 'store-manager']);
		expect(alone.err).toContain('no active Administrator to send it as');
		expect(h.adminAuth.activeAmong).toHaveBeenLastCalledWith([]);
	});

	it('notices a token that never arrived', async () => {
		h.invite.deliver = false;
		const result = await run('invite', ['--i-am-local', '--email', 'a@b.co']);
		expect(result.err).toContain('no token was captured');
	});

	it('reports a failure given as text', async () => {
		h.mongo.connect = vi.fn(async () => {
			throw 'text';
		});
		const result = await run('invite', ['--i-am-local', '--email', 'a@b.co']);
		expect(result.err).toContain('invite-local-admin failed: text');
	});
});

describe('set-local-test-credentials', () => {
	const strong = 'correct-horse-battery-staple-9';
	const base = ['--i-am-local', '--email', ' A@B.CO '];

	beforeEach(() => {
		Object.assign(h.adminAuth, {
			findAuthStateByIdentifier: vi.fn(async () => ({ id: 'adm_1', status: 'active' }) as unknown),
			setPasswordHash: vi.fn(async () => undefined),
			bumpTokenVersion: vi.fn(async () => 1),
			setStatus: vi.fn(async () => undefined),
			setPinHash: vi.fn(async () => undefined),
		});
		Object.assign(h.customerAuth, {
			findAuthStateByEmail: vi.fn(async () => ({ id: 'cus_1', status: 'active' }) as unknown),
			setPasswordHash: vi.fn(async () => undefined),
			bumpTokenVersion: vi.fn(async () => 1),
			setStatus: vi.fn(async () => undefined),
		});
	});

	it('needs a known audience', async () => {
		const result = await run('credentials', ['--i-am-local', '--audience', 'other']);
		expect(result.err).toContain('Usage: set:local-credentials');
		expect(result.code).toBe(1);
	});

	it.each([[[]], [['--email', 'nope']]])('needs an address %#', async (argv) => {
		const result = await run('credentials', ['--i-am-local', '--audience', 'admin', ...argv]);
		expect(result.err).toContain('Refused: --email is required.');
	});

	it('refuses a weak password', async () => {
		const result = await run('credentials', [...base, '--audience', 'admin', '--password', 'short']);
		expect(result.err).toContain('Refused: password policy');
		expect(h.mongo.connect).not.toHaveBeenCalled();
	});

	it('refuses a badly formed PIN', async () => {
		const result = await run('credentials', [...base, '--audience', 'admin', '--pin', '12']);
		expect(result.err).toContain('PIN must be exactly 6 digits.');
	});

	it('refuses a PIN for a customer', async () => {
		const result = await run('credentials', [...base, '--audience', 'storefront', '--pin', '482916']);
		expect(result.err).toContain('--pin is only valid for --audience admin');
	});

	it('refuses an unknown operator', async () => {
		h.adminAuth.findAuthStateByIdentifier = vi.fn(async () => null);
		const result = await run('credentials', [...base, '--audience', 'admin']);
		expect(result.err).toContain('Refused: no admin user for a@b.co.');
		expect(h.mongo.disconnect).toHaveBeenCalledOnce();
	});

	it('rotates an operator with a generated password', async () => {
		const result = await run('credentials', [...base, '--audience', 'admin']);
		expect(h.adminAuth.setPasswordHash).toHaveBeenCalledOnce();
		expect(h.adminAuth.setStatus).not.toHaveBeenCalled();
		expect(h.adminAuth.setPinHash).not.toHaveBeenCalled();
		expect(result.out).toContain('password: local-');
		expect(result.out).not.toContain('pin:');
	});

	it('rotates a locked operator with a PIN', async () => {
		h.adminAuth.findAuthStateByIdentifier = vi.fn(async () => ({ id: 'adm_1', status: 'locked' }));
		const result = await run('credentials', [
			...base,
			'--audience',
			'admin',
			'--password',
			strong,
			'--pin',
			'482916',
		]);
		expect(h.adminAuth.setStatus).toHaveBeenCalledWith('adm_1', 'active');
		expect(h.adminAuth.setPinHash).toHaveBeenCalledWith('adm_1', 'hash:482916');
		expect(result.out).toContain('pin:      482916');
	});

	it('refuses an unknown customer', async () => {
		h.customerAuth.findAuthStateByEmail = vi.fn(async () => null);
		const result = await run('credentials', [...base, '--audience', 'storefront']);
		expect(result.err).toContain('Refused: no customer for a@b.co.');
	});

	it('rotates a customer, activating one that was not', async () => {
		const active = await run('credentials', [...base, '--audience', 'storefront']);
		expect(active.out).toContain('Local customer credentials rotated');
		expect(h.customerAuth.setStatus).not.toHaveBeenCalled();
		h.customerAuth.findAuthStateByEmail = vi.fn(async () => ({ id: 'cus_1', status: 'pending' }));
		await run('credentials', [...base, '--audience', 'storefront']);
		expect(h.customerAuth.setStatus).toHaveBeenCalledWith('cus_1', 'active');
	});

	it('reports a failure given as text', async () => {
		h.mongo.connect = vi.fn(async () => {
			throw 'text';
		});
		const result = await run('credentials', [...base, '--audience', 'admin']);
		expect(result.err).toContain('set-local-test-credentials failed: text');
	});
});

describe('seed-local-auth-accounts', () => {
	const context = () => {
		const tokens = {
			hashPassword: vi.fn(async () => 'hashed'),
			findByEmail: vi.fn(async () => null as unknown),
			setStatus: vi.fn(async () => undefined),
			create: vi.fn(async (row: unknown) => row),
			setPasswordHash: vi.fn(async () => undefined),
			findByProviderSubject: vi.fn(async () => null as unknown),
			unlink: vi.fn(async () => true),
		};
		const app = {
			init: vi.fn(async () => undefined),
			get: vi.fn(() => tokens),
			close: vi.fn(async () => undefined),
		};
		h.nest.context = vi.fn(async () => app);
		return { app, tokens };
	};

	it('creates every shape of account', async () => {
		const { app, tokens } = context();
		const result = await run('accounts', ['--i-am-local']);
		expect(tokens.create).toHaveBeenCalledTimes(7);
		expect(tokens.setStatus).toHaveBeenCalledTimes(2);
		const rows = tokens.create.mock.calls.map((call) => call[0] as { addresses: unknown[]; identities: unknown[] });
		expect(rows.map((row) => row.addresses.length)).toEqual([1, 0, 0, 0, 2, 0, 0]);
		expect(rows.map((row) => row.identities.length)).toEqual([0, 1, 1, 2, 2, 0, 0]);
		expect(result.out).toContain('password + google + facebook');
		expect(app.close).toHaveBeenCalledOnce();
	});

	it('retires earlier rows and releases held provider subjects', async () => {
		const { tokens } = context();
		tokens.findByEmail.mockResolvedValue({ id: 'old' });
		tokens.findByProviderSubject.mockResolvedValue({
			subjectType: 'customer',
			subjectId: 'old',
			provider: 'google',
		});
		await run('accounts', ['--i-am-local']);
		expect(tokens.setStatus).toHaveBeenCalledWith('old', 'deleted');
		expect(tokens.unlink).toHaveBeenCalledWith('customer', 'old', 'google');
	});

	it('reports a failure given as text', async () => {
		const { app } = context();
		app.init.mockRejectedValue('text');
		const result = await run('accounts', ['--i-am-local']);
		expect(result.err).toContain('seed-local-auth-accounts failed: text');
		expect(app.close).toHaveBeenCalledOnce();
	});
});

describe('seed-local-catalog-photos', () => {
	const spaces = { key: 'k', secret: 's', bucket: 'b', region: 'r', endpoint: 'e', cdnUrl: 'c' };
	const demo = () =>
		JSON.stringify({
			count: 1,
			data: [
				{
					id: 1,
					slug: 'a',
					product_thumbnail: { original_url: 'x', image: { old: true } },
					product_galleries: [{ original_url: 'y' }, null, [], { other: 1 }],
					variation_image: 'text',
					related: [{ product_id: 2, product_thumbnail: { original_url: 'z' } }],
				},
				{ id: 9, product_thumbnail: { original_url: 'no-slug' } },
			],
		});
	const image = (roles: Record<string, unknown> = {}) => ({
		roles: {
			card: [{ width: 400, url: 'card.jpg' }],
			thumb: [{ width: 200, url: 'small.jpg' }],
			gallery: [{ width: 800, url: 'gallery.jpg' }],
			...roles,
		},
	});
	const written = (name: string) => {
		const call = h.files.write.mock.calls.find((row) => String(row[0]).endsWith(name));
		return JSON.parse(String(call?.[1])) as { data: Array<Record<string, never>> };
	};

	beforeEach(() => {
		h.config = { spaces, redis: {}, locales: ['en', 'bn'] };
		h.files.read = vi.fn(async (path: string) => (String(path).endsWith('.json') ? demo() : Buffer.from('photo')));
		h.files.write = vi.fn(async () => undefined);
		h.format = vi.fn(async (text: string) => text);
		h.sharp.metadata = vi.fn(async () => ({ width: 300, height: 400 }));
		h.purge = vi.fn(async () => undefined);
		h.resolveImage = vi.fn(() => image());
		h.assets.findManyByIds = vi.fn(async () => [{ id: 'med_1' }]);
		Object.assign(h.media, {
			presign: vi.fn(async () => ({ assetId: 'med_1', uploadUrl: 'https://u', headers: {} })),
			finalize: vi.fn(async () => undefined),
			status: vi.fn(async () => ({ state: 'ready' })),
			library: vi.fn(async () => ({
				items: [{ asset: { slug: 'local-catalog-photo-1' } }, { asset: { slug: 'somebody-else' } }],
			})),
		});
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => ({})),
		);
		vi.spyOn(console, 'log').mockImplementation(() => undefined);
		vi.spyOn(console, 'error').mockImplementation(() => undefined);
	});

	afterEach(() => vi.unstubAllGlobals());

	const failure = () => vi.mocked(console.error).mock.calls[0]?.[0] as Error;

	it.each([
		['the local flag', [], {}, 'Pass --i-am-local'],
		['production', ['--i-am-local'], { NODE_ENV: 'production' }, 'NODE_ENV=production'],
		['a remote database', ['--i-am-local'], { MONGODB_HOST: 'db.example.test' }, 'not a loopback host'],
		['a local database name', ['--i-am-local'], { MONGODB_DB_NAME: 'shop' }, 'must end in _local'],
		['any database name', ['--i-am-local'], { MONGODB_DB_NAME: undefined }, 'must end in _local'],
	])('refuses without %s', async (_name, argv, env, text) => {
		await expect(run('photos', argv, env)).rejects.toThrow(text);
	});

	it.each([
		['key', { ...spaces, key: '' }],
		['secret', { ...spaces, secret: '' }],
		['bucket', { ...spaces, bucket: '' }],
	])('needs the Spaces %s', async (_name, value) => {
		h.config = { spaces: value };
		await expect(run('photos', ['--i-am-local'])).rejects.toThrow('Spaces credentials are required');
	});

	it('treats an unset host as local', async () => {
		await run('photos', ['--i-am-local', '--clean'], { MONGODB_HOST: '' });
		expect(h.mongo.connect).toHaveBeenCalledOnce();
	});

	it('needs a photo', async () => {
		await run('photos', ['--i-am-local']);
		expect(failure().message).toContain('Pass at least one photo');
		expect(process.exitCode).toBe(1);
		expect(h.queue.close).toHaveBeenCalledOnce();
	});

	it('cleans only its own assets and restores the placeholder', async () => {
		await run('photos', ['--i-am-local', '--clean']);
		expect(h.purge).toHaveBeenCalledOnce();
		await expect(
			(h.media.audit as unknown as { append: (row: string) => Promise<string> }).append('row'),
		).resolves.toBe('row');
		const product = written('product.json').data[0] as Record<string, { original_url: string; image?: unknown }>;
		expect(product['product_thumbnail']?.original_url).toBe('assets/images/data/product.png');
		expect(product['product_thumbnail']?.image).toBeUndefined();
	});

	it('dresses the data from uploaded assets', async () => {
		await run('photos', ['--i-am-local', '--assets=med_1,med_2']);
		expect(h.files.write).toHaveBeenCalledTimes(6);
		const product = written('product.json').data[0] as Record<
			string,
			{ original_url: string; image?: { roles: object } }
		>;
		expect(product['product_thumbnail']?.original_url).toBe('card.jpg');
		expect(Object.keys(product['product_thumbnail']?.image?.roles ?? {})).toEqual(['card']);
		const gallery = product['product_galleries'] as unknown as Array<{
			image: { roles: Record<string, unknown[]> };
		}>;
		expect(gallery[0]?.image.roles).toEqual({ gallery: [{ width: 800, url: 'gallery.jpg' }], zoom: [] });
		const cart = written('cart.json').data[0] as Record<string, { original_url: string; image?: unknown }>;
		expect(cart['product_thumbnail']?.original_url).toBe('small.jpg');
		expect(cart['product_thumbnail']?.image).toBeUndefined();
		const compare = written('compare.json').data[0] as Record<string, { original_url: string; image?: unknown }>;
		expect(compare['product_thumbnail']?.original_url).toBe('card.jpg');
		expect(compare['product_thumbnail']?.image).toBeUndefined();
	});

	it.each([
		['a missing asset', () => (h.assets.findManyByIds = vi.fn(async () => []))],
		['a missing card', () => (h.resolveImage = vi.fn(() => image({ card: undefined })))],
		['a missing thumb', () => (h.resolveImage = vi.fn(() => image({ thumb: [] })))],
		['no resolved image', () => (h.resolveImage = vi.fn(() => null))],
	])('refuses %s', async (_name, arrange) => {
		arrange();
		await run('photos', ['--i-am-local', '--assets=med_1']);
		expect(failure().message).toContain('missing public card/thumb derivatives');
	});

	it('uploads a photo through the pipeline', async () => {
		await run('photos', ['--i-am-local', 'a.JPG'], { INIT_CWD: '/photos' });
		expect(h.files.read).toHaveBeenCalledWith('/photos/a.JPG');
		expect(h.media.presign).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({ contentType: 'image/jpeg', fileName: 'local-catalog-photo-1.jpg' }),
		);
		expect(fetch).toHaveBeenCalledOnce();
		expect(console.log).toHaveBeenCalledWith('a.JPG → med_1');
	});

	it('uses the working directory without INIT_CWD', async () => {
		await run('photos', ['--i-am-local', 'b.png'], { INIT_CWD: undefined });
		expect(String(h.files.read.mock.calls[0]?.[0])).toBe(`${process.cwd()}/b.png`);
	});

	it('refuses an unsupported type or an unreadable image', async () => {
		await run('photos', ['--i-am-local', 'c.heic']);
		expect(failure().message).toContain('c.heic: convert it to JPEG first');
		vi.mocked(console.error).mockClear();
		h.sharp.metadata = vi.fn(async () => ({ width: 0, height: 10 }));
		await run('photos', ['--i-am-local', 'd.jpeg']);
		expect(failure().message).toContain('d.jpeg: unreadable image');
		vi.mocked(console.error).mockClear();
		h.sharp.metadata = vi.fn(async () => ({ width: 10, height: 0 }));
		await run('photos', ['--i-am-local', 'e.jpeg']);
		expect(failure().message).toContain('e.jpeg: unreadable image');
	});

	it('reports a failed encode', async () => {
		h.media.status = vi.fn(async () => ({ state: 'failed', error: 'bad' }));
		await run('photos', ['--i-am-local', 'a.jpg']);
		expect(failure().message).toContain('a.jpg: processing failed: bad');
	});

	it('gives up on a worker that never finishes', async () => {
		h.media.status = vi.fn(async () => ({ state: 'processing' }));
		vi.spyOn(globalThis, 'setTimeout').mockImplementation(((settle: () => void) => {
			settle();
			return 0;
		}) as never);
		await run('photos', ['--i-am-local', 'a.jpg']);
		expect(h.media.status).toHaveBeenCalledTimes(180);
		expect(failure().message).toContain('worker did not finish');
	});
});
