import { resolve } from 'node:path';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { getMongoose, MongoAuditLogRepository } from '@saha-textile/adapters-db-mongo';
import type { Customer } from '@saha-textile/contracts';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { canRun, OWNER_ID, shutDown } from './accuracy/boot';
import { type Answer, ask, copiesOn, signIn, type SignedIn } from './accuracy/over-http';
import { formKey, savesOnce } from './accuracy/saves-once';

/**
 * A new customer and the addresses typed on the form are one save, on two copies of the API over one database: all of it
 * is there, with a line in the edit log for each address, or nothing is.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_new_customer_addresses_test -- pnpm --filter @saha-textile/api exec vitest run test/new-customer-addresses-replica-set.test.ts
 */
const DATABASE = 'saha_textile_new_customer_addresses_test';
const CUSTOMERS = '/admin/customers';

describe.skipIf(!canRun())('a new customer saved with their addresses', { timeout: 90_000 }, () => {
	let copies: [NestFastifyApplication, NestFastifyApplication];
	let person: SignedIn;
	let made = 0;

	beforeAll(async () => {
		// The browser tests' small country files: without them the API reads the bucket's.
		process.env.GEO_DATA_DIR = resolve(__dirname, '../../../e2e/fixtures/geo');
		copies = (await copiesOn(DATABASE, 2)) as typeof copies;
		person = await signIn(copies[0], OWNER_ID);
	}, 300_000);
	afterEach(() => vi.restoreAllMocks());
	afterAll(async () => {
		await getMongoose().connection.dropDatabase();
		await copies[1].close();
		await shutDown(copies[0]);
	});

	const address = (label: string, more: object = {}) => ({
		...{ label, fullName: 'Priya Sharma', line1: '10 Sample Street', city: 'Kolkata', state: 'West Bengal' },
		...{ subdivisionCode: 'WB', postalCode: '700016', countryCode: 'IN', isDefault: false },
		...{ mobile: { countryCallingCode: '91', number: '9830012345' }, ...more },
	});
	/** A customer nobody has added yet, with two addresses, the second one the default. */
	const form = (more: object = {}) => {
		made += 1;
		return {
			displayName: 'Priya Sharma',
			email: `priya${made}@example.test`,
			phone: `+9198310${10_000 + made}`,
			activationChannels: ['email'],
			addresses: [address('Home'), address('Shop', { isDefault: true })],
			...more,
		};
	};
	const add = (copy: 0 | 1, body: object, headers = formKey()) =>
		ask(copies[copy], person, { url: CUSTOMERS, body, headers });
	const kept = (collection: string, filter: object) =>
		getMongoose().connection.db?.collection(collection).countDocuments(filter);
	/** How much there is of each thing such a save writes: the customer, the lines in the edit log, the links, their messages. */
	const everything = () =>
		Promise.all(['customers', 'auditLogs', 'passwordResetTokens', 'waitingMessages'].map((name) => kept(name, {})));
	const lines = (customer: Customer) => kept('auditLogs', { action: 'customer.address.add', entityId: customer.id });
	const pathsOf = ({ body }: Answer) =>
		(body as { error: { issues: { path: string[]; code: string }[] } }).error.issues.map(({ path, code }) => [
			path.join('.'),
			code,
		]);

	savesOnce(
		() => ({ copies, person }),
		[
			{
				route: 'POST /admin/customers',
				make: () => ({ url: CUSTOMERS, body: form() }),
				changed: (save) => ({ ...save, body: { ...(save.body as object), displayName: 'Priya Sen' } }),
				refused: (save) => ({ ...save, body: { ...(save.body as object), addresses: [address('')] } }),
			},
		],
	);

	it('saves both addresses with the customer, one of them the default, each with its line in the edit log', async () => {
		const { status, body } = await add(0, form());
		expect(status).toBe(201);
		const { body: read } = await ask(copies[1], person, {
			method: 'GET',
			url: `${CUSTOMERS}/${(body as Customer).id}`,
		});
		const customer = read as Customer;
		expect(customer.addresses).toMatchObject([
			{ label: 'Home', gstStateCode: '19', phone: '+91 9830012345', isDefault: false },
			{ label: 'Shop', isDefault: true },
		]);
		expect(await lines(customer)).toBe(2);
	});

	it('leaves nothing behind when it stops between the customer and the second address’s line', async () => {
		const [body, key, before] = [form(), formKey(), await everything()];
		const audit = new MongoAuditLogRepository();
		const write = audit.append.bind(audit);
		vi.spyOn(MongoAuditLogRepository.prototype, 'append')
			.mockImplementationOnce(write)
			.mockRejectedValueOnce(new Error('the server stopped'));
		expect((await add(0, body, key)).status).toBe(500);
		vi.restoreAllMocks();
		expect(await everything()).toEqual(before);
		// The same press again, on another copy: all of it is there.
		const again = await add(1, body, key);
		expect(again).toMatchObject({ status: 201, body: { addresses: [{ label: 'Home' }, { label: 'Shop' }] } });
		expect(await lines(again.body as Customer)).toBe(2);
	});

	it('leaves nothing behind when the last address is refused, and names its box', async () => {
		const before = await everything();
		const wrong = { postalCode: '7000', mobile: { countryCallingCode: '91', number: '98300' } };
		const body = form({ addresses: [address('Home'), address('Shop', wrong)] });
		const key = formKey();
		const refused = await add(0, body, key);
		expect(refused.status).toBe(400);
		expect(pathsOf(refused)).toEqual([
			['addresses.1.postalCode', 'postal_code_shape'],
			['addresses.1.mobile', 'mobile_india_ten_digits'],
		]);
		expect(await everything()).toEqual(before);
		// Corrected on the same form, it is saved.
		expect((await add(0, { ...body, addresses: [address('Home'), address('Shop')] }, key)).status).toBe(201);
	});

	it('adds one of two customers typed with one phone at the same moment, with its own addresses only', async () => {
		for (let round = 0; round < 5; round += 1) {
			const phone = `+9198320${10_000 + round}`;
			const forms = ['Home', 'Shop'].map((label) => form({ phone, addresses: [address(label)] }));
			const lineCount = Number(await kept('auditLogs', { action: 'customer.address.add' }));
			const both = await raceAtOnce(2, (copy) => add(copy as 0 | 1, forms[copy] as object));
			const answers = await Promise.all(
				both.map((run) => (run.ok ? run.value : Promise.reject(run.error as Error))),
			);
			const [won, lost] = [201, 400].map((status) => answers.find((answer) => answer.status === status));
			expect(pathsOf(lost as Answer)).toEqual([['phone', 'customer_identifier_taken']]);
			expect(await kept('customers', { phone })).toBe(1);
			expect((won?.body as Customer).addresses).toHaveLength(1);
			expect(await kept('auditLogs', { action: 'customer.address.add' })).toBe(lineCount + 1);
		}
	});
});
