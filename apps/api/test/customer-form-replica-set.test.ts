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
	const none = {} as never;
	const directory = new AdminCustomersService(
		customers,
		none,
		none,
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
		new ContactChangeNotices(
			new WaitingMessages(new MongoWaitingMessageRepository()),
			notifications,
			customers,
			new MongoPendingContactChangeRepository(),
			audit,
		),
	);
	const offered = { refuseAddress: async () => undefined };
	const book = new AddressBookService(geo as never, customers, offered, transactions, log);
	const route = new AdminCustomersController(directory, lifecycle, book);
	const addresses = new AdminCustomerAddressBookController(book, customers);
	const staff = { userId: 'adm_1', sessionId: 's1', audience: 'admin', permissions: [] } as never;
	return {
		open: (id: string) => route.get(id),
		save: (id: string, form: UpdateCustomerRequest) => route.update(id, form, staff, { id: 'req-1' } as never),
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
		await Promise.all([CustomerModel.syncIndexes(), AuditLogModel.syncIndexes()]);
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
