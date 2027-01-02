import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	CustomerModel,
	getMongoose,
	MongoAdminOrderRepository,
	MongoGiftCardRepository,
	MongoPaymentRequestRepository,
	WaitingMessageModel,
} from '@saha-textile/adapters-db-mongo';
import { GiftCard, Order, PaymentRequest } from '@saha-textile/contracts';
import type { NotificationMessage, NotificationPort } from '@saha-textile/core-domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { PaymentRequestsService } from '../src/admin-orders/payment-requests.service';
import type { GiftCardCodes } from '../src/gift-cards/gift-card-codes';
import { GIFT_CARD_CODES } from '../src/gift-cards/gift-card-tokens';
import { NOTIFICATION_PORT } from '../src/infra/tokens';
import { WaitingMessages } from '../src/infra/waiting-messages';
import { canRun, OWNER_ID, service, shutDown } from './accuracy/boot';
import { ask, copiesOn, signIn, type SignedIn } from './accuracy/over-http';
import { formKey, type Save, savesOnce } from './accuracy/saves-once';
import { type Asked, messagesOfACopy } from './message-copies';
import { wholeRound } from './waiting-messages-copy';

/**
 * Messages staff send again with a button: each press sends one, however often its request arrives and to whichever copy
 * of the API, and one saved by a copy that stops is sent by another. The sender and its send record are the real ones;
 * what MSG91 would be asked lands in `asked`.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_once_messages_test -- pnpm --filter @saha-textile/api exec vitest run test/once-messages-replica-set.test.ts
 */
const DATABASE = 'saha_textile_once_messages_test';
const at = '2026-12-31T06:00:00.000Z';

describe.skipIf(!canRun())('messages sent again with a button', { timeout: 90_000 }, () => {
	let copies: [NestFastifyApplication, NestFastifyApplication];
	let person: SignedIn;
	const asked: Asked[] = [];
	let made = 0;
	const next = () => (made += 1);

	beforeAll(async () => {
		copies = (await copiesOn(DATABASE, 2)) as typeof copies;
		const { notifications } = messagesOfACopy(asked);
		for (const copy of copies)
			vi.spyOn(copy.get<NotificationPort>(NOTIFICATION_PORT, { strict: false }), 'send').mockImplementation(
				(message: NotificationMessage) => notifications.send(message),
			);
		person = await signIn(copies[0], OWNER_ID);
	}, 300_000);
	beforeEach(() => void asked.splice(0));
	afterAll(async () => {
		vi.restoreAllMocks();
		await getMongoose().connection.dropDatabase();
		await copies[1].close();
		await shutDown(copies[0]);
	});

	/** A customer whose account waits for its activation link. */
	const pending = async (): Promise<Save> => {
		const id = `cus_${next()}`;
		await CustomerModel.create({
			_id: id,
			email: `${id}@example.test`,
			displayName: 'Rina Das',
			status: 'pending',
		} as never);
		return {
			url: `/admin/customers/${id}/activation/resend`,
			body: { activationChannels: ['email'], expectedUpdatedAt: null },
		};
	};

	/** An order that is still owed, and the payment request that asks for it. */
	const owed = async (): Promise<Save> => {
		const id = `ord_${next()}`;
		await new MongoAdminOrderRepository().create(
			Order.parse({
				id,
				orderNumber: `ST-${id}`,
				currency: 'INR',
				lines: [
					{
						lineId: `${id}_1`,
						productId: 'p_1',
						title: { en: 'Tant Saree' },
						sku: 'ST-1',
						quantity: 1,
						unitPriceINR: 900,
						unitPricePaid: 900,
						lineTotalINR: 900,
						lineTotalPaid: 900,
					},
				],
				subtotalINR: 900,
				subtotalPaid: 900,
				totalINR: 900,
				totalPaid: 900,
				status: 'awaiting_payment',
				paymentStatus: 'unpaid',
				channel: 'admin',
				buyer: { kind: 'person', customerId: 'cus_1', name: 'Rina Das', email: 'rina@example.test' },
				createdAt: at,
			}),
			null,
		);
		await new MongoPaymentRequestRepository().save(
			PaymentRequest.parse({
				id: `req_${id}`,
				orderId: id,
				number: `ST-${id}/Q1`,
				gateway: 'ccavenue',
				currency: 'INR',
				amount: 900,
				amountINR: 900,
				rateFromINR: 1,
				markupPercent: 0,
				gatewayRequestId: null,
				gatewayUrl: 'https://payit.example.test/1',
				tokenHash: `hash_${id}`,
				sentTo: { email: 'rina@example.test', mobile: null },
				expiresAt: '2099-01-01T00:00:00.000Z',
				status: 'active',
				createdBy: OWNER_ID,
				createdAt: at,
			}),
		);
		return { url: `/admin/orders/${id}/requests/req_${id}/send`, body: { channel: 'email' } };
	};

	/** A gift card its recipient had before, and hasn't added yet. */
	const given = async (): Promise<Save> => {
		const id = `gc_${next()}`;
		const codes = copies[0].get<GiftCardCodes>(GIFT_CARD_CODES, { strict: false });
		const code = codes.newCode();
		await new MongoGiftCardRepository().insertCard(
			GiftCard.parse({
				id,
				last4: code.slice(-4),
				kind: 'sold',
				status: 'not_added',
				amountINR: 500,
				amount: 500,
				designId: null,
				orderId: null,
				orderNumber: null,
				lineId: id,
				boughtBy: null,
				delivery: 'send',
				recipientName: 'Riya',
				recipientEmail: 'riya@example.test',
				sentAt: at,
				soldOn: '2026-12-31',
				expiresOn: '2099-12-31',
				leftINR: 500,
				createdAt: at,
				updatedAt: at,
			}),
			{ codeHash: codes.hash(code), codeSealed: codes.seal(code) },
		);
		return { url: `/admin/gift-cards/${id}/resend` };
	};

	const withBody = (body: unknown) => (save: Save) => ({ ...save, body });

	savesOnce(
		() => ({ copies, person }),
		[
			{
				route: 'POST /admin/customers/:customerId/activation/resend',
				make: pending,
				changed: withBody({ activationChannels: ['email', 'sms'], expectedUpdatedAt: null }),
				// The customer has no mobile.
				refused: withBody({ activationChannels: ['sms'], expectedUpdatedAt: null }),
			},
			{
				route: 'POST /admin/orders/:id/requests/:requestId/send',
				make: owed,
				changed: withBody({ channel: 'sms' }),
				refused: withBody({ channel: 'sms' }),
				underWay: ['status'],
			},
			{ route: 'POST /admin/gift-cards/:id/resend', make: given },
		],
	);

	const press = (copy: 0 | 1, save: Save, headers = formKey()) =>
		ask(copies[copy], person, { ...save, method: 'POST', headers });
	const kinds = [
		['a customer’s activation link', 'customer_activation', pending],
		['a payment request', 'order_payment_link', owed],
		['a gift card', 'gift_card_received', given],
	] as const;

	describe.each(kinds)('%s', (_what, template, make) => {
		const sent = () => asked.map((message) => message.template);

		it('goes once for a press that reached two copies, and again when it is pressed again', async () => {
			const [save, key] = [await make(), formKey()];
			const both = await raceAtOnce(2, (copy) => press(copy as 0 | 1, save, key));
			expect(both.map((run) => run.ok && run.value.refusal)).toEqual([null, null]);
			await press(1, save, key);
			expect(sent()).toEqual([template]);
			expect((await press(0, save)).refusal).toBeNull();
			expect(sent()).toEqual([template, template]);
			expect(await WaitingMessageModel.countDocuments({})).toBe(0);
		});

		it('goes from another copy when the one that saved it stops', async () => {
			const save = await make();
			const notifications = copies[0].get<NotificationPort>(NOTIFICATION_PORT, { strict: false });
			const list = copies[0].get(WaitingMessages, { strict: false });
			// Neither its sending nor its leaving the list is reached.
			const stopped = new Error('the server stopped');
			vi.mocked(notifications.send).mockRejectedValueOnce(stopped);
			const done = vi.spyOn(list, 'done').mockResolvedValueOnce(undefined);
			await press(0, save);
			done.mockRestore();
			expect([sent(), await WaitingMessageModel.countDocuments({})]).toEqual([[], 1]);
			await WaitingMessageModel.updateMany({}, { $set: { heldUntil: new Date(0) } });
			await copies[1].get(WaitingMessages, { strict: false }).round(wholeRound);
			expect([sent(), await WaitingMessageModel.countDocuments({})]).toEqual([[template], 0]);
		});
	});

	it('is one message when two people send a payment request at the same moment', async () => {
		const save = await owed();
		// Each has read the request, and nothing sent yet, before the other saves.
		const reached: (() => void)[] = [];
		const together = new Promise<void>((open) => reached.push(open));
		const spies = copies.map((copy) => {
			const requests = service(copy, PaymentRequestsService);
			const look = requests.messagePreview.bind(requests);
			return vi.spyOn(requests, 'messagePreview').mockImplementation(async (...args) => {
				if (reached.push(() => undefined) === 3) reached[0]?.();
				await together;
				return look(...args);
			});
		});
		const both = await raceAtOnce(2, (copy) => press(copy as 0 | 1, save));
		for (const spy of spies) spy.mockRestore();
		expect(both.map((run) => run.ok && run.value.refusal)).toEqual([null, null]);
		expect(asked).toHaveLength(1);
	});
});
