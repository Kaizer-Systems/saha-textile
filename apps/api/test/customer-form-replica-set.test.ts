import { randomUUID } from 'node:crypto';

import { LibphonenumberPhoneCodes } from '@saha-textile/adapters-geo';
import {
	AuditLogModel,
	buildMongoConfig,
	connectMongo,
	CustomerModel,
	disconnectMongo,
	getMongoose,
	MongoAuditLogRepository,
	MongoAuthIdentityRepository,
	MongoAuthSessionRepository,
	MongoCustomerAuthRepository,
	MongoCustomerRepository,
	MongoEmailVerificationTokenRepository,
	MongoOtpChallengeRepository,
	MongoPasswordResetTokenRepository,
	MongoPendingContactChangeRepository,
	MongoTransactionManager,
	MongoWaitingMessageRepository,
	PasswordResetTokenModel,
	WaitingMessageModel,
} from '@saha-textile/adapters-db-mongo';
import { type Customer, SavedAddressWrite, type UpdateCustomerRequest } from '@saha-textile/contracts';
import type { NotificationMessage } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { AdminCustomerAddressBookController } from '../src/addresses/address-book.controller';
import { AddressBookService } from '../src/addresses/address-book.service';
import { AdminCustomersController } from '../src/admin/admin-customers.controller';
import { AdminCustomersService } from '../src/admin/admin-customers.service';
import { CustomerLifecycleService } from '../src/admin/customer-lifecycle.service';
import { ActivationLinks } from '../src/auth/activation-links';
import { ContactChangeNotices } from '../src/auth/contact-change-notices';
import { SettingsLog } from '../src/infra/settings-log';
import { WaitingMessages } from '../src/infra/waiting-messages';

process.env.MONGODB_DB_NAME = 'saha_textile_customer_form_test';

vi.setConfig({ testTimeout: 240_000, hookTimeout: 180_000 });

function hasMongoEnv(): boolean {
	if (process.env.RUN_DB_IT !== '1') return false;
	try {
		buildMongoConfig();
		return true;
	} catch {
		return false;
	}
}

const INDIA = {
	...{ code: 'IN', name: 'India', callingCode: '91', subdivisionLabel: 'state', postalCodeLabel: 'pin' },
	...{ postalCodeRequired: true, postalCodePattern: '\\d{6}', mobileLengths: [10], hasSubdivisions: true },
	subdivisions: [{ code: 'WB', name: 'West Bengal', gstStateCode: '19' }],
};
const HOME = SavedAddressWrite.parse({
	...{ label: 'Home', fullName: 'Ananya Das', line1: '12 Lake Road', city: 'Kolkata', subdivisionCode: 'WB' },
	...{ postalCode: '700029', countryCode: 'IN', mobile: { countryCallingCode: '91', number: '9830012345' } },
});
const geo = { country: async () => INDIA, pin: async () => null, mobileLengths: async () => [10] };

/** The server's keys, the same for every copy: what a link carries, and what the database keeps of it. */
const KEYS = {
	hash: (value: string) => `h:${value}`,
	messageSecrets: (id: string) => [`of ${id}`],
	findByHash: <T>(value: string, lookup: (hash: string) => Promise<T | null>) => lookup(`h:${value}`),
	accountLink: (_audience: string, page: string, token: string) => `https://shop.example${page}?token=${token}`,
};

/** One API copy: the customer page's routes over services and repositories of its own, on the shared database. */
function copy(sent: NotificationMessage[] = []) {
	const transactions = new MongoTransactionManager();
	const customers = new MongoCustomerRepository();
	const audit = new MongoAuditLogRepository();
	const log = new SettingsLog(transactions, audit);
	const notifications = {
		send: async (message: NotificationMessage) => {
			sent.push(message);
			return { status: 'sent' as const, providerMessageId: 'test', outboxEntryId: 'test' };
		},
	};
	const waiting = new WaitingMessages(new MongoWaitingMessageRepository());
	const links = new ActivationLinks(
		KEYS as never,
		waiting,
		notifications,
		new MongoPasswordResetTokenRepository(),
		customers,
		new MongoEmailVerificationTokenRepository(),
	);
	const directory = new AdminCustomersService(
		customers,
		links,
		{} as never,
		transactions,
		new LibphonenumberPhoneCodes(),
		null,
		null,
		null,
		log,
	);
	const lifecycle = new CustomerLifecycleService(
		transactions,
		customers,
		new MongoAuthIdentityRepository(),
		new MongoAuthSessionRepository(),
		new MongoPasswordResetTokenRepository(),
		new MongoEmailVerificationTokenRepository(),
		new MongoOtpChallengeRepository(),
		new MongoPendingContactChangeRepository(),
		audit,
		new LibphonenumberPhoneCodes(),
		null,
		new ContactChangeNotices(waiting, notifications, customers, new MongoPendingContactChangeRepository(), audit),
	);
	const offered = { refuseAddress: async () => undefined };
	const book = new AddressBookService(geo as never, customers, offered, transactions, log);
	const route = new AdminCustomersController(directory, lifecycle, book);
	const addresses = new AdminCustomerAddressBookController(book, customers);
	const staff = { userId: 'adm_1', sessionId: 's1', audience: 'admin', permissions: [] } as never;
	return {
		open: (id: string) => route.get(id),
		save: (id: string, form: UpdateCustomerRequest) => route.update(id, form, staff, { id: 'req-1' } as never),
		/** A new link, pressed on the page as `seen` shows the customer, or as they stand now. */
		sendLink: async (id: string, seen?: Customer) => {
			const { updatedAt } = seen ?? (await route.get(id));
			const asked = { activationChannels: ['email' as const], expectedUpdatedAt: updatedAt ?? null };
			return route.resend(id, asked, staff, {} as never);
		},
		/** The customer opens the link of this message and accepts the terms: what turns the account on. */
		openLink: async ({ variables }: NotificationMessage) => {
			const now = new Date().toISOString();
			return transactions.withTransaction(async () => {
				const resets = new MongoPasswordResetTokenRepository();
				const link = await resets.claimActivation(KEYS.hash(String(variables?.['token'])), now);
				if (!link) return 'the link doesn’t open';
				await resets.endActivations(link.userId, now, 'used', link.id);
				if (await new MongoCustomerAuthRepository().activatePending(link.userId, now)) return 'on';
				throw new Error('the account does not wait');
			});
		},
		addAddress: (id: string, address: SavedAddressWrite) => addresses.add(id, address, staff),
		saveAddress: (from: Customer, line1: string, isDefault = false) =>
			addresses.replace(
				from.id,
				from.addresses[0]?.id ?? '',
				{ ...HOME, line1, isDefault, expectedUpdatedAt: from.updatedAt ?? null },
				staff,
			),
		makeDefault: (from: Customer) =>
			route.updateAddress(from.id, from.addresses[0]?.id ?? '', { isDefault: true }, staff, {} as never),
	};
}

/**
 * The customer form on the replica set: its name and status and the sign-in email and mobile are one save, made from the
 * customer as the form was filled from them.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_customer_form_test -- pnpm --filter @saha-textile/api exec vitest run test/customer-form-replica-set.test.ts
 */
describe.runIf(hasMongoEnv())('a customer two members of staff have open (rs0)', () => {
	const OLDER = { response: { issues: [{ code: 'stale_revision', path: 'expectedUpdatedAt' }] } };

	async function customer(over: Record<string, unknown> = {}): Promise<Customer> {
		const id = `cus_${randomUUID()}`;
		await CustomerModel.create({
			_id: id,
			email: `${id}@example.test`,
			phone: `+9198${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`,
			displayName: 'Ananya Das',
			status: 'active',
			tokenVersion: 0,
			...over,
		});
		return copy().open(id);
	}
	/** What the form sends: every box of Details, as it was filled from this customer, and what was typed since. */
	const form = (from: Customer, typed: Partial<UpdateCustomerRequest> = {}): UpdateCustomerRequest => ({
		expectedUpdatedAt: from.updatedAt ?? null,
		displayName: from.displayName,
		email: from.email ?? undefined,
		phone: from.phone ?? undefined,
		status: from.status as UpdateCustomerRequest['status'],
		...typed,
	});
	const stored = async (id: string) => {
		const row = await CustomerModel.findById(id).lean().exec();
		return [row?.displayName, row?.email, row?.phone, row?.status];
	};
	const lines = async (id: string) =>
		(await AuditLogModel.find({ entityId: id }).sort({ action: 1 }).lean().exec()).map((line) => line.action);

	beforeAll(async () => {
		await connectMongo();
		await getMongoose().connection.db?.dropDatabase();
		for (const model of [CustomerModel, AuditLogModel, PasswordResetTokenModel, WaitingMessageModel])
			await model.syncIndexes();
	});

	afterAll(async () => {
		await getMongoose().connection.db?.dropDatabase();
		await disconnectMongo();
	});

	it('keeps the mobile the first one corrected, when the second one saves a form filled before', async () => {
		const opened = await customer();
		const corrected = `+9197${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
		const sent: NotificationMessage[] = [];

		await copy(sent).save(opened.id, form(opened, { phone: corrected }));
		await expect(copy(sent).save(opened.id, form(opened, { displayName: 'Ananya Dutta' }))).rejects.toMatchObject(
			OLDER,
		);

		expect(await stored(opened.id)).toEqual(['Ananya Das', opened.email, corrected, 'active']);
		expect(await lines(opened.id)).toEqual(['customer.contact.change']);
		// The warning of the one change that was saved, to the email and the mobile of before.
		expect(sent.map(({ channel }) => channel).sort()).toEqual(['email', 'sms']);
		// Opened again, the second one's name goes in beside the first one's mobile.
		await copy().save(opened.id, form(await copy().open(opened.id), { displayName: 'Ananya Dutta' }));
		expect(await stored(opened.id)).toEqual(['Ananya Dutta', opened.email, corrected, 'active']);
	});

	it('saves one of two forms sent at the same moment, and refuses the other whole', async () => {
		for (let round = 0; round < 4; round += 1) {
			const opened = await customer();
			const typed = [
				{ displayName: 'First One', email: `first-${randomUUID().slice(0, 8)}@example.test` },
				{ displayName: 'Second One', status: 'locked' as const },
			];

			const saves = await raceAtOnce(2, (index) => copy().save(opened.id, form(opened, typed[index])));

			const won = saves.filter((save) => save.ok);
			expect(won).toHaveLength(1);
			expect(saves.find((save) => !save.ok)?.error).toMatchObject(OLDER);
			const kept = typed[won[0]?.index ?? 0];
			expect(await stored(opened.id)).toEqual([
				kept?.displayName,
				kept?.email ?? opened.email,
				opened.phone,
				kept?.status ?? 'active',
			]);
		}
	});

	it('saves nothing of a form that is refused in the middle', async () => {
		const other = await customer();
		const waiting = await customer({ status: 'pending' });
		const sent: NotificationMessage[] = [];
		const before = await stored(waiting.id);

		// The status is refused, the email would be fine; then the other way round.
		const email = `fine-${randomUUID().slice(0, 8)}@example.test`;
		await expect(copy(sent).save(waiting.id, form(waiting, { email, status: 'active' }))).rejects.toMatchObject({
			response: { issues: [{ code: 'customer_activation_needed' }] },
		});
		await expect(
			copy(sent).save(waiting.id, form(waiting, { displayName: 'Changed', phone: other.phone ?? undefined })),
		).rejects.toMatchObject({ response: { issues: [{ code: 'customer_identifier_taken' }] } });

		expect(await stored(waiting.id)).toEqual(before);
		expect([await lines(waiting.id), sent]).toEqual([[], []]);
	});

	describe('a customer who never finished signing up', () => {
		const waits = () => customer({ status: 'pending' });
		/** How the account stands, whether its customer finished, and how many of their links still open. */
		const standing = async (id: string) => {
			const row = await CustomerModel.findById(id).lean().exec();
			const now = new Date();
			const open = { userId: id, consumedAt: null, usableUntil: { $gt: now } };
			return [row?.status, !!row?.activatedAt, await PasswordResetTokenModel.countDocuments(open)];
		};
		const NEEDED = { response: { issues: [{ code: 'customer_activation_needed' }] } };

		it('can’t be made active round about, until they open a link that staff send again', async () => {
			const { id } = await waits();
			const sent: NotificationMessage[] = [];
			await copy(sent).sendLink(id);
			expect(await standing(id)).toEqual(['pending', false, 1]);

			for (const status of ['disabled', 'locked'] as const) {
				await copy().save(id, form(await copy().open(id), { status }));
				expect(await standing(id)).toEqual([status, false, 0]);
				await expect(
					copy().save(id, form(await copy().open(id), { status: 'active', displayName: 'Changed' })),
				).rejects.toMatchObject(NEEDED);
				expect(await stored(id)).toMatchObject(['Ananya Das', expect.any(String), expect.any(String), status]);
			}
			expect(await copy().openLink(sent[0] as NotificationMessage)).toBe('the link doesn’t open');

			expect(await copy(sent).sendLink(id)).toMatchObject({ id, status: 'pending' });
			expect(await standing(id)).toEqual(['pending', false, 1]);
			expect(await lines(id)).toEqual(Array(3).fill('customer.update'));
			expect(await copy().openLink(sent[1] as NotificationMessage)).toBe('on');
			expect(await standing(id)).toEqual(['active', true, 0]);

			// From now on staff turn it off and on, and a link is refused.
			await copy().save(id, form(await copy().open(id), { status: 'disabled' }));
			await expect(copy(sent).sendLink(id)).rejects.toMatchObject({
				response: { issues: [{ code: 'customer_signed_up_before' }] },
			});
			expect((await copy().save(id, form(await copy().open(id), { status: 'active' }))).status).toBe('active');
			expect(sent).toHaveLength(2);
		});

		it('keeps one link open when a new one is sent twice at the same moment', async () => {
			for (let round = 0; round < 4; round += 1) {
				const opened = await customer({ status: 'disabled' });
				const { id } = opened;
				const sends = await raceAtOnce(2, () => copy().sendLink(id, opened));
				expect(sends.map(({ ok }) => ok)).toEqual([true, true]);
				expect(await standing(id)).toEqual(['pending', false, 1]);
				expect(await lines(id)).toEqual(['customer.update']);
			}
		});

		it('has no link open once staff disabled the account, whatever was sent at that moment', async () => {
			for (let round = 0; round < 6; round += 1) {
				const opened = await waits();
				const [link, save] = await raceAtOnce(2, (index) =>
					index
						? copy().save(opened.id, form(opened, { status: 'disabled' }))
						: copy().sendLink(opened.id, opened),
				);
				expect(save?.ok).toBe(true);
				// Sent before the save, the link ended with it; sent after it, it would undo what staff didn't see.
				expect(await standing(opened.id)).toEqual(['disabled', false, 0]);
				if (link && !link.ok) expect(link.error).toMatchObject(OLDER);
			}
		});

		it('is active and finished, or disabled and not, when they open the link as staff disable the account', async () => {
			for (let round = 0; round < 6; round += 1) {
				const opened = await waits();
				const sent: NotificationMessage[] = [];
				await copy(sent).sendLink(opened.id);
				const [link, save] = await raceAtOnce<unknown>(2, (index) =>
					index
						? copy().save(opened.id, form(opened, { status: 'disabled' }))
						: copy().openLink(sent[0] as NotificationMessage),
				);
				const on = link?.ok && link.value === 'on';
				expect(await standing(opened.id)).toEqual(on ? ['active', true, 0] : ['disabled', false, 0]);
				if (on) expect(save && !save.ok && save.error).toMatchObject(OLDER);
				else expect(save?.ok).toBe(true);
			}
		});

		it('leaves nothing of a save or a new link that stops in between', async () => {
			const opened = await waits();
			const sent: NotificationMessage[] = [];
			await copy(sent).sendLink(opened.id);
			const stops = async (what: () => Promise<unknown>, at: () => { mockRestore(): void }) => {
				const before = [await standing(opened.id), await lines(opened.id), sent.length];
				const stopped = at();
				await expect(what()).rejects.toThrow('the server stopped');
				stopped.mockRestore();
				expect([await standing(opened.id), await lines(opened.id), sent.length]).toEqual(before);
			};
			const gone = new Error('the server stopped');
			const disable = async () =>
				copy(sent).save(opened.id, form(await copy().open(opened.id), { status: 'disabled' }));
			for (const at of [
				() => vi.spyOn(MongoPasswordResetTokenRepository.prototype, 'expireAllForUser').mockRejectedValue(gone),
				() =>
					vi
						.spyOn(MongoEmailVerificationTokenRepository.prototype, 'expireAllForUser')
						.mockRejectedValue(gone),
				() => vi.spyOn(MongoAuditLogRepository.prototype, 'append').mockRejectedValue(gone),
			])
				await stops(disable, at);
			await disable();

			for (const at of [
				() => vi.spyOn(MongoAuditLogRepository.prototype, 'append').mockRejectedValue(gone),
				() => vi.spyOn(MongoPasswordResetTokenRepository.prototype, 'create').mockRejectedValue(gone),
				() => vi.spyOn(MongoWaitingMessageRepository.prototype, 'add').mockRejectedValue(gone),
			])
				await stops(() => copy(sent).sendLink(opened.id), at);
			expect(await standing(opened.id)).toEqual(['disabled', false, 0]);
			await copy(sent).sendLink(opened.id);
			expect([await standing(opened.id), sent.length]).toEqual([['pending', false, 1], 2]);
		});
	});

	describe('a saved address', () => {
		const withHome = async () => {
			const { id } = await customer();
			await copy().addAddress(id, HOME);
			await copy().addAddress(id, { ...HOME, label: 'Office', isDefault: true });
			return copy().open(id);
		};
		const kept = async (id: string) => {
			const home = (await copy().open(id)).addresses.find((row) => row.label === 'Home');
			return [home?.line1, home?.isDefault];
		};

		it('keeps the street the first one corrected, when the second one saves the popup opened before', async () => {
			const opened = await withHome();
			await copy().saveAddress(opened, '14 Lake Road');
			await expect(copy().saveAddress(opened, '12 Lake Road, second floor')).rejects.toMatchObject(OLDER);
			expect(await kept(opened.id)).toEqual(['14 Lake Road', false]);
			expect((await lines(opened.id)).filter((action) => action === 'customer.address.update')).toHaveLength(1);
		});

		it('takes one of two saves of it at the same moment', async () => {
			for (let round = 0; round < 4; round += 1) {
				const opened = await withHome();
				const typed = ['14 Lake Road', '16 Lake Road'];
				const saves = await raceAtOnce(2, (index) => copy().saveAddress(opened, typed[index] ?? ''));
				const won = saves.filter((save) => save.ok);
				expect(won).toHaveLength(1);
				expect(saves.find((save) => !save.ok)?.error).toMatchObject(OLDER);
				expect(await kept(opened.id)).toEqual([typed[won[0]?.index ?? 0], false]);
			}
		});

		it('made the default while its street is saved ends with both', async () => {
			for (let round = 0; round < 6; round += 1) {
				const opened = await withHome();
				const saves = await raceAtOnce(2, (index) =>
					index === 0 ? copy().makeDefault(opened) : copy().saveAddress(opened, '14 Lake Road', true),
				);
				// The radio sends no street, so it always goes through; the popup may find itself the older one.
				expect(saves[0]?.ok).toBe(true);
				expect(await kept(opened.id)).toEqual([saves[1]?.ok ? '14 Lake Road' : '12 Lake Road', true]);
			}
		});
	});

	it('goes through when the customer only signed in meanwhile', async () => {
		const opened = await customer();
		await new MongoCustomerAuthRepository().recordSuccessfulLogin(opened.id, new Date().toISOString());

		const saved = await copy().save(opened.id, form(opened, { displayName: 'Ananya Dutta' }));

		expect(saved.displayName).toBe('Ananya Dutta');
		expect(saved.updatedAt).not.toBe(opened.updatedAt);
		expect(await lines(opened.id)).toEqual(['customer.update']);
	});
});
