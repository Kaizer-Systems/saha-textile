import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	AdminUserModel,
	AdminUserRoleAssignmentModel,
	AuditLogModel,
	AuthSessionModel,
	MailboxAccessModel,
	MailboxModel,
	MongoAdminUserAuthRepository,
	MongoAuditLogRepository,
	MongoCompanyRepository,
	MongoMailboxAccessRepository,
	MongoMailboxRepository,
	MongoMailboxTokenStore,
	sessionFrom,
	STAFF_ROLE_KEY,
} from '@saha-textile/adapters-db-mongo';
import {
	CompanyProfile,
	CompanyProfileWrite,
	GstRegistrationWrite,
	Mailbox,
	YearTurnoverWrite,
} from '@saha-textile/contracts';
import type { AuthPort, TransactionManagerPort } from '@saha-textile/core-domain';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { AccountsTemplatesService } from '../src/accounts-templates/accounts-templates.service';
import { AdminNotificationsService } from '../src/admin/admin-notifications.service';
import { AdminSecurityService } from '../src/auth/admin-security.service';
import { CompanyService } from '../src/company/company.service';
import { bootstrapFirstAdmin } from '../src/first-admin';
import { FxAdminService } from '../src/fx/fx-admin.service';
import { AUTH_PORT, TRANSACTION_MANAGER } from '../src/infra/tokens';
import { MailboxBookkeeping, MailboxSignInState } from '../src/mailboxes/mailbox-support';
import { MailboxesAdminService } from '../src/mailboxes/mailboxes-admin.service';
import { addStaff, bootOn, canRun, gstin, OWNER_ID, service, shutDown } from './accuracy/boot';
import { oneWithItsLine } from './accuracy/line-with-step';

/**
 * A mailbox connected and disconnected, who may open it, the company with its GST registration and the parts switched
 * on, a person's own PIN and password, the first administrator, a message channel's limit and a currency's rate: each
 * is saved together with its line in the edit log, on the whole API and the replica set (`oneWithItsLine`).
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_log_lines_setup_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/log-lines-setup-replica-set.test.ts
 */
const DATABASE = 'saha_textile_log_lines_setup_test';
const DAY_MS = 86_400_000;

describe.skipIf(!canRun())('a step of the shop’s set-up and its line in the edit log', { timeout: 90_000 }, () => {
	let app: NestFastifyApplication;
	beforeAll(async () => {
		app = await bootOn(DATABASE);
	}, 240_000);
	afterEach(() => vi.restoreAllMocks());
	afterAll(() => shutDown(app));

	describe('who may open a mailbox', () => {
		const mailboxes = () => service(app, MailboxesAdminService);
		const people = async () =>
			(await MailboxAccessModel.find({ mailboxId: 'mbx_care' }).sort({ adminUserId: 1 }).lean()).map(
				({ adminUserId, rights }) => [adminUserId, rights],
			);

		it('is changed whole, with the line that says by whom', async () => {
			const now = new Date().toISOString();
			await new MongoMailboxRepository().save(
				Mailbox.parse({
					id: 'mbx_care',
					address: 'care@saha-textile.test',
					status: 'connected',
					connectedBy: OWNER_ID,
					connectedAt: now,
					lastSyncAt: null,
					sendAs: [],
					grantedScopes: [],
					revocation: null,
				}),
			);
			for (const [id, name] of [
				['adm_riya', 'Riya'],
				['adm_tuli', 'Tuli'],
			] as const)
				await addStaff(app, id, name, [], []);
			const give = (adminUserId: string, version: number) =>
				mailboxes().setAccess('mbx_care', { version, entries: [{ adminUserId, rights: ['read'] }] }, OWNER_ID);
			await give('adm_riya', 0);
			expect(await people()).toEqual([['adm_riya', ['read']]]);
			// One taken off and one put on: refused with its line, and then both or neither.
			const { done, line } = await oneWithItsLine('mailbox.access_changed', () => give('adm_tuli', 1));
			expect(done).toMatchObject({ version: 2, entries: [{ adminUserId: 'adm_tuli' }] });
			expect(line).toMatchObject({ actorUserId: OWNER_ID, metadata: { version: 2, added: 1, removed: 1 } });
			expect(await people()).toEqual([['adm_tuli', ['read']]]);
			// A list opened before that save is refused, and nothing of it stays.
			await expect(give('adm_riya', 1)).rejects.toMatchObject({ status: 409 });
			expect(await people()).toEqual([['adm_tuli', ['read']]]);
			expect((await MailboxModel.findById('mbx_care').lean())?.accessVersion).toBe(2);
		});
	});

	describe('a mailbox at Google', () => {
		const KEY = Buffer.alloc(32, 9);
		const boxes = new MongoMailboxRepository();
		const tokens = new MongoMailboxTokenStore(KEY);
		const address = 'orders@saha-textile.test';
		const google = {
			completeSignIn: vi.fn(async () => ({ address, refreshToken: 'r1', scopes: ['read'] })),
			listSendAs: vi.fn(async () => []),
			featuresMissing: () => [],
			revoke: vi.fn(async () => undefined),
		};
		/** The service on the real stores, with Google answering from here: no server of the tests is signed in to Gmail. */
		const mailboxes = () =>
			new MailboxesAdminService(
				google as never,
				boxes,
				new MongoMailboxAccessRepository(),
				tokens,
				{} as never,
				{} as never,
				{} as never,
				{} as never,
				{ consume: async () => ({}) } as never,
				{ mail: { tokenKey: KEY.toString('base64'), adminUrl: 'https://admin.test' } } as never,
				service(app, MailboxBookkeeping),
				app.get<TransactionManagerPort>(TRANSACTION_MANAGER, { strict: false }),
				{ isAdministrator: async () => true },
			);

		it('is connected with its key, disconnected, and its key forgotten once Google has withdrawn it', async () => {
			const connected = await oneWithItsLine('mailbox.connected', () => {
				const { state } = new MailboxSignInState(KEY.toString('base64')).issue(OWNER_ID);
				return mailboxes().completeSignIn({ code: 'c', state });
			});
			expect(connected.done).toContain('connected=orders');
			const { id } = (await boxes.findByAddress(address))!;
			expect(connected.line).toMatchObject({ actorUserId: OWNER_ID, entityId: id });
			expect(await tokens.get(id)).toBe('r1');

			google.revoke.mockRejectedValue(new Error('Google does not answer'));
			await oneWithItsLine('mailbox.disconnected', () => mailboxes().disconnect(id, OWNER_ID));
			expect(await boxes.findById(id)).toMatchObject({ status: 'disconnected', revocation: 'failed' });
			expect(await tokens.get(id)).toBe('r1');

			google.revoke.mockResolvedValue(undefined);
			const { line } = await oneWithItsLine('mailbox.access_withdrawn', () =>
				mailboxes().retryRevocation(id, OWNER_ID),
			);
			expect(line.metadata).toEqual({ outcome: 'done' });
			expect(await boxes.findById(id)).toMatchObject({ status: 'disconnected', revocation: 'done' });
			expect(await tokens.get(id)).toBeNull();
		});
	});

	describe('the company', () => {
		const company = () => service(app, CompanyService);
		const stored = new MongoCompanyRepository();
		const saved = async () => (await stored.getProfile())?.updatedAt ?? null;
		const byOwner = { actorUserId: OWNER_ID, retentionTier: 'books' };

		// The library and each rule set are kept at their first reading, by themselves: read before a step is looked at.
		beforeAll(async () => {
			for (const code of ['RS-YEARS', 'RS-LIMITS'])
				await service(app, AccountsTemplatesService).ruleSetEntries(code);
		});

		it('has its books’ first day set when a profile without one meets posted books', async () => {
			await stored.saveProfile(CompanyProfile.parse({ legalName: 'Sample Textile' }), null);
			vi.spyOn(
				company() as unknown as { booksFacts: () => Promise<Record<string, string | null>> },
				'booksFacts',
			).mockResolvedValue({ earliestEntryOn: '2026-04-01', openingBalancesOn: null });
			const refused = vi
				.spyOn(MongoAuditLogRepository.prototype, 'append')
				.mockRejectedValueOnce(new Error('the line is refused'));
			await expect(company().settleBooksStart()).rejects.toMatchObject({ status: 409 });
			refused.mockRestore();
			expect((await stored.getProfile())?.booksStartOn ?? null).toBeNull();
			expect(await company().settleBooksStart()).toBe('2026-04-01');
			expect((await stored.getProfile())?.booksStartOn).toBe('2026-04-01');
			expect(await AuditLogModel.countDocuments({ action: 'company.books_start.set' })).toBe(1);
		});

		it('is saved, with its first day confirmed, its year’s turnover and how a new asset’s month counts', async () => {
			const at = await saved();
			const profile = CompanyProfileWrite.parse({
				kind: 'proprietorship',
				legalName: 'Sample Textile',
				tradeName: 'Sample Textile',
				pan: 'AAAPS4321Q',
				proprietor: { name: 'Asha Pal', pan: 'AAAPS4321Q', openingCapitalINR: 0 },
				booksStartOn: '2026-04-01',
			});
			const { line } = await oneWithItsLine('company.profile.save', () =>
				company().saveProfile(profile, OWNER_ID, true, at),
			);
			expect(line).toMatchObject(byOwner);
			const again = await saved();
			await oneWithItsLine('company.books_start.confirm', () =>
				company().confirmBooksStart('2026-04-01', OWNER_ID, true, again),
			);
			const confirmed = await saved();
			const turnover = await oneWithItsLine('company.turnover.confirm', () =>
				company().confirmTurnover(
					YearTurnoverWrite.parse({
						financialYear: '2025-26',
						businessINR: 24_000_000,
						professionINR: 0,
						note: '',
						expectedUpdatedAt: confirmed,
					}),
					OWNER_ID,
					true,
				),
			);
			expect(turnover.done).toMatchObject([{ financialYear: '2025-26', confirmedBy: OWNER_ID }]);
			const from = new Date(Date.now() + 40 * DAY_MS).toISOString().slice(0, 10);
			const last = await saved();
			await oneWithItsLine('company.asset_first_month', () =>
				company().saveAssetFirstMonth({ from, basis: 'by_days', expectedUpdatedAt: last }, OWNER_ID, true),
			);
			expect(await stored.getProfile()).toMatchObject({
				booksStartConfirmedBy: OWNER_ID,
				yearTurnovers: [{ financialYear: '2025-26' }],
				assetFirstMonth: expect.arrayContaining([expect.objectContaining({ from, basis: 'by_days' })]),
			});
			await expect(company().saveProfile(profile, OWNER_ID, true, at)).rejects.toMatchObject({ status: 409 });
		});

		it('has a GST registration saved and a part of the shop switched on', async () => {
			const write = GstRegistrationWrite.parse({
				gstin: gstin('19', 'AAAPS4321Q'),
				legalName: 'Sample Textile',
				terms: { from: '2026-04-01', kind: 'regular', scheme: 'monthly' },
			});
			const registration = await oneWithItsLine('company.registration.save', () =>
				company().saveRegistration(null, write, true, () => 'gst_whole', OWNER_ID),
			);
			expect(registration.line).toMatchObject({ ...byOwner, entityId: 'gst_whole' });
			expect(await stored.getRegistration('gst_whole')).toMatchObject({ gstin: write.gstin });
			const switched = await oneWithItsLine('company.features.save', () =>
				company().saveFeatures({ tax_invoices: true }, OWNER_ID, true, null),
			);
			expect(switched.line.diffs).toEqual([{ field: 'tax_invoices', before: false, after: true }]);
			expect((await stored.getFeatures())?.on).toMatchObject({ tax_invoices: true });
		});
	});

	describe('who may sign in to the admin', () => {
		const accounts = new MongoAdminUserAuthRepository();
		const PASSWORD = 'CorrectHorse12';

		it('has a PIN set and removed, and a new password that ends every sign-in', async () => {
			await addStaff(app, 'adm_mina', 'Mina', [], []);
			const hash = await app.get<AuthPort>(AUTH_PORT, { strict: false }).hashPassword(PASSWORD);
			await accounts.setPasswordHash('adm_mina', hash);
			const security = service(app, AdminSecurityService);
			const by = { device: 'dev_mina', ip: '192.0.2.1', userAgent: undefined, requestId: null };
			const set = await oneWithItsLine('admin.security.pin.set', () =>
				security.setPin(
					'adm_mina',
					{ currentPassword: PASSWORD, pin: '482915', preferredLoginMethod: 'pin' },
					by,
				),
			);
			expect(set.line).toMatchObject({ actorUserId: 'adm_mina', targetUserId: 'adm_mina' });
			expect(await accounts.findAuthStateById('adm_mina')).toMatchObject({
				pinHash: expect.any(String),
				preferredLoginMethod: 'pin',
			});
			await oneWithItsLine('admin.security.pin.remove', () => security.removePin('adm_mina', PASSWORD, by));
			expect(await accounts.findAuthStateById('adm_mina')).toMatchObject({
				pinHash: null,
				preferredLoginMethod: 'password',
			});
			await AuthSessionModel.collection.insertOne({
				_id: 'ses_mina',
				userId: 'adm_mina',
				revokedAt: null,
			} as never);
			const changed = await oneWithItsLine('admin.security.password.change', () =>
				security.changePassword('adm_mina', { currentPassword: PASSWORD, newPassword: 'StapleBattery34' }, by),
			);
			expect(changed.done).toEqual({ revokedSessions: 1 });
			expect(changed.line.diffs).toEqual([{ field: 'revokedSessions', after: 1 }]);
			expect(await AuthSessionModel.collection.findOne({ _id: 'ses_mina' as never })).toMatchObject({
				revokedAt: expect.any(Date),
				revokeReason: 'password_changed',
			});
		});

		it('begins with one administrator, whole: the account, its password and its role', async () => {
			// The shop of this test has its administrator already: the step is run for a role nobody holds yet.
			const { done, line } = await oneWithItsLine('admin.bootstrap.first_administrator', () =>
				bootstrapFirstAdmin(
					app,
					{ email: 'first@saha-textile.test' },
					{
						models: {
							AdminUserModel: {
								findOne: () => ({ lean: () => ({ exec: async () => null }) }),
								create: (docs, options) => AdminUserModel.create(docs as never, options as never),
							},
						},
						sessionFrom,
						// The first run of the database made them.
						ensureSystemRoles: async () => undefined,
						administratorRoleKey: STAFF_ROLE_KEY,
					},
				),
			);
			expect(line).toMatchObject({ targetUserId: done.userId, severity: 'critical' });
			expect(await accounts.findAuthStateById(done.userId)).toMatchObject({
				email: 'first@saha-textile.test',
				passwordHash: expect.any(String),
			});
			expect(await AdminUserRoleAssignmentModel.countDocuments({ userId: done.userId, revokedAt: null })).toBe(1);
		});
	});

	it('a message channel’s limit, and a currency’s rate', async () => {
		const plans = service(app, AdminNotificationsService);
		await plans.listChannels();
		const plan = await oneWithItsLine('notification.channel.toggle', () =>
			plans.toggle(OWNER_ID, { channel: 'sms', category: 'marketing', planLimit: 500 }, null),
		);
		expect(plan.done).toMatchObject({ planLimit: 500 });
		expect(plan.line).toMatchObject({ actorUserId: OWNER_ID, entityId: plan.done.id });
		const rate = await oneWithItsLine('fx.currency.update', () =>
			service(app, FxAdminService).setRate('USD', { inrPerUnit: 88.5 }, OWNER_ID),
		);
		expect(rate.done.currencies.find(({ code }) => code === 'USD')).toMatchObject({ inrPerUnit: 88.5 });
		expect(rate.line).toMatchObject({ entityId: 'USD', metadata: { inrPerUnit: { to: 88.5 } } });
	});
});
