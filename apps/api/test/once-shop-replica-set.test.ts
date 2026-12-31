import { resolve } from 'node:path';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Order } from '@saha-textile/contracts';
import {
	ContactMessageModel,
	CustomerModel,
	getMongoose,
	MongoAdminOrderRepository,
	ProductQuestionModel,
} from '@saha-textile/adapters-db-mongo';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { CatalogRateLimit } from '../src/catalog/catalog-rate-limit';
import { ContactMessagesService } from '../src/mailboxes/contact-messages.service';
import { canRun, service, shutDown } from './accuracy/boot';
import { addCatalogue } from './accuracy/catalogue';
import { ask, copiesOn, GUEST, signIn, type SignedIn } from './accuracy/over-http';
import { formKey, type Save, savesOnce } from './accuracy/saves-once';

/**
 * What a shopper saves (an address, a review, a question, a message to the shop) is saved once, however often its form is
 * sent and to whichever copy of the API (`savesOnce`). A visitor who has not signed in is told no more than that it came.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_once_shop_test -- pnpm --filter @saha-textile/api exec vitest run test/once-shop-replica-set.test.ts
 */
const DATABASE = 'saha_textile_once_shop_test';

const HOME = {
	fullName: 'Priya Sharma',
	line1: '10 Sample Street',
	city: 'Kolkata',
	state: 'West Bengal',
	subdivisionCode: 'WB',
	postalCode: '700016',
	countryCode: 'IN',
	mobile: { countryCallingCode: '91', number: '9830012345' },
};

describe.skipIf(!canRun())('saves of the shop', { timeout: 90_000 }, () => {
	let copies: [NestFastifyApplication, NestFastifyApplication];
	let person: SignedIn;
	let made = 0;
	const next = () => (made += 1);
	const deliver = vi.fn(async (_id: string) => null);

	beforeAll(async () => {
		// The browser tests' small country files: without them the API reads the bucket's.
		process.env.GEO_DATA_DIR = resolve(__dirname, '../../../e2e/fixtures/geo');
		copies = (await copiesOn(DATABASE, 2)) as typeof copies;
		for (const copy of copies) {
			// Placing a message in the mailbox comes after its answer, and how often one may write is another test's.
			vi.spyOn(service(copy, ContactMessagesService), 'deliver').mockImplementation(deliver);
			vi.spyOn(service(copy, CatalogRateLimit), 'enforce').mockResolvedValue();
		}
		await addCatalogue();
		await CustomerModel.create({
			_id: 'cus_1',
			email: 'priya@example.test',
			displayName: 'Priya Sharma',
			status: 'active',
		} as never);
		await new MongoAdminOrderRepository().create(
			Order.parse({
				id: 'ord_1',
				orderNumber: 'ST-1',
				userId: 'cus_1',
				currency: 'INR',
				lines: Array.from({ length: 20 }, (_, at) => ({
					lineId: `line_${at}`,
					productId: `prd_bought_${at}`,
					title: { en: 'Tant saree' },
					sku: `TNT-${at}`,
					quantity: 1,
					unitPriceINR: 1_000,
					unitPricePaid: 1_000,
					lineTotalINR: 1_000,
					lineTotalPaid: 1_000,
				})),
				subtotalINR: 20_000,
				subtotalPaid: 20_000,
				totalINR: 20_000,
				totalPaid: 20_000,
				status: 'delivered',
				createdAt: new Date().toISOString(),
			}),
			null,
		);
		person = await signIn(copies[0], 'cus_1', 'storefront');
	}, 300_000);
	afterAll(async () => {
		vi.restoreAllMocks();
		await getMongoose().connection.dropDatabase();
		await copies[1].close();
		await shutDown(copies[0]);
	});

	const withBody = (save: Save, change: object): Save => ({ ...save, body: { ...(save.body as object), ...change } });
	const savedAddress = () => ({ ...HOME, label: `Home ${next()}`, isDefault: false });
	const question = () => ({
		productSlug: 'acc-tant',
		question: `Is the border woven? ${next()}`,
		askerName: 'Priya',
		askerEmail: 'priya@example.test',
	});
	const message = () => ({
		name: 'Priya Sharma',
		email: 'priya@example.test',
		subject: 'Blouse size',
		message: `Does the blouse come in size 40? ${next()}`,
		elapsedMs: 20_000,
	});
	let bought = 0;

	savesOnce(
		() => ({ copies, person }),
		[
			{
				route: 'POST /storefront/account/addresses',
				make: () => ({ url: '/storefront/account/addresses', body: savedAddress() }),
				changed: (save) => withBody(save, { city: 'Howrah' }),
				refused: (save) => withBody(save, { line1: '' }),
			},
			{
				route: 'POST /storefront/account/address-book',
				make: () => ({ url: '/storefront/account/address-book', body: savedAddress() }),
				changed: (save) => withBody(save, { city: 'Howrah' }),
				refused: (save) => withBody(save, { line1: '' }),
			},
			{
				route: 'POST /storefront/reviews',
				make: () => ({
					url: '/storefront/reviews',
					body: { productId: `prd_bought_${(bought += 1)}`, orderId: 'ord_1', rating: 5, body: 'Lovely' },
				}),
				changed: (save) => withBody(save, { rating: 4 }),
				refused: (save) => withBody(save, { orderId: 'ord_of_someone_else' }),
			},
			{
				route: 'POST /catalog/questions',
				make: () => ({ url: '/catalog/questions', body: question() }),
				changed: (save) => withBody(save, { askerName: 'Priya S.' }),
				refused: (save) => withBody(save, { productSlug: 'not-sold-here' }),
			},
			{
				route: 'POST /storefront/contact-messages',
				make: () => ({ url: '/storefront/contact-messages', body: message() }),
				changed: (save) => withBody(save, { subject: 'Blouse sizes' }),
				refused: (save) => withBody(save, { message: 'Too short' }),
			},
		],
	);

	it('tells a visitor who asks again that the question waits, and not which one it is', async () => {
		const [headers, save] = [formKey(), { url: '/catalog/questions', body: question() }];
		const first = await ask(copies[0], GUEST, { ...save, headers });
		expect(first.refusal).toBeNull();
		expect((await ask(copies[1], GUEST, { ...save, headers })).body).toEqual({ status: 'pending' });
		expect(await ProductQuestionModel.countDocuments({ question: save.body.question })).toBe(1);
	});

	it('takes a message for the same one however long the form has been open since, and hands it on once', async () => {
		const [headers, body] = [formKey(), message()];
		deliver.mockClear();
		for (const [copy, elapsedMs] of [
			[0, 20_000],
			[1, 45_000],
		] as const)
			expect(
				await ask(copies[copy], GUEST, {
					url: '/storefront/contact-messages',
					body: { ...body, elapsedMs },
					headers,
				}),
			).toMatchObject({ status: 202, body: { accepted: true } });
		expect(await ContactMessageModel.countDocuments({ message: body.message })).toBe(1);
		expect(deliver).toHaveBeenCalledTimes(1);
	});

	it('keeps one message, and one question, for the same words sent from a second form', async () => {
		const [mail, asked] = [message(), question()];
		for (const copy of copies) {
			for (const save of [
				{ url: '/storefront/contact-messages', body: mail },
				{ url: '/catalog/questions', body: asked },
			])
				expect((await ask(copy, GUEST, { ...save, headers: formKey() })).refusal).toBeNull();
		}
		expect(await ContactMessageModel.countDocuments({ message: mail.message })).toBe(1);
		expect(await ProductQuestionModel.countDocuments({ question: asked.question })).toBe(1);
	});

	it('answers a machine that fills the form like a person, and keeps nothing of it', async () => {
		const save = { url: '/storefront/contact-messages', body: { ...message(), website: 'http://spam.test' } };
		expect(await ask(copies[0], GUEST, { ...save, headers: formKey() })).toMatchObject({
			status: 202,
			body: { accepted: true },
		});
		expect(await ContactMessageModel.countDocuments({ message: save.body.message })).toBe(0);
	});
});
