import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

import { ForbiddenException, HttpException, ServiceUnavailableException } from '@nestjs/common';
import type { SandboxStore } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { AppModule } from '../src/app.module';
import { loadConfig } from '../src/config/app-config';
import { DeploymentConfigError, deploymentHardeningProblems } from '../src/config/deployment-hardening';
import { SandboxConfigError, sandboxModeProblems } from '../src/config/sandbox-mode';
import { EDocGatewayFactory } from '../src/edocs/edoc-gateways';
import { buildNotificationPort } from '../src/infra/notification-factory';
import { SandboxController } from '../src/sandbox/sandbox.controller';
import { SandboxModule } from '../src/sandbox/sandbox.module';
import {
	maskDestination,
	SandboxEInvoiceOutbox,
	SandboxEWayBillOutbox,
	SandboxNotificationOutbox,
} from '../src/sandbox/sandbox-outbox.adapters';
import { nextResetAt, SANDBOX_ROLE_DEFINITIONS } from '../src/sandbox/sandbox-people';
import { RESET_NOW_PAUSE_MS, SandboxService, type SandboxClock } from '../src/sandbox/sandbox.service';
import { hideSecrets, readSnapshotFile, writeSnapshotFile } from '../src/sandbox/sandbox-snapshot-file';

const base = { JWT_ACCESS_SECRET: 'a'.repeat(32), JWT_REFRESH_SECRET: 'b'.repeat(32) };
const sandboxEnv = (overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv =>
	({
		...base,
		SANDBOX_MODE: 'true',
		SANDBOX_SNAPSHOT_FILE: '/srv/sandbox/demo.json.gz',
		MONGODB_DB_NAME: 'saha_textile_sandbox',
		...overrides,
	}) as NodeJS.ProcessEnv;
const problems = (env: NodeJS.ProcessEnv) => {
	try {
		loadConfig(env);
		return [];
	} catch (error) {
		return (error as DeploymentConfigError).problems;
	}
};

describe('sandbox mode at start-up', () => {
	it('is off unless SANDBOX_MODE=true, and then names the saved demo copy', () => {
		expect(loadConfig(base).sandbox).toEqual({ enabled: false });
		expect(sandboxModeProblems(loadConfig(base), base)).toEqual([]);
		expect(loadConfig(sandboxEnv()).sandbox).toEqual({ enabled: true, snapshotFile: '/srv/sandbox/demo.json.gz' });
	});

	it('refuses any database whose name does not end in _sandbox', () => {
		expect(problems(sandboxEnv({ MONGODB_DB_NAME: 'saha_textile_local' }))).toEqual([
			'MONGODB_DB_NAME must end in _sandbox (it is saha_textile_local): the sandbox resets its database.',
		]);
	});

	it.each([
		[{ DEPLOY_ENV: 'production', NODE_ENV: 'production' }, 'SANDBOX_MODE is refused on a production server'],
		[{ SANDBOX_SNAPSHOT_FILE: undefined }, 'SANDBOX_SNAPSHOT_FILE must name the saved demo copy'],
		[{ MSG91_AUTH_KEY: 'live-key' }, 'MSG91_AUTH_KEY must be blank in the sandbox'],
		[{ PAYPAL_ENV: 'live' }, 'PAYPAL_ENV must be sandbox in the sandbox'],
		[{ CCAVENUE_BASE_URL: 'https://secure.ccavenue.com' }, 'CCAVENUE_BASE_URL must be a CCAvenue test host'],
		[{ CCAVENUE_API_URL: 'https://api.ccavenue.com' }, 'CCAVENUE_API_URL must be a CCAvenue test host'],
	])('refuses anything that reaches live data or a live service (%o)', (overrides, problem) => {
		const found = problems(sandboxEnv(overrides));
		expect(found).toHaveLength(1);
		expect(found[0]).toContain(problem);
	});

	it('says it is the sandbox that refuses, and exits like any start-up refusal', () => {
		const error = new SandboxConfigError(['one', 'two']);
		expect(error).toBeInstanceOf(DeploymentConfigError);
		expect(error.name).toBe('SandboxConfigError');
		expect(error.message).toBe('Refusing to start in sandbox mode (SANDBOX_MODE=true):\n  - one\n  - two');
	});

	it('on a server, needs no MSG91 key: its messages go to the outbox', () => {
		const strict = { ...loadConfig(sandboxEnv()), nodeEnv: 'production' as const, deployEnv: 'staging' as const };
		const found = deploymentHardeningProblems({ ...strict, sandbox: { enabled: true } }, {});
		expect(found.some((problem) => problem.includes('MSG91') || problem.includes('NOTIFICATION_PROVIDER'))).toBe(
			false,
		);
		const live = deploymentHardeningProblems({ ...strict, sandbox: { enabled: false } }, {});
		expect(live).toContain('NOTIFICATION_PROVIDER must be msg91: the console provider only logs codes and links.');
	});

	it('adds the sandbox module only in sandbox mode', () => {
		expect(AppModule.forRoot(loadConfig(sandboxEnv())).imports).toContain(SandboxModule);
		expect(AppModule.forRoot(loadConfig(base)).imports).not.toContain(SandboxModule);
		vi.stubEnv('JWT_ACCESS_SECRET', base.JWT_ACCESS_SECRET);
		vi.stubEnv('JWT_REFRESH_SECRET', base.JWT_REFRESH_SECRET);
		vi.stubEnv('SANDBOX_MODE', 'false');
		expect(AppModule.forRoot().imports).not.toContain(SandboxModule);
		vi.unstubAllEnvs();
	});
});

describe('the outbox stand-ins', () => {
	const recorded = () => {
		const store = {
			recordOutbox: vi.fn(async (record: object) => ({
				id: 'sbx_1',
				createdAt: '2026-12-02T00:00:00.000Z',
				...record,
			})),
		};
		return store;
	};

	it('hides most of an address, enough to find your own', () => {
		expect(maskDestination('rahul@example.test')).toBe('ra•••@example.test');
		expect(maskDestination('a@example.test')).toBe('a•••@example.test');
		expect(maskDestination('+919876543210')).toBe('+91•••••3210');
		expect(maskDestination('12345')).toBe('•••');
	});

	it('records a message instead of sending it, and still obeys Settings › Communications', async () => {
		const store = recorded();
		const allows = vi.fn(async (template: string) => template !== 'marketing_offer');
		const outbox = new SandboxNotificationOutbox(store as never, { allows });
		const sent = await outbox.send({
			channel: 'email',
			category: 'transactional',
			templateKey: 'password_reset',
			destination: 'rahul@example.test',
			variables: { token: 'abc' },
		});
		expect(sent).toEqual({ status: 'sent', providerMessageId: 'sandbox_sbx_1', outboxEntryId: 'sbx_1' });
		expect(store.recordOutbox).toHaveBeenCalledWith({
			kind: 'email',
			to: 'ra•••@example.test',
			subject: 'password_reset',
			details: { category: 'transactional', token: 'abc' },
		});
		const off = await outbox.send({
			channel: 'sms',
			category: 'marketing',
			templateKey: 'marketing_offer',
			destination: '+919876543210',
		});
		expect(off.status).toBe('suppressed_use_disabled');
		expect(store.recordOutbox).toHaveBeenCalledTimes(1);
		const bare = new SandboxNotificationOutbox(store as never);
		await bare.send({
			channel: 'sms',
			category: 'transactional',
			templateKey: 'otp',
			destination: '+919876543210',
		});
		expect(store.recordOutbox).toHaveBeenLastCalledWith(
			expect.objectContaining({ details: { category: 'transactional' } }),
		);
		expect(await bare.isChannelEnabled('sms')).toBe(true);
	});

	it('answers for the e-invoice portal with numbers that say they are made up', async () => {
		const store = recorded();
		const irp = new SandboxEInvoiceOutbox(store as never);
		await irp.test('19AAAAA0000A1Z5');
		expect((await irp.generate('19AAAAA0000A1Z5', { No: 'INV-1' })).irn).toMatch(/^SANDBOX-IRN-/);
		expect((await irp.cancel('g', 'irn', 'duplicate', 'r')).cancelledAt).toBeTruthy();
		expect(await irp.byDocument('g', 'INV', 'INV-1', '02/12/2026')).toBeNull();
		expect(await irp.gstinDetails('g', '27BBBBB1111B1Z5')).toMatchObject({
			gstin: '27BBBBB1111B1Z5',
			stateCode: '27',
		});
		expect((await irp.eWayBillByIrn('g', 'irn', { mode: 'road' } as never)).number).toMatch(/^SBX/);
		expect(store.recordOutbox.mock.calls.map(([record]) => (record as { subject: string }).subject)).toEqual([
			'Test sign-in',
			'Generate IRN',
			'Cancel IRN',
			'Find IRN by document',
			'GSTIN details',
			'E-way bill by IRN',
		]);
	});

	it('answers for the e-way bill portal the same way', async () => {
		const store = recorded();
		const ewb = new SandboxEWayBillOutbox(store as never);
		await ewb.test('g');
		expect((await ewb.generate('g', { docNo: '1' })).number).toMatch(/^SBX/);
		expect((await ewb.updatePartB('g', '1', { remark: 'x' })).updatedAt).toBeTruthy();
		expect((await ewb.extend('g', '1', { remark: 'x' })).validUntil).toBeTruthy();
		expect((await ewb.cancel('g', '1', 'other', 'x')).cancelledAt).toBeTruthy();
		expect(store.recordOutbox).toHaveBeenCalledTimes(5);
		expect(
			store.recordOutbox.mock.calls.every(([record]) => (record as { kind: string }).kind === 'eWayBill'),
		).toBe(true);
	});

	it('is what the factories bind in sandbox mode, and only then', () => {
		const sandbox = loadConfig(sandboxEnv());
		expect(buildNotificationPort(sandbox, { switches: {} } as never)).toBeInstanceOf(SandboxNotificationOutbox);
		const factory = new EDocGatewayFactory(sandbox);
		const view = { provider: 'nicIrp', baseUrl: 'https://irp.example.test', userName: 'u' } as never;
		expect(factory.build('irpDirect', view, {} as never)?.gateway).toBeInstanceOf(SandboxEInvoiceOutbox);
		expect(factory.build('irpProvider', view, {} as never)?.gateway).toBeInstanceOf(SandboxEInvoiceOutbox);
		expect(factory.build('ewbDirect', view, {} as never)?.gateway).toBeInstanceOf(SandboxEWayBillOutbox);
		expect(new EDocGatewayFactory(loadConfig(base)).build('irpDirect', view, {} as never)).toBeNull();
	});
});

describe('the demo people and the nightly time', () => {
	it('resets at the next 03:00 in India', () => {
		expect(nextResetAt(new Date('2026-12-02T13:00:00Z')).toISOString()).toBe('2026-12-02T21:30:00.000Z');
		// 01:30 in India: 03:00 is still to come today.
		expect(nextResetAt(new Date('2026-12-02T20:00:00Z')).toISOString()).toBe('2026-12-02T21:30:00.000Z');
		expect(nextResetAt(new Date('2026-12-02T21:30:00Z')).toISOString()).toBe('2026-12-03T21:30:00.000Z');
		expect(nextResetAt(new Date('2026-12-02T22:00:00Z')).toISOString()).toBe('2026-12-03T21:30:00.000Z');
	});

	it('gives the Store manager no books and the Accountant the books', () => {
		const [manager, accountant] = SANDBOX_ROLE_DEFINITIONS;
		expect(manager?.permissions).toContain('stock.index');
		expect(manager?.permissions).not.toContain('accounts.index');
		expect(manager?.permissions).not.toContain('role.update');
		expect(accountant?.permissions).toContain('accounts.index');
		expect(accountant?.permissions).not.toContain('product.create');
		// AC A: attendance read only, for payroll.
		expect(accountant?.permissions).toContain('attendance.export');
		expect(accountant?.permissions).not.toContain('attendance.index');
		expect(accountant?.permissions).not.toContain('attendance.edit');
	});
});

describe('the saved demo copy', () => {
	it('writes and reads plain and gzipped files, checking the shape', async () => {
		const folder = await mkdtemp(join(tmpdir(), 'sandbox-snapshot-'));
		const snapshot = {
			database: 'x_sandbox',
			takenAt: '2026-12-02T00:00:00.000Z',
			collections: { a: [{ _id: 1 }] },
		};
		await writeSnapshotFile(join(folder, 'copy.json'), snapshot);
		await writeSnapshotFile(join(folder, 'copy.json.gz'), snapshot);
		expect(await readSnapshotFile(join(folder, 'copy.json'))).toEqual(snapshot);
		expect(await readSnapshotFile(join(folder, 'copy.json.gz'))).toEqual(snapshot);
		expect((await readFile(join(folder, 'copy.json'), 'utf8')).startsWith('{\n\t"database"')).toBe(true);
		await writeFile(join(folder, 'bad.json.gz'), gzipSync('{"database":""}'));
		await expect(readSnapshotFile(join(folder, 'bad.json.gz'))).rejects.toThrow();
	});

	it('hides secrets in sample rows, however deep', () => {
		expect(
			hideSecrets({
				email: 'a@example.test',
				passwordHash: 'x',
				pin: '1234',
				nested: [{ refreshTokenHash: 'y', label: 'ok' }, 3, null],
			}),
		).toEqual({
			email: 'a@example.test',
			passwordHash: '[hidden]',
			pin: '[hidden]',
			nested: [{ refreshTokenHash: '[hidden]', label: 'ok' }, 3, null],
		});
	});
});

describe('the sandbox service', () => {
	const setup = (options: { unref?: boolean } = {}) => {
		const scheduled: Array<{ run: () => void; ms: number }> = [];
		const handle = options.unref === false ? {} : { unref: vi.fn() };
		let now = new Date('2026-12-02T13:00:00Z');
		const clock: SandboxClock & { set: (iso: string) => void } = {
			now: () => now,
			set: (iso: string) => {
				now = new Date(iso);
			},
			setTimeout: vi.fn((run: () => void, ms: number) => {
				scheduled.push({ run, ms });
				return handle;
			}),
			clearTimeout: vi.fn(),
		};
		const store = {
			databaseName: vi.fn((): string => 'x_sandbox'),
			recordOutbox: vi.fn(),
			listOutbox: vi.fn(async () => ({ entries: [], total: 3 })),
			exportCollections: vi.fn(),
			restore: vi.fn(async () => ({ collections: 2, documents: 10 })),
		} satisfies SandboxStore;
		const snapshot = vi.fn(async () => ({ database: 'x', takenAt: '2026-12-02T00:00:00.000Z', collections: {} }));
		const reindex = vi.fn(async () => 'Indexed 3');
		const sessions = {
			revoke: vi.fn(async (_request: unknown): Promise<null> => null),
			establish: vi.fn(async () => ({ session: {}, csrfToken: 'tok' })),
		};
		const admins = {
			findByEmail: vi.fn(async (): Promise<{ id: string } | null> => null),
			save: vi.fn(async (u: object) => u),
		};
		const adminAuth = {
			findAuthStateById: vi.fn(async (id: string): Promise<object | null> => ({
				id,
				role: 'admin',
				status: 'active',
				tokenVersion: 2,
				permissionsVersion: 3,
			})),
			setPasswordHash: vi.fn(async () => undefined),
		};
		const customers = {
			findByEmail: vi.fn(async (): Promise<{ id: string } | null> => null),
			create: vi.fn(async (c: object) => c),
		};
		const customerAuth = { findAuthStateById: vi.fn(async (): Promise<{ tokenVersion: number } | null> => null) };
		const roles = {
			findByKey: vi.fn(async (key: string): Promise<{ id: string } | null> =>
				key === 'administrator' ? { id: 'role_admin' } : null,
			),
			create: vi.fn(async (role: { id: string }) => role),
		};
		const assignments = {
			findActive: vi.fn(async (): Promise<object | null> => null),
			assign: vi.fn(async (a: object) => a),
		};
		const audit = { append: vi.fn(async (row: object) => row) };
		const service = new SandboxService(
			store,
			snapshot,
			reindex,
			clock,
			sessions as never,
			{ hashPassword: vi.fn(async () => 'hash') },
			admins as never,
			adminAuth as never,
			customers as never,
			customerAuth as never,
			roles as never,
			assignments as never,
			audit as never,
			{ cookies: { csrfSecret: 'c'.repeat(32) }, jwt: { refreshSecret: 'r'.repeat(32) } } as never,
		);
		return {
			audit,
			service,
			scheduled,
			handle,
			clock,
			store,
			snapshot,
			reindex,
			sessions,
			admins,
			adminAuth,
			customers,
			customerAuth,
			roles,
			assignments,
		};
	};
	const request = () => ({ cookieAudience: 'storefront' }) as never;

	it('arms the nightly reset at start, re-arms it after each run, and stops it on shutdown', async () => {
		const { service, scheduled, handle, clock, store, audit } = setup();
		service.onApplicationBootstrap();
		expect(scheduled[0]?.ms).toBe(8.5 * 60 * 60 * 1000);
		expect((handle as { unref: () => void }).unref).toHaveBeenCalled();
		scheduled[0]?.run();
		await vi.waitFor(() => expect(scheduled).toHaveLength(2));
		expect(store.restore).toHaveBeenCalledTimes(1);
		expect(audit.append).toHaveBeenCalledWith(
			expect.objectContaining({
				action: 'sandbox.reset',
				actorUserId: null,
				audience: 'system',
				ipHash: null,
				userAgentHash: null,
				metadata: { trigger: 'nightly', database: 'x_sandbox', collections: 2, documents: 10 },
			}),
		);
		store.restore.mockRejectedValueOnce(new Error('disk full'));
		scheduled[1]?.run();
		await vi.waitFor(() => expect(scheduled).toHaveLength(3));
		service.onApplicationShutdown();
		expect(clock.clearTimeout).toHaveBeenCalledWith(handle);
		setup({ unref: false }).service.onApplicationBootstrap();
	});

	it('tells the bar the roles, the outbox count and when the data resets', async () => {
		const { service, store } = setup();
		expect(await service.status()).toEqual({
			mode: 'sandbox',
			roles: ['administrator', 'store-manager', 'accountant', 'customer', 'signed-out'],
			lastResetAt: null,
			nextResetAt: '2026-12-02T21:30:00.000Z',
			outboxTotal: 3,
		});
		expect(store.listOutbox).toHaveBeenLastCalledWith(1);
		await service.outbox();
		expect(store.listOutbox).toHaveBeenLastCalledWith(50);
	});

	it('signs out both sessions this browser holds, and leaves the route’s audience as it was', async () => {
		const { service, sessions } = setup();
		const req = request();
		const audiences: string[] = [];
		sessions.revoke.mockImplementation(async (r: unknown) => {
			audiences.push((r as { cookieAudience: string }).cookieAudience);
			return null;
		});
		expect(await service.signInAs('signed-out', req, {} as never)).toEqual({
			role: 'signed-out',
			audience: null,
			name: null,
			email: null,
			csrfToken: null,
		});
		expect(audiences).toEqual(['admin', 'storefront']);
		expect((req as { cookieAudience: string }).cookieAudience).toBe('storefront');
	});

	it('signs in the demo customer, made on first use', async () => {
		const { service, customers, customerAuth, sessions } = setup();
		expect(await service.signInAs('customer', request(), {} as never)).toMatchObject({
			role: 'customer',
			audience: 'storefront',
			email: 'customer@sandbox.saha-textile.test',
			csrfToken: 'tok',
		});
		expect(customers.create).toHaveBeenCalledWith(
			expect.objectContaining({ email: 'customer@sandbox.saha-textile.test' }),
		);
		expect(sessions.establish).toHaveBeenLastCalledWith(
			expect.objectContaining({ audience: 'storefront', user: expect.objectContaining({ tokenVersion: 0 }) }),
		);
		customers.findByEmail.mockResolvedValueOnce({ id: 'cus_demo' });
		customerAuth.findAuthStateById.mockResolvedValueOnce({ tokenVersion: 4 });
		await service.signInAs('customer', request(), {} as never);
		expect(customers.create).toHaveBeenCalledTimes(1);
		expect(sessions.establish).toHaveBeenLastCalledWith(
			expect.objectContaining({ user: { id: 'cus_demo', role: null, tokenVersion: 4, permissionsVersion: 0 } }),
		);
	});

	it('signs in demo staff with their role, creating the person, the role and the assignment when missing', async () => {
		const { service, admins, adminAuth, roles, assignments, sessions } = setup();
		expect(await service.signInAs('administrator', request(), {} as never)).toMatchObject({
			role: 'administrator',
			audience: 'admin',
			name: 'Demo Administrator',
		});
		expect(admins.save).toHaveBeenCalledWith(
			expect.objectContaining({ email: 'administrator@sandbox.saha-textile.test', role: 'admin' }),
		);
		expect(adminAuth.setPasswordHash).toHaveBeenCalled();
		expect(assignments.assign).toHaveBeenCalledWith(expect.objectContaining({ roleId: 'role_admin' }));
		expect(sessions.establish).toHaveBeenLastCalledWith(
			expect.objectContaining({
				audience: 'admin',
				user: expect.objectContaining({ tokenVersion: 2, permissionsVersion: 3 }),
			}),
		);

		admins.findByEmail.mockResolvedValue({ id: 'adm_demo' });
		assignments.findActive.mockResolvedValue({ id: 'ura_1' });
		await service.signInAs('store-manager', request(), {} as never);
		expect(roles.create).toHaveBeenCalledWith(
			expect.objectContaining({ key: 'store-manager', label: 'Store manager' }),
		);
		expect(assignments.assign).toHaveBeenCalledTimes(1);
		roles.findByKey.mockResolvedValueOnce({ id: 'role_accountant' });
		await service.signInAs('accountant', request(), {} as never);
		expect(roles.create).toHaveBeenCalledTimes(1);
	});

	it('says so when the demo data lacks the Administrator role, or the person cannot be read back', async () => {
		const { service, roles, adminAuth } = setup();
		roles.findByKey.mockResolvedValue(null);
		await expect(service.signInAs('administrator', request(), {} as never)).rejects.toBeInstanceOf(
			ServiceUnavailableException,
		);
		roles.findByKey.mockResolvedValue({ id: 'role_x' });
		adminAuth.findAuthStateById.mockResolvedValue(null);
		await expect(service.signInAs('accountant', request(), {} as never)).rejects.toBeInstanceOf(
			ServiceUnavailableException,
		);
	});

	it('lets only the Administrator reset now, one reset at a time', async () => {
		const { service, roles, assignments, store, reindex, clock } = setup();
		const principal = { userId: 'adm_1' } as never;
		const req = { ip: '203.0.113.9', headers: { 'user-agent': 'Browser/1' } };
		await expect(service.resetNow(undefined, req)).rejects.toBeInstanceOf(ForbiddenException);
		await expect(service.resetNow(principal, req)).rejects.toBeInstanceOf(ForbiddenException);
		roles.findByKey.mockResolvedValueOnce(null);
		await expect(service.resetNow(principal, req)).rejects.toBeInstanceOf(ForbiddenException);
		assignments.findActive.mockResolvedValue({ id: 'ura_admin' });
		const [first, second] = [service.resetNow(principal, req), service.reset()];
		expect(await first).toEqual({ resetAt: '2026-12-02T13:00:00.000Z', collections: 2, documents: 10 });
		await second;
		expect(store.restore).toHaveBeenCalledTimes(1);
		reindex.mockRejectedValueOnce(new Error('search is down'));
		clock.set('2026-12-02T13:06:00Z');
		await service.reset();
		expect(store.restore).toHaveBeenCalledTimes(2);
		expect((await service.status()).lastResetAt).toBe('2026-12-02T13:06:00.000Z');
	});

	it('joins a reset already running instead of starting or recording a second', async () => {
		const { service, assignments, store, audit } = setup();
		assignments.findActive.mockResolvedValue({ id: 'ura_admin' });
		const principal = { userId: 'adm_1' } as never;
		const running = service.reset();
		const joined = await service.resetNow(principal, { ip: '', headers: {} });
		expect(joined).toEqual(await running);
		expect(store.restore).toHaveBeenCalledTimes(1);
		expect(audit.append).not.toHaveBeenCalled();
	});

	it('records who reset it, hashing the address and browser, and waits five minutes before the next', async () => {
		const { service, assignments, audit, clock } = setup();
		assignments.findActive.mockResolvedValue({ id: 'ura_admin' });
		const principal = { userId: 'adm_1' } as never;
		const reply = { header: vi.fn() };
		await service.resetNow(
			principal,
			{ ip: '203.0.113.9', headers: { 'user-agent': 'Browser/1' } },
			reply as never,
		);
		const row = audit.append.mock.calls[0]?.[0] as Record<string, unknown>;
		expect(row).toMatchObject({
			action: 'sandbox.reset',
			actorUserId: 'adm_1',
			audience: 'admin',
			entityType: 'sandbox',
			severity: 'warn',
			metadata: { trigger: 'now', database: 'x_sandbox', collections: 2, documents: 10 },
			createdAt: '2026-12-02T13:00:00.000Z',
		});
		expect(row['ipHash']).toMatch(/^[0-9a-f]{64}$/);
		expect(row['userAgentHash']).toMatch(/^[0-9a-f]{64}$/);
		expect(JSON.stringify(row)).not.toContain('203.0.113.9');

		clock.set('2026-12-02T13:04:00Z');
		const refused = await service.resetNow(principal, { ip: '', headers: {} }, reply as never).catch((e) => e);
		expect(refused).toBeInstanceOf(HttpException);
		expect((refused as HttpException).getStatus()).toBe(429);
		expect(reply.header).toHaveBeenCalledWith('retry-after', '60');

		clock.set(new Date(Date.parse('2026-12-02T13:00:00Z') + RESET_NOW_PAUSE_MS).toISOString());
		audit.append.mockRejectedValueOnce(new Error('disk full'));
		await expect(service.resetNow(principal, { ip: '', headers: {} })).resolves.toMatchObject({ documents: 10 });
		expect(audit.append.mock.calls[1]?.[0]).toMatchObject({ ipHash: null, userAgentHash: null });
	});

	it('refuses to reset anything but a sandbox database', async () => {
		const { service, store, assignments } = setup();
		assignments.findActive.mockResolvedValue({ id: 'ura_admin' });
		const principal = { userId: 'adm_1' } as never;
		store.databaseName.mockReturnValueOnce('saha_textile_local');
		await expect(service.resetNow(principal, { ip: '', headers: {} })).rejects.toThrow(
			'Reset is refused: this API is not on a sandbox database.',
		);
		store.databaseName.mockImplementationOnce(() => {
			throw new Error('Refused: not a sandbox database');
		});
		await expect(service.resetNow(principal, { ip: '', headers: {} })).rejects.toBeInstanceOf(ForbiddenException);
		expect(store.restore).not.toHaveBeenCalled();
	});
});

describe('the sandbox routes', () => {
	it('hand every request to the service', async () => {
		const service = {
			status: vi.fn(async () => 'status'),
			signInAs: vi.fn(async () => 'signed'),
			outbox: vi.fn(async () => 'outbox'),
			resetNow: vi.fn(async () => 'reset'),
		};
		const controller = new SandboxController(service as never);
		expect(await controller.status()).toBe('status');
		expect(await controller.signInAs({ role: 'customer' }, 'req' as never, 'reply' as never)).toBe('signed');
		expect(service.signInAs).toHaveBeenCalledWith('customer', 'req', 'reply');
		expect(await controller.outbox()).toBe('outbox');
		expect(await controller.reset({ userId: 'adm' } as never, 'req' as never, 'reply' as never)).toBe('reset');
		expect(service.resetNow).toHaveBeenCalledWith({ userId: 'adm' }, 'req', 'reply');
	});
});
