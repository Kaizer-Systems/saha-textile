import { resolve } from 'node:path';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	AuditLogModel,
	CategoryModel,
	CustomerModel,
	JournalVoucherModel,
	LocationModel,
	LocationStockModel,
	MongoAdminOrderRepository,
	MongoCashRepository,
	MongoCreditNoteRepository,
	MongoGstReturnRepository,
	MongoInventoryCostLayerRepository,
	MongoOrderPaymentRepository,
	MongoOrderSettingsRepository,
	MongoProductRepository,
	MongoProductVariantRepository,
	MongoShipmentRepository,
	MongoShippingRuleRepository,
	MongoWalletRepository,
	OrderModel,
	PaymentModel,
} from '@saha-textile/adapters-db-mongo';
import {
	AdminOrderCreate,
	BookPart,
	BusinessReceiptWrite,
	CASH_SHEET_REASON_HEADER,
	type CashBox,
	CashSettingsWrite,
	CashSheet,
	ChargebackRecoveryWrite,
	ChargebackWriteOffApprove,
	CourierClaimWrite,
	CreditNote,
	CreditNoteRefundUndoWrite,
	EInvoiceWrite,
	EWayBillWrite,
	GstReturnFiling,
	GstReturnPrepare,
	type JournalVoucher,
	ManualPaymentWrite,
	MarkPaymentReceivedWrite,
	Order,
	OrderListQuery,
	OrderPayment,
	type PaymentDispute,
	PaymentDisputeCloseWrite,
	PaymentDisputeConfirmWrite,
	PaymentDisputeOpenWrite,
	PaypalRefundWrite,
	PeriodLockWrite,
	PriceAdjustmentWrite,
	Product,
	ProductVariant,
	Shipment,
	StatusChangeWrite,
} from '@saha-textile/contracts';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { AdminBusinessReceiptsController, AdminOrdersController } from '../src/admin-orders/admin-orders.controller';
import type { AuthenticatedPrincipal } from '../src/auth/session.guard';
import { CashService } from '../src/cash/cash.service';
import { runWithRequest } from '../src/common/request-context';
import { CounterController } from '../src/counter/counter.controller';
import { PaymentDisputesController } from '../src/disputes/payment-disputes.controller';
import { PaymentDisputesService } from '../src/disputes/payment-disputes.service';
import { GstReturnsController } from '../src/gst/gst-returns.controller';
import { LedgerService } from '../src/ledger/ledger.service';
import { MoneyLandingService } from '../src/ledger/money-landing';
import { DEFAULT_SHIPPING_SETTINGS } from '../src/shipping/shipping-admin.service';
import { PaypalRefundsController } from '../src/returns/paypal-refunds.controller';
import { CreditNotesController, ReturnsController } from '../src/returns/returns.controller';
import { WalletService } from '../src/wallet/wallet.service';
import { bootOn, canRun, count, key, OWNER_ID, owner, principal, rs, service, shutDown } from './accuracy/boot';
import { ONE_STORE_GSTIN } from './accuracy/one-store';
import { TwoAccounts } from './accuracy/two-accounts';

/**
 * Every way an order's or a customer's money gets a day, sent straight to its route as a script would, on the whole API
 * and a real database (date rules, Q7). It is 10 November 2026 in India. The order was made on 4 November and its parcel
 * left on the 6th; the buyer abroad paid on the 5th, disputed it on the 8th. For each route: a day after today is
 * refused, the same slip a whole year on ("2027" for "2026") too, and a day before what the money follows; nothing is
 * then in the books or on the order. A day in between is taken and posted on that day.
 *
 *   RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/money-days-replica-set.test.ts
 */
const DATABASE = 'saha_textile_money_days_test';
const TODAY = '2026-11-10';
const TOMORROW = '2026-11-11';
const YEAR_ON = '2027-11-09';
const [ORDERED, PAID, SENT, DISPUTED] = ['2026-11-04', '2026-11-05', '2026-11-06', '2026-11-08'];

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
/** …as an order keeps it. */
const address = { ...HOME, stateCode: '19', country: 'IN' };

/** What a route answered: the refusal's code and values, or the day of what it posted. */
interface Answer {
	code: string;
	params: Record<string, string>;
}

describe.skipIf(!canRun())('the day of a payment, a refund and a dispute', { timeout: 90_000 }, () => {
	let app: NestFastifyApplication;
	let shop: TwoAccounts;
	let business = '';
	let made = 0;
	let exporting = false;
	const orders = new MongoAdminOrderRepository();
	const payments = new MongoOrderPaymentRepository();

	beforeAll(async () => {
		// The browser tests' small country files: without them the API reads the bucket's.
		process.env.GEO_DATA_DIR = resolve(__dirname, '../../../e2e/fixtures/geo');
		app = await bootOn(DATABASE);
		vi.useFakeTimers({ toFake: ['Date'] });
		shop = new TwoAccounts(app);
		await shop.setUp('2026-04-01', ORDERED);
		business = await shop.business({}, null);
		await onSale();
		// Money from abroad is taken only while export is on.
		vi.spyOn(MongoShippingRuleRepository.prototype, 'getSettings').mockImplementation(async () => ({
			...DEFAULT_SHIPPING_SETTINGS,
			...(exporting ? { abroadPolicy: 'standardExport' } : {}),
		}));
	}, 240_000);
	afterEach(() => {
		exporting = false;
	});
	afterAll(async () => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		await shutDown(app);
	});

	const at = <T>(controller: abstract new (...args: never[]) => T): T => service(app, controller);
	const revision = async (id: string) => ((await orders.findById(id)) as Order).revision;

	/** One saree at ₹2,100 that Create order can sell to a customer. */
	const onSale = async () => {
		await CategoryModel.collection.insertOne({
			_id: 'cat_s' as never,
			name: { en: 'Sarees' },
			slug: 'sarees',
			parentId: null,
			path: ['cat_s'],
			ancestors: [],
			depth: 0,
			displayOrder: 0,
			hsnCode: '520852',
		});
		await new MongoProductRepository().save(
			Product.parse({
				id: 'p_1',
				type: 'simple',
				sku: 'ST-1',
				title: { en: 'Tant Saree' },
				slug: 'tant-saree',
				basePriceINR: 2_100,
				categoryIds: ['cat_s'],
				status: 'live',
				hsnCode: '520852',
			}),
		);
		await new MongoProductVariantRepository().save(
			ProductVariant.parse({
				id: 'v_1',
				productId: 'p_1',
				sku: 'ST-1',
				status: 'live',
				optionSelections: [{ attributeCode: 'base', termCode: 'base' }],
				optionSelectionHash: 'base',
				isBaseVariant: true,
				priceINR: 2_100,
				stock: { tracked: true, quantity: 100, held: 0 },
			}),
		);
		await LocationStockModel.create({
			_id: `v_1:${shop.storeId}`,
			variantId: 'v_1',
			productId: 'p_1',
			locationId: shop.storeId,
			onHand: 100,
			held: 0,
			reserved: 0,
			updatedAt: `${ORDERED}T06:00:00.000Z`,
		} as never);
		// What the pieces cost: a parcel leaves only with pieces whose cost is on file.
		await new MongoInventoryCostLayerRepository().createLayer({
			id: 'lay_1',
			variantId: 'v_1',
			purchaseInvoiceId: null,
			sourceType: 'opening_stock',
			sourceLineId: null,
			sourceNumber: 'OS/1',
			unitCostINR: 1_200,
			quantityReceived: 100,
			quantityRemaining: 100,
			receivedAt: '2026-04-01T06:00:00.000Z',
		});
		await CustomerModel.create({
			_id: 'cus_1',
			email: 'priya@example.test',
			displayName: 'Priya Sharma',
			status: 'active',
		} as never);
	};
	/** Create order's last step, as its screen sends it: one saree for Priya, at home. */
	const create = (over: Record<string, unknown>) => {
		const home = { kind: 'new', address: HOME };
		return at(AdminOrdersController).create(
			AdminOrderCreate.parse({
				cart: {
					buyer: { kind: 'person', customerId: 'cus_1' },
					currency: 'INR',
					lines: [{ productId: 'p_1', variationId: 'v_1', quantity: 1 }],
				},
				delivery: home,
				billing: home,
				couponCodes: [],
				payment: { method: 'paymentLink' },
				idempotencyKey: key(),
				...over,
			}),
			owner,
		);
	};
	/** …paid by a bank transfer of a day. */
	const transfer = (receivedOn: string) => ({
		method: 'manual',
		payment: {
			method: 'bankTransfer',
			amountINR: 2_100,
			reference: `UTR ${key().slice(0, 8)}`,
			receivedOn,
			revision: 0,
		},
	});
	/** An order of ₹2,100 made on 4 November, the day after which everything else happens. */
	const placed = async (over: Record<string, unknown> = {}) => {
		made += 1;
		const id = `md_${made}`;
		shop.today(ORDERED);
		await orders.create(
			Order.parse({
				id,
				orderNumber: `ST-${id}`,
				currency: 'INR',
				lines: [
					{
						lineId: `${id}_1`,
						productId: 'p_1',
						variationId: 'v_1',
						title: { en: 'Tant Saree' },
						sku: 'ST-1',
						quantity: 1,
						unitPriceINR: 2_100,
						unitPricePaid: 2_100,
						lineTotalINR: 2_100,
						lineTotalPaid: 2_100,
						held: true,
						fromLocationId: shop.storeId,
						tax: { hsn: '520852' },
					},
				],
				subtotalINR: 2_100,
				subtotalPaid: 2_100,
				totalINR: 2_100,
				totalPaid: 2_100,
				status: 'packed',
				paymentStatus: 'unpaid',
				channel: 'admin',
				shipsFromLocationId: shop.storeId,
				buyer: { kind: 'person', customerId: 'cus_1', name: 'Priya Sharma' },
				addresses: { billing: address, delivery: address },
				createdAt: new Date().toISOString(),
				...over,
			}),
			null,
		);
		shop.today(TODAY);
		return id;
	};
	/** …paid through PayPal the day after. */
	const paidInPaypal = async (over: Record<string, unknown> = {}) => {
		const id = await placed(over);
		await payments.save(
			OrderPayment.parse({
				id: `pay_${id}`,
				orderId: id,
				method: 'gateway',
				state: 'received',
				amountINR: 2_100,
				currency: 'GBP',
				amount: 20,
				reference: `CAP${id}`,
				gateway: { id: 'paypal', attemptId: `att_${id}`, reference: `CAP${id}`, requestId: null },
				receivedOn: PAID,
				receiptNumber: null,
				recordedBy: null,
				recordedAt: `${PAID}T06:00:00.000Z`,
			}),
		);
		return id;
	};
	/** …and its credit note of ₹2,100, issued on 10 November. */
	const credited = (id: string, over: Record<string, unknown>) =>
		new MongoCreditNoteRepository().insert(
			CreditNote.parse({
				id: `cn_${id}`,
				number: `CN/${id}`,
				status: 'issued',
				date: TODAY,
				orderId: id,
				orderNumber: `ST-${id}`,
				invoiceId: 'ti_1',
				invoiceNumber: 'TI/1',
				invoiceDate: SENT,
				gstRegistrationId: 'gst_one',
				locationId: shop.storeId,
				gstin: ONE_STORE_GSTIN,
				buyer: { name: 'Priya Sharma', address: '10 Sample Street', stateCode: '19' },
				placeOfSupply: '19',
				interState: false,
				refundTo: 'original_payment',
				deadline: '2027-11-30',
				lines: [
					{
						lineId: `${id}_1`,
						title: 'Tant Saree',
						sku: 'ST-1',
						hsn: '520852',
						quantity: 1,
						unitPriceINR: 2_100,
						ratePercent: 5,
						taxableINR: 2_000,
						cgstINR: 50,
						sgstINR: 50,
						igstINR: 0,
						totalINR: 2_100,
					},
				],
				taxableINR: 2_000,
				cgstINR: 50,
				sgstINR: 50,
				igstINR: 0,
				roundOffINR: 0,
				totalINR: 2_100,
				createdAt: `${TODAY}T06:00:00.000Z`,
				...over,
			}),
		);
	const pay = (id: string, over: Record<string, unknown>, who: AuthenticatedPrincipal = owner) =>
		revision(id).then((now) =>
			at(AdminOrdersController).recordPayment(
				id,
				ManualPaymentWrite.parse({
					method: 'bankTransfer',
					amountINR: 2_100,
					reference: `UTR ${key().slice(0, 8)}`,
					receivedOn: TODAY,
					revision: now,
					...over,
				}),
				who,
			),
		);
	const disputed = (id: string, openedOn: string) =>
		at(PaymentDisputesController).record(
			id,
			PaymentDisputeOpenWrite.parse({ caseId: `PP-${id}`, openedOn, amount: 20, heldINR: 2_100 }),
			owner,
		) as Promise<PaymentDispute>;
	/** A dispute PayPal took the money for on 8 November. */
	const open = async () => disputed(await paidInPaypal(), DISPUTED);
	const close = (dispute: PaymentDispute, on: string, over: Record<string, unknown> = {}) =>
		at(PaymentDisputesController).close(
			dispute.id,
			PaymentDisputeCloseWrite.parse({ outcome: 'lost', version: dispute.version, on, ...over }),
			owner,
		) as Promise<PaymentDispute>;
	/** …lost on the 8th, so the buyer owes the ₹2,100 again. */
	const lost = async () => {
		const id = await paidInPaypal();
		await shop.invoice(id);
		return close(await disputed(id, DISPUTED), DISPUTED);
	};

	/**
	 * Each route: what it works on, the day it follows, the event its refusal names, and the voucher source whose entry
	 * carries the day.
	 */
	/** An order whose parcel, sent on the 6th, the courier lost, with its credit note issued; the order's id. */
	const lostParcel = async (): Promise<string> => {
		const id = await placed();
		await new MongoShipmentRepository().save(
			Shipment.parse({
				id: `shp_${id}`,
				orderId: id,
				number: `ST-${id}/P1`,
				lineIds: [`${id}_1`],
				mode: 'manual',
				courierName: 'Hand delivery',
				trackingNumber: 'HD 1',
				shippedOn: SENT,
				createdAt: `${SENT}T06:00:00.000Z`,
				createdBy: null,
			}),
		);
		await credited(id, { kind: 'lost_in_transit', shipmentId: `shp_${id}`, reason: 'Lost' });
		return id;
	};
	/** What the courier paid for it, into our bank. */
	const claimed = (id: string, more: { receivedOn: string; bookOn?: string }) =>
		at(CreditNotesController).courierClaim(
			`cn_${id}`,
			CourierClaimWrite.parse({ amountINR: 900, ledgerId: shop.bankId, reference: 'NEFT 12345', ...more }),
			owner,
		);

	const ROUTES: {
		name: string;
		first: string | null;
		event: string | null;
		source: string;
		ready: () => Promise<(day: string) => Promise<unknown>>;
	}[] = [
		{
			name: 'a payment recorded on an order',
			first: ORDERED,
			event: 'order',
			source: 'orderPayment',
			ready: async () => {
				const id = await placed();
				return (receivedOn) => pay(id, { receivedOn });
			},
		},
		{
			// The order was taken on 4 November and is keyed now, with the money that came for it.
			name: 'a payment typed at Create order',
			first: ORDERED,
			event: 'order',
			source: 'orderPayment',
			ready: async () => {
				shop.today(TODAY);
				return (receivedOn) => create({ orderedOn: ORDERED, payment: transfer(receivedOn) });
			},
		},
		{
			name: 'a bank transfer marked received',
			first: ORDERED,
			event: 'order',
			source: 'orderPayment',
			ready: async () => {
				const id = await placed();
				await pay(id, { received: false });
				const [waiting] = await payments.listByOrder(id);
				return async (receivedOn) =>
					at(AdminOrdersController).markReceived(
						id,
						(waiting as OrderPayment).id,
						MarkPaymentReceivedWrite.parse({
							reference: 'UTR 77',
							receivedOn,
							revision: await revision(id),
						}),
						owner,
					);
			},
		},
		{
			name: 'the bank’s certificate for money from abroad',
			first: PAID,
			event: 'received',
			source: 'orderPayment',
			ready: async () => {
				const id = await placed();
				exporting = true;
				return (firaDate) =>
					pay(id, {
						receivedOn: PAID,
						abroad: { currency: 'GBP', amountSent: 20, bankRate: 105, firaNumber: 'FIRA 1', firaDate },
					});
			},
		},
		{
			name: 'a receipt on a business’s account',
			first: null,
			event: null,
			source: 'businessReceipt',
			ready: async () => {
				await shop.order(`biz_${key().slice(0, 6)}`, business, 2_100);
				shop.today(TODAY);
				return (receivedOn) =>
					at(AdminBusinessReceiptsController).receipt(
						business,
						BusinessReceiptWrite.parse({
							method: 'bankTransfer',
							amountINR: 2_100,
							reference: `UTR ${key().slice(0, 8)}`,
							receivedOn,
						}),
						owner,
					);
			},
		},
		{
			name: 'a refund made in PayPal',
			first: PAID,
			event: 'received',
			source: 'paypalRefund',
			ready: async () => {
				const id = await paidInPaypal({ status: 'cancelled' });
				return (date) =>
					at(PaypalRefundsController).record(
						id,
						PaypalRefundWrite.parse({
							transactionId: `TX${id}0000`,
							date,
							amount: 20,
							rupeesDebitedINR: 2_100,
							takenFrom: 'paypal_balance',
							reason: 'Settled by phone',
							against: { type: 'cancellation', id },
						}),
						owner,
					);
			},
		},
		{
			name: 'a dispute opened',
			first: PAID,
			event: 'received',
			source: 'paymentDispute',
			ready: async () => {
				const id = await paidInPaypal();
				return (openedOn) => disputed(id, openedOn);
			},
		},
		{
			name: 'a dispute won',
			first: DISPUTED,
			event: 'dispute',
			source: 'paymentDispute',
			ready: async () => {
				const dispute = await open();
				return (on) => close(dispute, on, { outcome: 'won', backINR: 2_100 });
			},
		},
		{
			name: 'a dispute lost',
			first: DISPUTED,
			event: 'dispute',
			source: 'paymentDispute',
			ready: async () => {
				const dispute = await open();
				return (on) => close(dispute, on);
			},
		},
		{
			name: 'money paid back after a lost dispute',
			first: DISPUTED,
			event: 'dispute',
			source: 'chargebackRecovery',
			ready: async () => {
				const dispute = await lost();
				return (on) =>
					at(PaymentDisputesController).recover(
						dispute.id,
						ChargebackRecoveryWrite.parse({
							amountINR: 100,
							on,
							reference: 'UTR 88',
							ledgerId: shop.bankId,
							version: dispute.version,
						}),
						owner,
					);
			},
		},
		{
			name: 'a debt written off after a lost dispute',
			first: DISPUTED,
			event: 'dispute',
			source: 'chargebackWriteOff',
			ready: async () => {
				const dispute = await lost();
				// Asked by somebody who may not approve it, so it waits.
				const asked = (await at(PaymentDisputesController).writeOff(
					dispute.id,
					{ version: dispute.version, reason: 'The buyer left the country' },
					principal('adm_clerk', ['accounts.post']),
				)) as PaymentDispute;
				return (on) =>
					at(PaymentDisputesController).approve(
						dispute.id,
						ChargebackWriteOffApprove.parse({ version: asked.version, on }),
						owner,
					);
			},
		},
		{
			name: 'the courier’s money for a lost parcel',
			first: SENT,
			event: 'shipped',
			source: 'courierClaim',
			ready: async () => {
				const id = await lostParcel();
				return (receivedOn) => claimed(id, { receivedOn });
			},
		},
		{
			name: 'a refund the buyer sent back',
			first: SENT,
			event: 'refund',
			source: 'creditNoteRefund',
			ready: async () => {
				const id = await placed();
				await credited(id, {
					kind: 'goods_returned',
					reason: 'Did not suit',
					refund: {
						status: 'paid',
						method: 'bank_transfer',
						paidAt: `${SENT}T06:00:00.000Z`,
						reference: 'UTR 55',
						voucherId: `jv_${id}`,
					},
				});
				return (on) =>
					at(CreditNotesController).undoRefund(
						`cn_${id}`,
						CreditNoteRefundUndoWrite.parse({
							how: 'came_back',
							on,
							ledgerId: shop.bankId,
							reference: 'UTR 56',
							reason: 'The account was closed',
						}),
						owner,
					);
			},
		},
	];

	/** The papers of an order that post nothing: the day each follows, what is sent, and what the order then keeps. */
	const invoiced = async () => {
		const id = await placed();
		shop.today(SENT);
		await shop.invoice(id);
		shop.today(TODAY);
		return id;
	};
	/** A day in India as the pop-up sends it. */
	const start = (day: string) => new Date(`${day}T00:00:00+05:30`).toISOString();
	const end = (day: string) => new Date(`${day}T23:59:59+05:30`).toISOString();
	const parcel = (id: string, shippedOn: string, shippingBillDate: string) =>
		revision(id).then((now) =>
			at(AdminOrdersController).changeStatus(
				id,
				StatusChangeWrite.parse({
					to: 'shipped',
					shipped: {
						courierName: 'India Post',
						trackingNumber: 'EE 1',
						shippedOn,
						export: { shippingBillNumber: '5512309', shippingBillDate, portCode: 'INCCU4' },
					},
					revision: now,
				}),
				owner,
			),
		);
	const PAPERS: {
		name: string;
		first: string;
		event: string;
		ready: () => Promise<{ send: (day: string) => Promise<unknown>; kept: () => Promise<unknown> }>;
	}[] = [
		{
			name: 'the acknowledgement of an e-invoice',
			first: SENT,
			event: 'invoice',
			ready: async () => {
				const id = await invoiced();
				return {
					send: async (day) =>
						at(AdminOrdersController).setEInvoice(
							id,
							EInvoiceWrite.parse({
								irn: 'a'.repeat(64),
								ackNo: '112',
								ackDate: start(day),
								revision: await revision(id),
							}),
							owner,
						),
					kept: async () => (await orders.findById(id))?.eInvoice?.ackDate,
				};
			},
		},
		{
			name: 'the day an e-way bill was made, before there is a tax invoice',
			first: ORDERED,
			event: 'order',
			ready: async () => {
				const id = await placed();
				return {
					send: async (day) =>
						at(AdminOrdersController).setEWayBill(
							id,
							EWayBillWrite.parse({
								number: '123456789012',
								generatedOn: start(day),
								validUntil: end(day),
								revision: await revision(id),
							}),
							owner,
						),
					kept: async () => (await orders.findById(id))?.eWayBill?.generatedOn,
				};
			},
		},
		{
			name: 'the shipping bill of a parcel going abroad',
			first: ORDERED,
			event: 'order',
			ready: async () => {
				exporting = true;
				const id = await paidInPaypal({
					addresses: { billing: address, delivery: { ...address, country: 'GB', countryCode: 'GB' } },
				});
				return {
					send: (day) => parcel(id, TODAY, day),
					kept: async () =>
						(await new MongoShipmentRepository().listByOrder(id))[0]?.export?.shippingBillDate,
				};
			},
		},
	];

	const refused = async (work: Promise<unknown>): Promise<Answer> => {
		const error = (await work.then(
			() => new Error('it was taken'),
			(thrown: unknown) => thrown,
		)) as { message: string; getResponse?: () => { issues?: Answer[] } };
		return error.getResponse?.().issues?.[0] ?? { code: error.message, params: {} };
	};
	const vouchers = () => JournalVoucherModel.countDocuments({});
	/** The orders of a day, asked of the database itself: the model drops a filter on a field it doesn't declare. */
	const ordersOf = (orderedOn: string) => OrderModel.collection.countDocuments({ orderedOn });

	describe.each(ROUTES)('$name', ({ first, event, source, ready }) => {
		it('is never after today, nor a year on by a slip', async () => {
			const send = await ready();
			const before = await vouchers();
			for (const day of [TOMORROW, YEAR_ON])
				expect(await refused(send(day))).toMatchObject({
					code: 'date_after_today',
					params: { sent: day, boundary: TODAY, last: TODAY, today: TODAY },
				});
			expect(await vouchers()).toBe(before);
			await shop.trial(TODAY);
		});

		it('is never before what it follows', async () => {
			const send = await ready();
			const before = await vouchers();
			const early = first ? new Date(Date.parse(first) - 86_400_000).toISOString().slice(0, 10) : '2026-03-31';
			expect(await refused(send(early))).toMatchObject(
				first
					? { code: 'date_before_event', params: { event, boundary: first, first, last: TODAY } }
					: { code: 'date_before_books', params: { boundary: '2026-04-01' } },
			);
			expect(await vouchers()).toBe(before);
		});

		it('is any day between: the books take it on that day, and the edit log says once how late it was keyed', async () => {
			const send = await ready();
			const day = first ?? '2026-11-02';
			const before = await JournalVoucherModel.distinct('_id');
			const lines = await AuditLogModel.distinct('_id');
			await send(day);
			const posted = await JournalVoucherModel.find({ _id: { $nin: before }, 'source.type': source }).lean();
			expect(posted.map(({ date }) => date)).toEqual([day]);
			const late = await AuditLogModel.find({ _id: { $nin: lines }, 'metadata.lateKind': 'money' }).lean();
			expect(late.map(({ metadata }) => metadata)).toEqual([
				expect.objectContaining({
					date: day,
					keyedLate: (Date.parse(TODAY) - Date.parse(day)) / 86_400_000,
				}),
			]);
			await shop.trial(TODAY);
		});
	});

	describe.each(PAPERS)('$name', ({ first, event, ready }) => {
		it('is never after today, nor before what it is for, and is kept on its day', async () => {
			const { send, kept } = await ready();
			for (const day of [TOMORROW, YEAR_ON])
				expect(await refused(send(day))).toMatchObject({
					code: 'date_after_today',
					params: { sent: day, last: TODAY },
				});
			const early = new Date(Date.parse(first) - 86_400_000).toISOString().slice(0, 10);
			expect(await refused(send(early))).toMatchObject({
				code: 'date_before_event',
				params: { event, boundary: first, last: TODAY },
			});
			expect(await kept()).toBeUndefined();
			await send(first);
			expect(new Date((await kept()) as string).getTime()).toBeGreaterThanOrEqual(Date.parse(start(first)));
			expect(new Date((await kept()) as string).getTime()).toBeLessThan(Date.parse(end(first)));
		});
	});

	it('an e-way bill can’t end before it was made, and may end after today', async () => {
		const id = await placed();
		const made = async (validUntil: string) =>
			at(AdminOrdersController).setEWayBill(
				id,
				EWayBillWrite.parse({
					number: '123456789012',
					generatedOn: start(SENT),
					validUntil: end(validUntil),
					revision: await revision(id),
				}),
				owner,
			);
		expect(await refused(made(PAID))).toMatchObject({
			code: 'date_before_start',
			params: { field: 'eWayBill.validUntil', sent: PAID, boundary: SENT, event: 'ewb_made' },
		});
		await made(TOMORROW);
		expect((await orders.findById(id))?.eWayBill?.validUntil).toBe(end(TOMORROW));
	});

	it('the counter’s day is one that has come, back to the day before the books', async () => {
		const on = (date: string) => at(CounterController).summary({ date, locationId: shop.storeId }, owner);
		expect(await refused(on(TOMORROW))).toMatchObject({ code: 'date_after_today', params: { last: TODAY } });
		expect(await refused(on('2026-03-30'))).toMatchObject({ code: 'date_before_books' });
		expect(await on(TODAY)).toMatchObject({ date: TODAY });
	});

	it('is checked again when a dispute PayPal reported is confirmed with its figures', async () => {
		// Each of a payment of its own: a payment has one case to decide at a time.
		const reported = async (openedOn: string, caseId: string) =>
			at(PaymentDisputesService).draft({
				gateway: 'paypal',
				caseId,
				paymentReference: `CAP${await paidInPaypal()}`,
				amount: 20,
				currency: 'GBP',
				reason: 'Not received',
				kind: 'dispute',
				source: 'webhook',
				openedOn,
			}) as Promise<PaymentDispute>;
		const confirm = ({ id: dispute, version }: PaymentDispute) =>
			at(PaymentDisputesController).confirm(
				dispute,
				PaymentDisputeConfirmWrite.parse({ version, heldINR: 2_100 }),
				owner,
			);
		expect(await refused(confirm(await reported(TOMORROW, 'PP-early')))).toMatchObject({
			code: 'date_after_today',
			params: { field: 'dispute.openedOn', sent: TOMORROW },
		});
		expect(await confirm(await reported(DISPUTED, 'PP-day'))).toMatchObject({ status: 'open', openedOn: DISPUTED });
	});

	it('takes a refund made in PayPal before its credit note was written, and the books take each on its own day', async () => {
		// Paid ₹2,100; the price of one saree is agreed ₹500 lower. PayPal gave it back on 5 January, the note followed on
		// the 7th, and the refund was keyed on the 8th.
		const [GIVEN, NOTED, KEYED] = ['2027-01-05', '2027-01-07', '2027-01-08'];
		const id = await paidInPaypal();
		shop.today(SENT);
		await shop.invoice(id);
		shop.today(NOTED);
		const { id: note, version } = await at(ReturnsController).priceAdjustment(
			id,
			PriceAdjustmentWrite.parse({
				lines: [{ lineId: `${id}_1`, lowerByINR: 500 }],
				reason: 'A pulled thread',
				refundTo: 'original_payment',
			}),
			owner,
		);
		await at(CreditNotesController).issue(note, { version }, owner);
		shop.today(KEYED);
		// What this customer owes by our books on a day, beside what stood there before (positive: they owe us).
		const debtors = async (day: string) => (await shop.trial(day))['debtors_control'] ?? 0;
		const before = await debtors('2027-01-04');
		const refund = (date: string) =>
			at(PaypalRefundsController).record(
				id,
				PaypalRefundWrite.parse({
					transactionId: `TX${id}0000`,
					date,
					amount: 5,
					rupeesDebitedINR: 500,
					takenFrom: 'paypal_balance',
					reason: 'A pulled thread',
					against: { type: 'creditNote', id: note },
				}),
				owner,
			);
		expect(await refused(refund(ORDERED))).toMatchObject({
			code: 'date_before_event',
			params: { event: 'received', boundary: PAID },
		});
		await refund(GIVEN);
		const papers = await JournalVoucherModel.find({ 'source.type': { $in: ['creditNote', 'paypalRefund'] } })
			.sort({ date: 1 })
			.lean<Pick<JournalVoucher, 'date' | 'source'>[]>();
		expect(papers.filter(({ date }) => date >= GIVEN).map(({ date, source }) => [source?.type, date])).toEqual([
			['paypalRefund', GIVEN],
			['creditNote', NOTED],
		]);
		const owed = async (day: string) => (await debtors(day)) - before;
		expect([await owed(GIVEN), await owed('2027-01-06'), await owed(NOTED), await owed(KEYED)]).toEqual([
			50_000, 50_000, 0, 0,
		]);
	});

	describe('an order keyed after the day it was taken', () => {
		it('is dated that day everywhere, with its number; its history and the audit log say when it was keyed', async () => {
			shop.today(TODAY);
			const { order } = await create({ orderedOn: ORDERED, payment: transfer(PAID) });
			expect(order).toMatchObject({
				orderedOn: ORDERED,
				createdAt: '2026-11-03T18:30:00.000Z',
				status: 'placed',
			});
			expect(order.orderNumber).toMatch(/^ST-2611-/);
			expect(order.history[0]?.at.slice(0, 10)).toBe(TODAY);
			// Read back from the database, and on the order list.
			expect(await orders.findById(order.id)).toMatchObject({ orderedOn: ORDERED, createdAt: order.createdAt });
			const everywhere = { every: true, ids: [] };
			const listed = await at(AdminOrdersController).list(OrderListQuery.parse({ q: order.orderNumber }), {
				...owner,
				reach: { see: everywhere, act: everywhere },
			});
			expect(listed.items).toMatchObject([{ id: order.id, orderedOn: ORDERED, createdAt: order.createdAt }]);
			const rows = await AuditLogModel.find({ action: 'order.ordered_on', entityId: order.id }).lean();
			expect(rows.map(({ metadata }) => metadata)).toEqual([
				{ orderNumber: order.orderNumber, date: ORDERED, keyedLate: 6 },
			]);
			// Its tax invoice is of the day it is made, never of the order's.
			await shop.invoice(order.id);
			const sold = await JournalVoucherModel.find({ 'source.type': 'taxInvoice' }).sort({ createdAt: -1 }).lean();
			expect(sold[0]?.date).toBe(TODAY);
			await shop.trial(TODAY);
		});

		it('is one order when Place order is pressed twice', async () => {
			shop.today(TODAY);
			const body = { orderedOn: ORDERED, idempotencyKey: key() };
			const [first, second] = [await create(body), await create(body)];
			expect(second.order.id).toBe(first.order.id);
			expect(await AuditLogModel.countDocuments({ action: 'order.ordered_on', entityId: first.order.id })).toBe(
				1,
			);
		});

		it('is an order of now, with its time, when today is picked or no day is sent', async () => {
			shop.today(TODAY);
			for (const over of [{ orderedOn: TODAY }, {}]) {
				const { order } = await create(over);
				expect(order.createdAt?.slice(0, 13)).toBe(`${TODAY}T06`);
				expect(order).not.toHaveProperty('orderedOn');
			}
		});

		it('is never dated after today, a year on by a slip, or before the books', async () => {
			shop.today(TODAY);
			for (const day of [TOMORROW, YEAR_ON])
				expect(await refused(create({ orderedOn: day }))).toMatchObject({
					code: 'date_after_today',
					params: { field: 'order.orderedOn', sent: day, last: TODAY },
				});
			expect(await refused(create({ orderedOn: '2026-03-31' }))).toMatchObject({
				code: 'date_before_books',
				params: { boundary: '2026-04-01' },
			});
		});

		it('is taken into a month that is locked and filed, with its payment, and moves nothing of that month', async () => {
			// 28 November: paid on the phone, keyed on 3 December, when November is locked and its GSTR-1 filed.
			const TAKEN = '2026-11-28';
			const [KEYED, FIRST_OPEN] = ['2026-12-03', '2026-12-01'];
			// November has a sale of its own, so its figures could move.
			shop.today(TODAY);
			await shop.invoice((await create({ payment: transfer(TODAY) })).order.id);
			shop.today(KEYED);
			const { gstRegistrationId } = (await LocationModel.findById(shop.storeId).lean()) as unknown as {
				gstRegistrationId: string;
			};
			const returns = at(GstReturnsController);
			const worked = await returns.prepare(
				GstReturnPrepare.parse({ gstRegistrationId, returnType: 'GSTR-1', month: '2026-11' }),
				owner,
			);
			expect(worked.summary.some(({ taxable }) => taxable > 0)).toBe(true);
			const books = async () => at(LedgerService).balances('2026-11-30', owner);
			const novembersBooks = await books();
			const november = (state: 'locked' | 'open') =>
				at(LedgerService).lockPeriods(
					PeriodLockWrite.parse({
						months: ['2026-11'],
						parts: [...BookPart.options],
						state,
						reason: 'November is done',
					}),
					owner,
				);
			const filings = new MongoGstReturnRepository();
			const filing = GstReturnFiling.parse({
				gstRegistrationId,
				gstin: ONE_STORE_GSTIN,
				returnType: 'GSTR-1',
				month: '2026-11',
				arn: 'AA1911262345678',
				filedOn: KEYED,
				at: `${KEYED}T05:00:00.000Z`,
			});
			await november('locked');
			await filings.insert(filing);
			try {
				const paid = transfer(TAKEN);
				const sent = (bookOn?: string) =>
					create({
						orderedOn: TAKEN,
						payment: bookOn ? { ...paid, payment: { ...paid.payment, bookOn } } : paid,
					});
				// The order's day is fine. Its money has a rule of its own: the books offer their first open day.
				await expect(sent()).rejects.toMatchObject({
					response: {
						message: 'voucher_problem:period_locked',
						issues: [{ params: { bookOn: FIRST_OPEN } }],
					},
				});
				expect(await ordersOf(TAKEN)).toBe(0);
				const { order } = await sent(FIRST_OPEN);
				expect(await orders.findById(order.id)).toMatchObject({
					orderedOn: TAKEN,
					createdAt: '2026-11-27T18:30:00.000Z',
					status: 'placed',
				});
				const [payment] = await payments.listByOrder(order.id);
				expect(payment).toMatchObject({ receivedOn: TAKEN, amountINR: 2_100 });
				const posted = await JournalVoucherModel.find({ 'source.id': payment?.id }).lean();
				expect(posted.map(({ date }) => date)).toEqual([FIRST_OPEN]);
				// November is as it was: its books, and its GSTR-1 worked out again.
				expect(await books()).toEqual(novembersBooks);
				expect(await returns.changes(worked.id)).toEqual({ changed: false, documents: [] });
				await shop.trial(KEYED);
			} finally {
				await filings.remove(filing);
				await november('open');
			}
		});
	});

	it('the payment of a new order in a shut month is booked on the day accepted: one order, one payment', async () => {
		// Taken and paid on 28 October, partly from the wallet; keyed on 10 November, when October's money is locked.
		const [TAKEN, FIRST_OPEN] = ['2026-10-28', '2026-11-01'];
		const october = (state: 'locked' | 'open') =>
			at(LedgerService).lockPeriods(
				PeriodLockWrite.parse({ months: ['2026-10'], parts: ['money'], state, reason: 'October is done' }),
				owner,
			);
		shop.today(TODAY);
		await at(WalletService).move(
			{
				customerId: 'cus_1',
				kind: 'refund',
				amountINR: 600,
				order: { id: 'ord_before', number: 'ST-0' },
				document: { type: 'refundVoucher', id: 'rv_1', number: null },
				by: null,
			} as never,
			new Date(),
		);
		const paid = transfer(TAKEN);
		const idempotencyKey = key();
		const sent = (bookOn: string | null) =>
			create({
				orderedOn: TAKEN,
				useWallet: true,
				expected: { total: 2_100, walletTakes: 600 },
				idempotencyKey,
				payment: { ...paid, payment: { ...paid.payment, amountINR: 1_500, bookOn } },
			});
		const count = async () => ({
			orders: await ordersOf(TAKEN),
			payments: await PaymentModel.countDocuments({ receivedOn: TAKEN }),
			vouchers: await vouchers(),
			wallet: await new MongoWalletRepository().balance('cus_1'),
		});
		await october('locked');
		try {
			const before = await count();
			expect(before).toMatchObject({ orders: 0, payments: 0, wallet: 600 });
			await expect(sent(null)).rejects.toMatchObject({
				response: { message: 'voucher_problem:period_locked', issues: [{ params: { bookOn: FIRST_OPEN } }] },
			});
			// Said no to: nothing of it was saved.
			expect(await count()).toEqual(before);

			// Said yes to, with the same key; and pressed once more.
			const [first, again] = [await sent(FIRST_OPEN), await sent(FIRST_OPEN)];
			expect(again.order.id).toBe(first.order.id);
			expect(await count()).toEqual({ orders: 1, payments: 1, vouchers: before.vouchers + 2, wallet: 0 });
			const kept = await payments.listByOrder(first.order.id);
			expect(kept.map(({ method, amountINR, receivedOn }) => [method, amountINR, receivedOn])).toEqual([
				['bankTransfer', 1_500, TAKEN],
				['wallet', 600, TODAY],
			]);
			const bookedOn = async (id: string | undefined) =>
				(await JournalVoucherModel.find({ 'source.id': id }).lean()).map(({ date }) => date);
			expect([await bookedOn(kept[0]?.id), await bookedOn(kept[1]?.id)]).toEqual([[FIRST_OPEN], [TODAY]]);
			await shop.trial(TODAY);
		} finally {
			await october('open');
		}
	});

	it('the courier’s money of a shut month is booked on the first open day, and keeps the day it came', async () => {
		const id = await lostParcel();
		const november = (state: 'locked' | 'open') =>
			at(LedgerService).lockPeriods(
				PeriodLockWrite.parse({
					months: ['2026-11'],
					parts: [...BookPart.options],
					state,
					reason: 'November is done',
				}),
				owner,
			);
		// The bank had it on 10 November; it is 3 December, and November is shut.
		shop.today('2026-12-03');
		await november('locked');
		try {
			await expect(claimed(id, { receivedOn: TODAY })).rejects.toMatchObject({
				response: { message: 'voucher_problem:period_locked', issues: [{ params: { bookOn: '2026-12-01' } }] },
			});
			const note = await claimed(id, { receivedOn: TODAY, bookOn: '2026-12-01' });
			expect(note.courierClaim).toMatchObject({ receivedOn: TODAY, amountINR: 900 });
			expect(note.courierClaim).not.toHaveProperty('bookOn');
			const posted = await JournalVoucherModel.find({
				'source.type': 'courierClaim',
				'source.id': note.id,
			}).lean();
			expect(posted.map(({ date }) => date)).toEqual(['2026-12-01']);
			await shop.trial('2026-12-03');
		} finally {
			await november('open');
		}
	});

	it('is judged by India’s day, not by the server’s or the sender’s clock', async () => {
		// 23:59 on the 10th in India, then two minutes later: the 11th has begun there, not yet in London.
		const id = await placed();
		vi.setSystemTime(new Date('2026-11-10T18:29:00.000Z'));
		expect((await refused(pay(id, { receivedOn: TOMORROW }))).code).toBe('date_after_today');
		vi.setSystemTime(new Date('2026-11-10T18:31:00.000Z'));
		await pay(id, { receivedOn: TOMORROW });
		expect((await payments.listByOrder(id))[0]).toMatchObject({ receivedOn: TOMORROW });
	});

	it('is dated back no further than the role’s limit by somebody who doesn’t post by hand', async () => {
		const clerk = principal('adm_clerk', ['order.payment']);
		const id = await placed({ createdAt: '2026-10-20T06:00:00.000Z' });
		expect(await refused(pay(id, { receivedOn: '2026-11-02' }, clerk))).toMatchObject({
			code: 'date_past_role_limit',
			params: { sent: '2026-11-02', boundary: '2026-11-03', first: '2026-11-03' },
		});
		await pay(id, { receivedOn: '2026-11-03' }, clerk);
	});

	/**
	 * Cash the staff collected on delivery goes into the till here ("Where money lands"). The till's sheet of 5 November
	 * was closed ₹2,100 over: somebody put a buyer's money in and entered nothing.
	 */
	describe('cash keyed for a day whose cash sheet is closed', () => {
		const SHEET = 'sh_5_november';
		let till = '';

		beforeAll(async () => {
			const cash = at(CashService);
			// The app starts this itself; the tests' app is composed, never started.
			cash.onModuleInit();
			const { settings } = await cash.settingsView();
			const counter = { name: 'Counter', locationId: shop.storeId, kind: 'day_sheet', floatPaise: rs(5_000) };
			await cash.saveSettings(
				CashSettingsWrite.parse({
					...settings,
					boxes: [{ ...counter, countedBy: 'cashier', reviewedBy: 'location_manager' }],
					expectedUpdatedAt: settings.updatedAt,
				}),
				OWNER_ID,
			);
			const box = (await cash.settingsView()).boxes[0] as CashBox;
			till = box.ledgerId;
			const landing = at(MoneyLandingService);
			const { updatedAt: expectedUpdatedAt, updatedBy: _by, ...lands } = await landing.get();
			await landing.save({ ...lands, cashOnDelivery: till, expectedUpdatedAt }, OWNER_ID);
			const selling = new MongoOrderSettingsRepository();
			const now = await selling.get();
			await selling.save(
				{ ...now, adminPaymentMethods: { ...now.adminPaymentMethods, cashOnDelivery: true } },
				now.revision,
			);
			const opened = `${PAID}T04:30:00.000Z`;
			const closed = `${PAID}T14:30:00.000Z`;
			await new MongoCashRepository().insertSheet(
				CashSheet.parse({
					id: SHEET,
					boxId: box.id,
					locationId: shop.storeId,
					date: PAID,
					status: 'difference',
					openedAt: opened,
					openedBy: OWNER_ID,
					opening: { ...count(5_000), totalPaise: rs(5_000), at: opened, by: OWNER_ID },
					openingExpectedPaise: rs(5_000),
					carried: [],
					counts: [],
					closedAt: closed,
					closedBy: OWNER_ID,
					closedLate: false,
					expectedAtClosePaise: rs(5_000),
					differencePaise: rs(2_100),
					settlement: null,
					version: 0,
					updatedAt: closed,
				}),
			);
		});

		/** A buyer's ₹2,100 collected on 5 November, keyed on the 10th from the screen of this person. */
		const collected = (id: string, who: AuthenticatedPrincipal, reason?: string) =>
			runWithRequest(
				{
					id: `req_${key()}`,
					principal: who,
					headers: reason ? { [CASH_SHEET_REASON_HEADER]: encodeURIComponent(reason) } : {},
				} as never,
				() => pay(id, { method: 'cashOnDelivery', receivedOn: PAID }, who),
			);
		const sheet = async () => (await new MongoCashRepository().sheet(SHEET)) as CashSheet;
		/** What the edit log got since: how late the money was keyed, and what it did to the closed sheet. */
		const logged = async (since: string[]) => {
			const rows = await AuditLogModel.find({ _id: { $nin: since } }).lean();
			return {
				late: rows.filter((row) => row.metadata?.['lateKind'] === 'money').map((row) => row.metadata),
				sheet: rows.filter((row) => row.action === 'cash.sheet.late_entry').map((row) => row.diffs),
			};
		};
		const cashier = principal('adm_cashier', ['order.payment', 'cash.count']);

		it('explains what the count found over, and the edit log says both that and how late it was keyed', async () => {
			const id = await placed();
			const before = await AuditLogModel.distinct('_id');
			await collected(id, cashier);
			expect((await payments.listByOrder(id)).map(({ receivedOn }) => receivedOn)).toEqual([PAID]);
			const voucher = await JournalVoucherModel.findOne({ 'source.type': 'orderPayment', 'lines.ledgerId': till })
				.sort({ createdAt: -1 })
				.lean();
			expect(voucher).toMatchObject({ date: PAID });
			expect((await sheet()).explained).toEqual([
				expect.objectContaining({ voucherId: voucher?._id, inPaise: rs(2_100), outPaise: 0, reason: null }),
			]);
			expect(await logged(before)).toEqual({
				late: [expect.objectContaining({ date: PAID, keyedLate: 5 })],
				sheet: [[{ field: 'difference', before: 2_100, after: 0 }]],
			});
			await shop.trial(TODAY);
		});

		it('is refused once nothing is over any more: staff hear whom to ask, a manager gives a reason, and it is one payment', async () => {
			const id = await placed();
			const before = await vouchers();
			// Never how much, nor on which side the count was.
			const asked = await refused(collected(id, cashier));
			expect(asked).toMatchObject({ code: 'cash_sheet_shut_ask', params: { day: PAID, way: 'in' } });
			expect(Object.keys(asked.params)).not.toContain('beforeINR');
			expect(await refused(collected(id, owner))).toMatchObject({
				code: 'cash_sheet_shut',
				params: { day: PAID, way: 'in', amountINR: 2_100, beforeINR: 0, afterINR: -2_100 },
			});
			// Nothing of either press is kept: no payment, no entry, and the sheet as it was.
			expect([await payments.listByOrder(id), await vouchers()]).toEqual([[], before]);
			expect((await sheet()).explained).toHaveLength(1);

			const rows = await AuditLogModel.distinct('_id');
			await collected(id, owner, 'Kept in the drawer, ৫ নভেম্বর');
			expect(await payments.listByOrder(id)).toEqual([
				expect.objectContaining({ amountINR: 2_100, receivedOn: PAID, state: 'received' }),
			]);
			expect(await vouchers()).toBe(before + 1);
			expect((await sheet()).explained?.map(({ reason }) => reason)).toEqual([
				null,
				'Kept in the drawer, ৫ নভেম্বর',
			]);
			expect(await logged(rows)).toEqual({
				late: [expect.objectContaining({ date: PAID, keyedLate: 5 })],
				sheet: [[{ field: 'difference', before: 0, after: -2_100 }]],
			});
			await shop.trial(TODAY);
		});
	});
});
