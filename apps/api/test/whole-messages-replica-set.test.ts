import { randomUUID } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	CustomerModel,
	DATA_MIGRATIONS,
	getMongoose,
	InsightOrderChangeModel,
	MongoAdminOrderRepository,
	MongoCustomerAuthRepository,
	MongoOrderPaymentRepository,
	MongoPasswordResetTokenRepository,
	MongoPaymentAttemptRepository,
	MongoProductQuestionRepository,
	MongoShipmentRepository,
	MongoWaitingMessageRepository,
	OrderModel,
	StaffIdReservationModel,
	SYSTEM_ROLE_IDS,
	WaitingMessageModel,
} from '@saha-textile/adapters-db-mongo';
import {
	AdminInviteRequest,
	BusinessReceiptWrite,
	BusinessWrite,
	CreateCustomerRequest,
	ManualPaymentWrite,
	MarkPaymentReceivedWrite,
	MoneyLandingWrite,
	OpenOrderClose,
	Order,
	OrderPayment,
	ParcelStatusWrite,
	ParcelWrite,
	PaymentAttempt,
	ProductQuestion,
	Shipment,
	StatusChangeWrite,
} from '@saha-textile/contracts';
import type { NotificationMessage, NotificationPort, PaymentReport } from '@saha-textile/core-domain';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AdminCustomersService } from '../src/admin/admin-customers.service';
import { CustomerLifecycleService } from '../src/admin/customer-lifecycle.service';
import { AdminOrdersService } from '../src/admin-orders/admin-orders.service';
import { BusinessReceiptsService } from '../src/admin-orders/business-receipts.service';
import { LateOrderNotices } from '../src/admin-orders/late-order-notices';
import { OpenOrdersService } from '../src/admin-orders/open-orders.service';
import { AdminInviteService } from '../src/auth/admin-invite.service';
import { AuthService } from '../src/auth/auth.service';
import { ContentService } from '../src/catalog/content.service';
import { NewsletterService } from '../src/consent/newsletter.service';
import { NOTIFICATION_PORT } from '../src/infra/tokens';
import { WaitingMessages } from '../src/infra/waiting-messages';
import { MoneyLandingService } from '../src/ledger/money-landing';
import { BusinessesService } from '../src/orders-setup/businesses.service';
import { ShippingAdminService } from '../src/shipping/shipping-admin.service';
import { ShopPaymentsService } from '../src/shop-checkout/shop-payments.service';
import { ContactChangeService } from '../src/storefront/contact-change.service';
import { WorklistService } from '../src/payroll/worklist';
import { bootOn, canRun, owner, OWNER_ID, service, shutDown } from './accuracy/boot';
import { addCatalogue, CATALOGUE } from './accuracy/catalogue';
import { nothingOfItStays } from './accuracy/line-with-step';
import { oneStore } from './accuracy/one-store';
import { keepRows } from './accuracy/over-http';
import { wholeRound } from './waiting-messages-copy';

/**
 * A change and the message it tells, on the whole API and the replica set: a server that stops at writing the message
 * down leaves nothing of the change, and one that stops after the change leaves its message, which the next round sends.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_whole_messages_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/whole-messages-replica-set.test.ts
 */
const DATABASE = 'saha_textile_whole_messages_test';
const { tant } = CATALOGUE;
const NOW = new Date('2026-08-20T06:00:00.000Z');
const PASSWORD = 'the-old-harbour-tram-4';
const clerk = { id: OWNER_ID, name: 'Owner' };

describe.skipIf(!canRun())('a change and the message it tells are one step', { timeout: 120_000 }, () => {
	let app: NestFastifyApplication;
	let made = 0;
	/** While it is, no message leaves this server: it stopped right after the step. */
	let stopped = false;
	let sent: NotificationMessage[] = [];
	const orders = new MongoAdminOrderRepository();
	const at = <T>(type: abstract new (...args: never[]) => T): T => service(app, type);

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		await keepRows();
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(NOW);
		at(LateOrderNotices).onModuleInit();
		const { bankId } = await oneStore(app, '2026-04-01');
		await at(MoneyLandingService).save(
			MoneyLandingWrite.parse({ receivedByBank: bankId, expectedUpdatedAt: null }),
			OWNER_ID,
		);
		await addCatalogue();
	}, 240_000);
	beforeEach(() => {
		[stopped, sent] = [false, []];
		vi.spyOn(app.get<NotificationPort>(NOTIFICATION_PORT, { strict: false }), 'send').mockImplementation(
			async (message) => {
				if (stopped) throw new Error('the server stopped before it sent anything');
				sent.push(message);
				return { status: 'sent', providerMessageId: null, outboxEntryId: `out_${sent.length}` };
			},
		);
	});
	afterEach(() => vi.restoreAllMocks());
	afterAll(async () => {
		vi.useRealTimers();
		if (app) await getMongoose().connection.dropDatabase();
		await shutDown(app);
	});

	/**
	 * `change` is sent the same way each time: stopped as it writes the message down, nothing stays but what `apart`
	 * names; stopped after its step, the change stands and its message goes, once, from the next round.
	 */
	async function tells<T>(
		template: string,
		to: string,
		change: () => Promise<T>,
		apart: Parameters<typeof nothingOfItStays>[2] = [],
	): Promise<T> {
		await nothingOfItStays([MongoWaitingMessageRepository.prototype, 'add'], change, apart);
		expect(sent).toEqual([]);
		stopped = true;
		const done = await change();
		stopped = false;
		expect(await WaitingMessageModel.countDocuments({})).toBe(1);
		// Its copy holds it for a minute, on the database's clock.
		await WaitingMessageModel.updateMany({}, { $set: { heldUntil: new Date(0) } });
		await at(WaitingMessages).round(wholeRound);
		expect(sent.map(({ templateKey, destination }) => [templateKey, destination])).toEqual([[template, to]]);
		expect(await WaitingMessageModel.countDocuments({})).toBe(0);
		return done;
	}

	describe('an order', () => {
		const PRIYA = 'priya@example.test';
		async function order(over: Record<string, unknown> = {}): Promise<Order> {
			made += 1;
			const { priceINR } = tant;
			return orders.create(
				Order.parse({
					id: `wm_${made}`,
					orderNumber: `ST-WM-${made}`,
					currency: 'INR',
					lines: [
						{
							lineId: 'l1',
							productId: tant.productId,
							variationId: tant.variantId,
							title: { en: 'Saree' },
							sku: tant.sku,
							quantity: 1,
							unitPriceINR: priceINR,
							unitPricePaid: priceINR,
							lineTotalINR: priceINR,
							lineTotalPaid: priceINR,
							tax: { hsn: tant.hsn },
						},
					],
					subtotalINR: priceINR,
					subtotalPaid: priceINR,
					totalINR: priceINR,
					totalPaid: priceINR,
					status: 'placed',
					paymentStatus: 'unpaid',
					statusTimeline: [{ status: 'placed', at: NOW.toISOString() }],
					buyer: { kind: 'person', name: 'Priya Sharma', email: PRIYA },
					createdAt: NOW.toISOString(),
					...over,
				}),
				null,
			);
		}

		it('cancelled', async () => {
			const { id, revision } = await order();
			await tells('order_cancelled', PRIYA, () =>
				at(AdminOrdersService).changeStatus(
					id,
					StatusChangeWrite.parse({ to: 'cancelled', cancel: { reason: 'customerAsked' }, revision }),
					clerk,
					NOW,
				),
			);
			expect((await orders.findById(id))?.status).toBe('cancelled');
		});

		it('whose payment came in', async () => {
			const { id, revision } = await order();
			await new MongoOrderPaymentRepository().save(
				OrderPayment.parse({
					id: `pay_${id}`,
					orderId: id,
					method: 'bankTransfer',
					state: 'pending',
					amountINR: tant.priceINR,
					currency: 'INR',
					amount: tant.priceINR,
					reference: 'to come',
					receivedOn: null,
					recordedBy: OWNER_ID,
					recordedAt: NOW.toISOString(),
				}),
			);
			await tells('payment_receipt', PRIYA, () =>
				at(AdminOrdersService).markReceived(
					id,
					`pay_${id}`,
					MarkPaymentReceivedWrite.parse({ reference: 'UTR 4411', receivedOn: '2026-08-20', revision }),
					clerk,
					NOW,
				),
			);
		});

		it('whose payment staff recorded', async () => {
			const { id, revision } = await order();
			const paid = { method: 'bankTransfer', amountINR: 500, reference: 'UTR 4412', receivedOn: '2026-08-20' };
			await tells('payment_receipt', PRIYA, () =>
				at(AdminOrdersService).recordPayment(id, ManualPaymentWrite.parse({ ...paid, revision }), clerk, NOW),
			);
			expect(sent[0]?.variables).toMatchObject({ amount: '₹500', method_line: 'Bank transfer · ref UTR 4412' });
		});

		/** An order on its way with one piece of its first parcel. */
		async function onItsWay(over: Record<string, unknown> = {}) {
			const { id, revision } = await order({ status: 'shipped', ...over });
			await new MongoShipmentRepository().save(
				Shipment.parse({
					id: `shp_${id}`,
					orderId: id,
					number: `ST-WM-${made}/P1`,
					lineIds: ['l1'],
					pieces: [{ lineId: 'l1', quantity: 1 }],
					mode: 'manual',
					courierName: 'DTDC',
					trackingNumber: 'D475',
					shippedOn: '2026-08-20',
					status: 'shipped',
					createdBy: null,
					createdAt: NOW.toISOString(),
				}),
			);
			return { id, revision };
		}

		it('whose second parcel left', async () => {
			const { priceINR, productId, variantId, sku, hsn } = tant;
			const lineTotal = priceINR * 2;
			const { id, revision } = await onItsWay({
				lines: [
					{
						lineId: 'l1',
						productId,
						variationId: variantId,
						title: { en: 'Saree' },
						sku,
						quantity: 2,
						unitPriceINR: priceINR,
						unitPricePaid: priceINR,
						lineTotalINR: lineTotal,
						lineTotalPaid: lineTotal,
						tax: { hsn },
					},
				],
			});
			const shipped = { courierName: 'India Post', trackingNumber: 'EE 2', shippedOn: '2026-08-20' };
			await tells('order_shipped', PRIYA, () =>
				at(AdminOrdersService).addParcel(
					id,
					ParcelWrite.parse({ shipped: { ...shipped, lineIds: ['l1'] }, revision }),
					clerk,
					NOW,
				),
			);
			// The parcel that left, and not the first one.
			expect(sent[0]?.variables).toMatchObject({ courier_name: 'India Post', tracking_number: 'EE 2' });
		});

		it('whose parcel arrived', async () => {
			const { id, revision } = await onItsWay();
			await tells('order_delivered', PRIYA, () =>
				at(AdminOrdersService).moveParcel(
					id,
					`shp_${id}`,
					ParcelStatusWrite.parse({ to: 'delivered', deliveredOn: '2026-08-20', revision }),
					clerk,
					NOW,
				),
			);
		});

		it('closed onto a business’s account, and the receipt that settles it', async () => {
			await DATA_MIGRATIONS.find((row) => row.id.startsWith('0010'))?.up();
			vi.spyOn(at(ShippingAdminService), 'tryCart').mockResolvedValue({
				status: 'priced',
				zone: 'domestic',
				amountINR: 100,
				groups: [],
				lines: [],
			} as never);
			const accounts = 'accounts@nila.example.test';
			const { id: businessId } = await at(BusinessesService).create(
				BusinessWrite.parse({
					legalName: 'Nila Traders',
					businessType: 'other',
					kind: 'unregistered',
					stateCode: '19',
					registeredAddress: { line: '10 Sample Street', city: 'Kolkata', pin: '700016' },
					contacts: [{ name: 'Nila Roy', email: accounts, isAccounts: true }],
					sellsToUs: false,
					customer: { zoneId: 'zone_retail', creditLimitINR: 50_000, creditDays: 30 },
				}),
				OWNER_ID,
				true,
				true,
			);
			const address = {
				fullName: 'Nila Traders',
				line1: '10 Sample Street',
				city: 'Kolkata',
				state: 'West Bengal',
				stateCode: '19',
				postalCode: '700016',
				country: 'IN',
			};
			const { id, revision, orderNumber } = await order({
				status: 'open',
				statusTimeline: [],
				placedWith: 'keepOpen',
				channel: 'admin',
				buyer: { kind: 'business', businessId, name: 'Nila Traders', email: PRIYA },
				addresses: { billing: address, delivery: address },
			});
			await tells('order_confirmed', PRIYA, () =>
				at(OpenOrdersService).close(id, OpenOrderClose.parse({ then: 'toAccount', revision }), clerk, NOW),
			);
			sent = [];
			const paid = { method: 'bankTransfer', amountINR: 990, reference: 'UTR 4413', receivedOn: '2026-08-20' };
			await tells('payment_receipt', accounts, () =>
				at(BusinessReceiptsService).record(businessId, BusinessReceiptWrite.parse(paid), clerk),
			);
			expect(sent[0]?.variables).toMatchObject({
				name: 'Nila Traders',
				amount: '₹990',
				method_line: 'Bank transfer · ref UTR 4413',
				received_on: '20 Aug 2026',
				for_line: `Order ${orderNumber}`,
				balance_line: 'Balance on your account: ₹1,000.',
			});
		});

		describe('paid on the shop', () => {
			let answer: Partial<PaymentReport> = {};
			/** The order at the shop's payment step, and what asks CCAvenue about its attempt. */
			async function checkout() {
				const { id } = await order({
					status: 'awaiting_payment',
					statusTimeline: [],
					// Its piece is still kept for it, so the payment places it.
					holdUntil: '2026-08-20T06:15:00.000Z',
				});
				const attempt = await new MongoPaymentAttemptRepository().save(
					PaymentAttempt.parse({
						id: `STWM${made}-1`,
						orderId: id,
						gateway: 'ccavenue',
						currency: 'INR',
						amountMinor: tant.priceINR * 100,
						amountINR: tant.priceINR,
						state: 'pending',
						createdAt: NOW.toISOString(),
						updatedAt: NOW.toISOString(),
					}),
				);
				return { id, ask: () => at(ShopPaymentsService).settle(attempt, undefined, NOW) };
			}
			let real: unknown;
			beforeEach(() => {
				const shop = at(ShopPaymentsService) as unknown as Record<string, unknown>;
				real = shop['gateways'];
				shop['gateways'] = {
					inr: {
						gateway: 'ccavenue',
						fetchPaymentStatus: async ({ attemptId }: { attemptId: string }) => ({
							gateway: 'ccavenue',
							attemptId,
							gatewayReference: `3130${attemptId}`,
							state: 'captured',
							amountMinor: tant.priceINR * 100,
							currency: 'INR',
							failureReason: null,
							auditRecord: {},
							...answer,
						}),
					},
					paypal: null,
				};
			});
			afterEach(() => {
				(at(ShopPaymentsService) as unknown as Record<string, unknown>)['gateways'] = real;
				answer = {};
			});

			it('is placed', async () => {
				const { id, ask } = await checkout();
				// The payment not saved is told to staff on the order itself, which is the one thing that stays.
				await tells('order_confirmed', PRIYA, ask, [OrderModel, InsightOrderChangeModel]);
				expect((await orders.findById(id))?.status).toBe('placed');
			});

			it('still waits when the payment failed', async () => {
				answer = { state: 'failed', failureReason: 'refused by the bank' };
				const { id, ask } = await checkout();
				await tells('payment_not_completed', PRIYA, ask);
				expect((await orders.findById(id))?.status).toBe('awaiting_payment');
			});
		});
	});

	describe('who can sign in', () => {
		it('an invitation, and one sent again', async () => {
			const email = 'tuli@example.test';
			const invited = await tells(
				'admin_invite',
				email,
				() =>
					at(AdminInviteService).create({
						request: AdminInviteRequest.parse({
							email,
							firstName: 'Tuli',
							surname: 'Pal',
							roleId: SYSTEM_ROLE_IDS.administrator,
						}),
						invitedByUserId: OWNER_ID,
					}),
				// The staff ID is taken before the step: a number is used up, never given twice.
				[StaffIdReservationModel],
			);
			const [first] = sent;
			sent = [];
			await tells('admin_invite', email, () => at(AdminInviteService).resend(invited.id, OWNER_ID));
			expect(sent[0]?.variables?.['token']).not.toBe(first?.variables?.['token']);
		});

		it('a customer staff add, and the link sent again', async () => {
			const email = 'riya@example.test';
			const added = await tells('customer_activation', email, () =>
				at(AdminCustomersService).create(
					CreateCustomerRequest.parse({
						displayName: 'Riya Sen',
						email,
						phone: '+919830012345',
						activationChannels: ['email'],
					}),
				),
			);
			const [first] = sent;
			sent = [];
			await tells('customer_activation', email, () =>
				at(AdminCustomersService).resendActivation(
					added.id,
					{ activationChannels: ['email'], expectedUpdatedAt: added.updatedAt ?? null },
					OWNER_ID,
				),
			);
			// The link that reaches the customer is the one that works: the older one ended with it.
			const links = new MongoPasswordResetTokenRepository();
			const stored = async (message: NotificationMessage | undefined) =>
				links.findByHash(at(AuthService).hash(String(message?.variables?.['token'])));
			expect(await stored(first)).toMatchObject({ userId: added.id, usableUntil: NOW.toISOString() });
			expect(await stored(sent[0])).toMatchObject({ userId: added.id, consumedAt: null, sentTo: email });
		});

		/** A shopper with an account and a password. */
		async function shopper() {
			const id = `cus_${randomUUID()}`;
			const email = `${id}@example.test`;
			await CustomerModel.create({
				_id: id,
				email,
				emailVerified: true,
				displayName: 'Ananya Das',
				status: 'active',
				tokenVersion: 0,
			});
			await new MongoCustomerAuthRepository().setPasswordHash(id, await at(AuthService).hashPassword(PASSWORD));
			return { id, email };
		}

		it('a new sign-in email a shopper asks for is told to the old one', async () => {
			const { id, email } = await shopper();
			// The code goes to the new address with its own limits and its own record.
			const auth = at(AuthService);
			vi.spyOn(auth, 'canSend').mockResolvedValue(true);
			vi.spyOn(auth, 'reserveCodeSend').mockResolvedValue({
				decision: { allowed: true },
				giveBack: async () => undefined,
			} as never);
			vi.spyOn(auth, 'issueOtp').mockResolvedValue(undefined as never);
			await tells('contact_change_requested', email, () =>
				at(ContactChangeService).start({
					customerId: id,
					field: 'email',
					rawValue: `new-${email}`,
					proof: { password: PASSWORD },
					ip: '10.1.4.7',
				}),
			);
		});

		it('one staff change is told to the old one', async () => {
			const { id, email } = await shopper();
			await tells('contact_change_requested', email, () =>
				at(CustomerLifecycleService).changeSignInAddress(
					id,
					{ email: `corrected-${email}` },
					{ actorUserId: OWNER_ID, requestId: null },
				),
			);
		});
	});

	it('a question answered', async () => {
		const questions = new MongoProductQuestionRepository();
		const asked = await questions.create(
			ProductQuestion.parse({
				id: 'question_1',
				productId: tant.productId,
				question: 'Does it come with a blouse piece?',
				askerName: 'Mitali',
				askerEmail: 'mitali@example.test',
				createdAt: NOW.toISOString(),
			}),
		);
		const answer = () => at(ContentService).answer(asked.id, 'It does, unstitched.', OWNER_ID);
		await tells('product_question_answered', asked.askerEmail, answer);
		expect(await questions.findById(asked.id)).toMatchObject({ status: 'answered' });
		// A better answer is saved without a second email.
		expect(await answer()).toMatchObject({ emailStatus: 'not_sent' });
		expect(await WaitingMessageModel.countDocuments({})).toBe(0);
	});

	it('a guest asked to confirm the newsletter, also when asked for again', async () => {
		const email = 'rina@example.test';
		const join = () => at(NewsletterService).subscribe({ email }, null, { locale: 'en' });
		expect(await tells('newsletter_confirm', email, join)).toEqual({ status: 'check_email' });
		sent = [];
		await tells('newsletter_confirm', email, join);
	});

	/** What the Worklist of this app says of the kind, for somebody who may see everything. */
	const onWorklist = async (kind: string) =>
		(await at(WorklistService).rows(owner, NOW)).filter((row) => row.kind === kind).map(({ params }) => params);

	it('work on a photo that keeps failing is on the Worklist until it is done', async () => {
		const rows = new MongoWaitingMessageRepository();
		const row = { id: 'media_job:gone', request: 'one' };
		await rows.add(
			{ ...row, kind: 'media_job', recordId: 'gone', about: { type: 'delete-objects' } },
			{ sendWithinMs: null, holdMs: 0 },
			{},
		);
		expect(await onWorklist('photo_work_stuck')).toEqual([]);
		await rows.stuck(row, 'storage away', 60_000);
		expect(await onWorklist('photo_work_stuck')).toEqual([{ what: 'files', count: 1 }]);
		await rows.remove(row.id, row.request);
		expect(await onWorklist('photo_work_stuck')).toEqual([]);
	});

	it('a customer no message told of a changed email is on the Worklist until one goes', async () => {
		const id = 'cus_maya';
		await CustomerModel.create({ _id: id, email: 'maya@example.test', displayName: 'Maya Sen', status: 'active' });
		stopped = true;
		const actor = { actorUserId: OWNER_ID, requestId: null };
		await at(CustomerLifecycleService).changeSignInAddress(id, { email: 'maya.sen@example.test' }, actor);
		const again = async () => {
			await WaitingMessageModel.updateMany({}, { $set: { heldUntil: new Date(0) } });
			await at(WaitingMessages).round(wholeRound);
		};
		for (let tries = 1; tries < 5; tries += 1) {
			expect(await onWorklist('customer_not_warned')).toEqual([]);
			await again();
		}
		expect(await onWorklist('customer_not_warned')).toEqual([{ name: 'Maya Sen', what: 'email', days: 14 }]);
		[stopped, sent] = [false, []];
		await again();
		expect(sent.map(({ destination }) => destination)).toEqual(['maya@example.test']);
		expect(await onWorklist('customer_not_warned')).toEqual([]);
	});
});
