import { resolve } from 'node:path';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	AuditLogModel,
	CategoryModel,
	CustomerModel,
	getMongoose,
	LocationStockModel,
	MongoAdminOrderRepository,
	MongoCustomerRepository,
	MongoInventoryCostLayerRepository,
	MongoOrderPaymentRepository,
	MongoPaymentDisputeRepository,
	MongoProductRepository,
	MongoProductVariantRepository,
	MongoShipmentRepository,
	OrderModel,
} from '@saha-textile/adapters-db-mongo';
import {
	AdminOrderCreate,
	type AdminOrderDetail,
	type CashBox,
	CashSettingsWrite,
	JournalVoucherWrite,
	Order,
	OrderPayment,
	PaymentDisputeCloseWrite,
	PaymentDisputeOpenWrite,
	PettyExpenseWrite,
	Product,
	ProductVariant,
	Shipment,
} from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { AdminOrderCreateService } from '../src/admin-orders/admin-order-create.service';
import { ledgersUnder } from '../src/cash/cash-books';
import { CashService } from '../src/cash/cash.service';
import { PettyService } from '../src/cash/petty.service';
import { PaymentDisputesController } from '../src/disputes/payment-disputes.controller';
import { LedgerService } from '../src/ledger/ledger.service';
import { canRun, count, gstin, key, OWNER_ID, owner, rs, service, shutDown } from './accuracy/boot';
import { type Answer, ask, copiesOn, signIn, type SignedIn } from './accuracy/over-http';
import { formKey, type Save, savesOnce } from './accuracy/saves-once';
import { ACTOR, TwoAccounts } from './accuracy/two-accounts';

/**
 * Orders, returns, disputes, cash, customers and businesses: each save adds one record, however often its form is sent
 * and to whichever copy of the API (`savesOnce`).
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_once_orders_test -- pnpm --filter @saha-textile/api exec vitest run test/once-orders-replica-set.test.ts
 */
const DATABASE = 'saha_textile_once_orders_test';
const [ORDERED, SENT, TODAY] = ['2026-11-16', '2026-11-17', '2026-11-20'];
const PRICE = 1_050;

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

describe.skipIf(!canRun())('saves of the order, cash, customer and business pages', { timeout: 90_000 }, () => {
	let copies: [NestFastifyApplication, NestFastifyApplication];
	let person: SignedIn;
	let shop: TwoAccounts;
	let business = '';
	let made = 0;
	const next = () => (made += 1);
	const orders = new MongoAdminOrderRepository();
	const at = <T>(type: abstract new (...args: never[]) => T): T => service(copies[0], type);

	beforeAll(async () => {
		// The browser tests' small country files: without them the API reads the bucket's.
		process.env.GEO_DATA_DIR = resolve(__dirname, '../../../e2e/fixtures/geo');
		copies = (await copiesOn(DATABASE, 2)) as typeof copies;
		vi.useFakeTimers({ toFake: ['Date'] });
		shop = new TwoAccounts(copies[0]);
		await shop.setUp('2026-04-01', ORDERED);
		await onSale();
		business = await shop.business({}, null);
		await shop.order('b2b', business, 50_000);
		shop.today(TODAY);
		person = await signIn(copies[0], OWNER_ID);
	}, 300_000);
	afterAll(async () => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		await getMongoose().connection.dropDatabase();
		await copies[1].close();
		await shutDown(copies[0]);
	});

	/** One saree, plenty of it at the store, and the customer who buys it. */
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
			returnable: true,
		});
		await new MongoProductRepository().save(
			Product.parse({
				id: 'p_1',
				type: 'simple',
				sku: 'ST-1',
				title: { en: 'Tant Saree' },
				slug: 'tant-saree',
				basePriceINR: PRICE,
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
				priceINR: PRICE,
				stock: { tracked: true, quantity: 1_000, held: 0 },
			}),
		);
		await LocationStockModel.create({
			_id: `v_1:${shop.storeId}`,
			variantId: 'v_1',
			productId: 'p_1',
			locationId: shop.storeId,
			onHand: 1_000,
			held: 0,
			reserved: 0,
			updatedAt: `${ORDERED}T06:00:00.000Z`,
		} as never);
		await new MongoInventoryCostLayerRepository().createLayer({
			id: 'lay_1',
			variantId: 'v_1',
			purchaseInvoiceId: null,
			sourceType: 'opening_stock',
			sourceLineId: null,
			sourceNumber: 'OS/1',
			unitCostINR: 600,
			quantityReceived: 1_000,
			quantityRemaining: 1_000,
			receivedAt: '2026-04-01T06:00:00.000Z',
		});
		await CustomerModel.create({
			_id: 'cus_1',
			email: 'priya@example.test',
			displayName: 'Priya Sharma',
			status: 'active',
		} as never);
	};

	const address = { ...HOME, stateCode: '19', country: 'IN' };
	/** Priya's order of twenty sarees, packed. */
	const placed = async (id: string) => {
		shop.today(ORDERED);
		const total = PRICE * 20;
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
						quantity: 20,
						unitPriceINR: PRICE,
						unitPricePaid: PRICE,
						lineTotalINR: total,
						lineTotalPaid: total,
						held: true,
						fromLocationId: shop.storeId,
						tax: { hsn: '520852' },
					},
				],
				subtotalINR: total,
				subtotalPaid: total,
				totalINR: total,
				totalPaid: total,
				status: 'packed',
				paymentStatus: 'unpaid',
				channel: 'admin',
				shipsFromLocationId: shop.storeId,
				buyer: { kind: 'person', customerId: 'cus_1', name: 'Priya Sharma' },
				addresses: { billing: address, delivery: address },
				createdAt: new Date().toISOString(),
			}),
			null,
		);
		return id;
	};
	/** …invoiced, and a parcel of its pieces that left on the 17th; one that arrived when `deliveredOn` is given. */
	const shipped = async (id: string, quantity: number, deliveredOn: string | null) => {
		await placed(id);
		shop.today(SENT);
		await shop.invoice(id);
		await new MongoShipmentRepository().save(
			Shipment.parse({
				id: `shp_${id}`,
				orderId: id,
				number: `ST-${id}/P1`,
				lineIds: [`${id}_1`],
				pieces: [{ lineId: `${id}_1`, quantity }],
				mode: 'manual',
				courierName: 'India Post',
				trackingNumber: 'EE 1',
				status: deliveredOn ? 'delivered' : 'shipped',
				shippedOn: SENT,
				deliveredOn,
				createdAt: `${SENT}T06:00:00.000Z`,
				createdBy: null,
			}),
		);
		await OrderModel.updateOne({ _id: id }, { $set: { status: deliveredOn ? 'delivered' : 'shipped' } });
		return id;
	};

	/** What a save works on, made the first time it is asked for, while it is still the day the pages are open. */
	const once = <T>(make: () => Promise<T>) => {
		let kept: Promise<T> | undefined;
		return () =>
			(kept ??= make().finally(() => {
				shop.today(TODAY);
			}));
	};
	const unpaid = once(() => placed('unpaid'));
	const onTheWay = once(() => shipped('on_the_way', 1, null));
	const delivered = once(() => shipped('delivered', 20, SENT));
	const keptOpen = once(async () => {
		const home = { kind: 'new', address: HOME };
		const { id } = await at(AdminOrderCreateService).create(
			AdminOrderCreate.parse({
				cart: {
					buyer: { kind: 'person', customerId: 'cus_1' },
					currency: 'INR',
					lines: [{ productId: 'p_1', variationId: 'v_1', quantity: 1 }],
				},
				delivery: home,
				billing: home,
				couponCodes: [],
				payment: { method: 'keepOpen' },
				idempotencyKey: key(),
			}),
			ACTOR,
			{ belowCost: true, creditOverride: true, keepOpen: true },
		);
		return id;
	});
	/** A PayPal dispute lost on the 18th: Priya owes the money again. */
	const lost = once(async () => {
		const id = await placed('disputed');
		await new MongoOrderPaymentRepository().save(
			OrderPayment.parse({
				id: `pay_${id}`,
				orderId: id,
				method: 'gateway',
				state: 'received',
				amountINR: PRICE * 20,
				currency: 'GBP',
				amount: 200,
				reference: `CAP${id}`,
				gateway: { id: 'paypal', attemptId: `att_${id}`, reference: `CAP${id}`, requestId: null },
				receivedOn: ORDERED,
				receiptNumber: null,
				recordedBy: null,
				recordedAt: `${ORDERED}T06:00:00.000Z`,
			}),
		);
		shop.today(SENT);
		await shop.invoice(id);
		shop.today(TODAY);
		const disputes = at(PaymentDisputesController);
		const { id: dispute, version } = await disputes.record(
			id,
			PaymentDisputeOpenWrite.parse({
				caseId: 'PP-1',
				openedOn: '2026-11-18',
				amount: 200,
				heldINR: PRICE * 20,
			}),
			owner,
		);
		await disputes.close(
			dispute,
			PaymentDisputeCloseWrite.parse({ outcome: 'lost', version, on: '2026-11-18' }),
			owner,
		);
		return dispute;
	});
	/** Two boxes with their floats, both sheets open. */
	const tills = once(async () => {
		const cash = at(CashService);
		const { settings } = await cash.settingsView();
		const box = (name: string, kind: 'day_sheet' | 'fixed_float') => ({
			name,
			locationId: shop.storeId,
			kind,
			floatPaise: rs(5_000),
			countedBy: 'cashier',
			reviewedBy: 'location_manager',
		});
		await cash.saveSettings(
			CashSettingsWrite.parse({
				boxes: [box('Counter', 'day_sheet'), box('Petty', 'fixed_float')],
				denominations: settings.denominations,
				rules: settings.rules,
				expectedUpdatedAt: settings.updatedAt,
			}),
			OWNER_ID,
		);
		const { boxes } = await cash.settingsView();
		const chart = await at(LedgerService).chart();
		const capital = chart.ledgers.find((ledger) => /capital/i.test(ledger.name))?.id;
		await at(LedgerService).postByHand(
			JournalVoucherWrite.parse({
				idempotencyKey: key(),
				kind: 'receipt',
				date: TODAY,
				narration: 'The floats',
				lines: [
					...boxes.map(({ ledgerId }) => ({
						ledgerId,
						locationId: shop.storeId,
						debitPaise: rs(5_000),
					})),
					{ ledgerId: capital, locationId: shop.storeId, creditPaise: rs(10_000) },
				],
			}),
			owner,
		);
		const sheets: string[] = [];
		for (const { id } of boxes)
			sheets.push((await cash.open({ boxId: id, count: count(5_000), carryDifference: false }, owner)).sheet.id);
		return {
			counterSheet: String(sheets[0]),
			petty: boxes[1] as CashBox,
			head: String(ledgersUnder(chart, 'petty_expenses')[0]?.id),
		};
	});
	const tea = async () => {
		const { petty, head } = await tills();
		return {
			boxId: petty.id,
			headLedgerId: head,
			amountPaise: rs(20),
			paidTo: `Tea stall ${next()}`,
			whatFor: 'Tea',
		};
	};

	const revision = async (id: string) => ((await orders.findById(id)) as Order).revision;
	const body = (save: Save) => save.body as Record<string, unknown>;
	const withBody = (save: Save, over: Record<string, unknown>): Save => ({
		...save,
		body: { ...body(save), ...over },
	});
	const savedAddress = () => ({ ...HOME, label: `Home ${next()}`, isDefault: false });
	const noStreet = (save: Save) => withBody(save, { line1: '' });

	savesOnce(
		() => ({ copies, person }),
		[
			{
				route: 'POST /admin/customers',
				make: () => {
					const n = next();
					return {
						url: '/admin/customers',
						body: {
							displayName: 'Rina Das',
							email: `rina${n}@example.test`,
							phone: `+9198300${10_000 + n}`,
							activationChannels: ['email'],
						},
					};
				},
				changed: (save) => withBody(save, { displayName: 'Rina Dey' }),
				refused: (save) => withBody(save, { email: 'priya@example.test' }),
			},
			{
				route: 'POST /admin/customers/:customerId/addresses',
				make: () => ({ url: '/admin/customers/cus_1/addresses', body: savedAddress() }),
				changed: (save) => withBody(save, { line1: '12 Sample Street' }),
				refused: noStreet,
			},
			{
				route: 'POST /admin/customers/:customerId/address-book',
				make: () => ({ url: '/admin/customers/cus_1/address-book', body: savedAddress() }),
				changed: (save) => withBody(save, { line1: '12 Sample Street' }),
				refused: noStreet,
			},
			{
				route: 'POST /admin/businesses',
				make: () => {
					const n = next();
					return {
						url: '/admin/businesses',
						body: {
							legalName: `Bose Textiles ${n}`,
							businessType: 'other',
							kind: 'regular',
							gstin: gstin('19', `AABFB${1000 + n}K`),
							stateCode: '19',
							registeredAddress: { line: '41 Gariahat Road', city: 'Kolkata', pin: '700029' },
							sellsToUs: false,
							customer: { zoneId: 'zone_retail', creditLimitINR: 50_000, creditDays: 30 },
						},
					};
				},
				changed: (save) => withBody(save, { tradeName: 'Bose Boutique' }),
				refused: (save) => withBody(save, { gstin: `${String(body(save)['gstin']).slice(0, -1)}!` }),
			},
			{
				route: 'POST /admin/businesses/:id/addresses',
				make: () => ({ url: `/admin/businesses/${business}/addresses`, body: savedAddress() }),
				changed: (save) => withBody(save, { line1: '12 Sample Street' }),
				refused: noStreet,
			},
			{
				route: 'POST /admin/businesses/:id/receipts',
				make: () => ({
					url: `/admin/businesses/${business}/receipts`,
					body: { method: 'bankTransfer', amountINR: 10, reference: `UTR ${next()}`, receivedOn: TODAY },
				}),
				changed: (save) => withBody(save, { amountINR: 11 }),
				refused: (save) => withBody(save, { receivedOn: '2027-11-20' }),
				numbered: true,
			},
			{
				route: 'POST /admin/orders/:id/comments',
				make: async () => {
					const id = await unpaid();
					return {
						url: `/admin/orders/${id}/comments`,
						body: { comment: `Rang the customer ${next()}`, revision: await revision(id) },
					};
				},
				changed: (save) => withBody(save, { comment: 'Wants it by Puja' }),
				refused: (save) => withBody(save, { comment: '' }),
			},
			{
				route: 'POST /admin/orders/:id/payments',
				make: async () => {
					const id = await unpaid();
					return {
						url: `/admin/orders/${id}/payments`,
						body: {
							method: 'bankTransfer',
							amountINR: 10,
							reference: `UTR ${next()}`,
							receivedOn: TODAY,
							revision: await revision(id),
						},
					};
				},
				changed: (save) => withBody(save, { amountINR: 11 }),
				refused: (save) => withBody(save, { receivedOn: '2027-11-20' }),
				numbered: true,
			},
			{
				route: 'POST /admin/orders/:id/parcels',
				make: async () => {
					const id = await onTheWay();
					return {
						url: `/admin/orders/${id}/parcels`,
						body: {
							shipped: {
								courierName: 'India Post',
								trackingNumber: `EE ${next()}`,
								shippedOn: TODAY,
								pieces: [{ lineId: `${id}_1`, quantity: 1 }],
							},
							revision: await revision(id),
						},
					};
				},
				changed: (save) => withBody(save, { comment: 'Left with the evening van' }),
				refused: (save) => withBody(save, { revision: 0 }),
				numbered: true,
			},
			{
				route: 'POST /admin/orders/:id/open/lines',
				make: async () => {
					const id = await keptOpen();
					return {
						url: `/admin/orders/${id}/open/lines`,
						body: {
							lines: [{ productId: 'p_1', variationId: 'v_1', quantity: 1 }],
							revision: await revision(id),
						},
					};
				},
				changed: (save) => withBody(save, { lines: [{ productId: 'p_1', variationId: 'v_1', quantity: 2 }] }),
				refused: (save) => withBody(save, { lines: [] }),
			},
			{
				route: 'POST /admin/orders/:id/returns',
				make: async () => {
					const id = await delivered();
					return {
						url: `/admin/orders/${id}/returns`,
						body: {
							lines: [{ lineId: `${id}_1`, quantity: 1 }],
							reason: 'damaged_on_arrival',
							how: 'pickup',
							refundTo: 'original_payment',
							note: `A pulled thread ${next()}`,
						},
					};
				},
				changed: (save) => withBody(save, { note: 'A stain' }),
				refused: (save) => withBody(save, { lines: [{ lineId: 'other_1', quantity: 1 }] }),
				numbered: true,
			},
			{
				route: 'POST /admin/orders/:id/price-adjustment',
				make: async () => {
					const id = await delivered();
					return {
						url: `/admin/orders/${id}/price-adjustment`,
						body: {
							lines: [{ lineId: `${id}_1`, lowerByINR: 1 }],
							reason: `Agreed on the phone ${next()}`,
							refundTo: 'original_payment',
						},
					};
				},
				changed: (save) => withBody(save, { reason: 'A loose thread' }),
				refused: (save) => withBody(save, { lines: [{ lineId: 'other_1', lowerByINR: 1 }] }),
			},
			{
				route: 'POST /admin/disputes/:id/recoveries',
				make: async () => {
					const id = await lost();
					return {
						url: `/admin/disputes/${id}/recoveries`,
						body: {
							amountINR: 10,
							on: TODAY,
							reference: `UTR ${next()}`,
							ledgerId: shop.bankId,
							version: (await new MongoPaymentDisputeRepository().get(id))?.version,
						},
					};
				},
				changed: (save) => withBody(save, { amountINR: 11 }),
				refused: (save) => withBody(save, { ledgerId: 'led_unknown' }),
				numbered: true,
			},
			{
				route: 'POST /admin/cash/sheets/:id/moves',
				make: async () => ({
					url: `/admin/cash/sheets/${(await tills()).counterSheet}/moves`,
					body: { kind: 'bank_withdrawal', amountPaise: rs(100), toId: shop.bankId, slip: `CHQ ${next()}` },
				}),
				changed: (save) => withBody(save, { amountPaise: rs(110) }),
				refused: (save) => withBody(save, { toId: 'led_unknown' }),
			},
			{
				// A deposit waits for a second person: the same route adds a request.
				route: 'POST /admin/cash/sheets/:id/moves',
				make: async () => ({
					url: `/admin/cash/sheets/${(await tills()).counterSheet}/moves`,
					body: { kind: 'bank_deposit', amountPaise: rs(10), toId: shop.bankId, slip: `DS ${next()}` },
				}),
				changed: (save) => withBody(save, { amountPaise: rs(11) }),
			},
			{
				// The answer says how many times the sheet was counted: a count sent twice is never the second one.
				route: 'POST /admin/cash/sheets/:id/count',
				make: async () => ({
					url: `/admin/cash/sheets/${(await tills()).counterSheet}/count`,
					body: { rows: [{ valuePaise: rs(100), kind: 'note', count: 1 }] },
				}),
				changed: (save) => withBody(save, { rows: [{ valuePaise: rs(100), kind: 'note', count: 2 }] }),
				refused: (save) => withBody(save, { rows: [{ valuePaise: rs(3), kind: 'note', count: 1 }] }),
			},
			{
				route: 'POST /admin/cash/petty',
				make: async () => ({ url: '/admin/cash/petty', body: await tea() }),
				changed: (save) => withBody(save, { whatFor: 'Tea and biscuits' }),
				refused: (save) => withBody(save, { headLedgerId: 'led_unknown' }),
				numbered: true,
			},
			{
				route: 'POST /admin/cash/boxes/:id/refill',
				make: async () => {
					const { petty } = await tills();
					await at(PettyService).pay(PettyExpenseWrite.parse(await tea()), owner);
					return {
						url: `/admin/cash/boxes/${petty.id}/refill`,
						body: { fromLedgerId: shop.bankId, amountPaise: rs(20) },
					};
				},
				changed: (save) => withBody(save, { amountPaise: rs(30) }),
				refused: (save) => withBody(save, { fromLedgerId: 'led_unknown' }),
			},
			{
				route: 'POST /admin/cash/claims',
				make: async () => ({
					url: '/admin/cash/claims',
					body: {
						locationId: shop.storeId,
						headLedgerId: (await tills()).head,
						amountPaise: rs(80),
						whatFor: `Auto fare ${next()}`,
						spentOn: TODAY,
					},
				}),
				changed: (save) => withBody(save, { amountPaise: rs(90) }),
				refused: (save) => withBody(save, { spentOn: '2027-11-20' }),
				numbered: true,
			},
		],
	);

	it.each(['/admin/customers/cus_1', '/admin/businesses/business'])(
		'says so when the address it saved at %s has been removed since',
		async (path) => {
			const owns = path.replace(/business$/, () => business);
			const save = { url: `${owns}/addresses`, body: savedAddress(), headers: formKey() };
			const { body: saved } = await ask(copies[0], person, save);
			const { addresses, revision } = saved as { addresses: { id: string }[]; revision?: number };
			const removed = await ask(copies[0], person, {
				method: 'DELETE',
				// A business's form names the copy it was opened from.
				url: `${owns}/addresses/${addresses.at(-1)?.id}${revision === undefined ? '' : `?revision=${revision}`}`,
			});
			expect(removed.refusal).toBeNull();
			expect(await ask(copies[1], person, save)).toMatchObject({
				status: 409,
				refusal: { code: 'once_saved_removed' },
			});
		},
	);

	describe('an order with "Save to the customer’s addresses" ticked', () => {
		/** A customer of their own for each test, and the checkout's form for them. */
		const buyer = async () => {
			const id = `cus_book_${next()}`;
			const who = { email: `${id}@example.test`, displayName: 'Rina Das', status: 'active' };
			await CustomerModel.create({ _id: id, ...who } as never);
			return id;
		};
		const form = (customerId: string) => ({
			cart: {
				buyer: { kind: 'person', customerId },
				currency: 'INR',
				lines: [{ productId: 'p_1', variationId: 'v_1', quantity: 1 }],
			},
			delivery: { kind: 'new', address: HOME, saveAs: 'Home' },
			billing: null,
			couponCodes: [],
			payment: { method: 'keepOpen' },
			idempotencyKey: key(),
		});
		const place = (copy: 0 | 1, body: object) => ask(copies[copy], person, { url: '/admin/orders', body });
		const idOf = ({ refusal, body }: Answer): string => {
			expect(refusal).toBeNull();
			return (body as AdminOrderDetail).order.id;
		};
		/** The customer's orders, the names of their saved addresses, and the edit log's lines about them. */
		const standing = async (customerId: string) => {
			const customer = await CustomerModel.findById(customerId).lean().exec();
			return {
				orders: await OrderModel.countDocuments({ 'buyer.customerId': customerId }),
				addresses: ((customer?.addresses ?? []) as { label: string }[]).map(({ label }) => label),
				lines: await AuditLogModel.countDocuments({
					action: 'customer.address.add',
					targetUserId: customerId,
					actorUserId: OWNER_ID,
				}),
			};
		};
		const once = { orders: 1, addresses: ['Home'], lines: 1 };
		const nothing = { orders: 0, addresses: [], lines: 0 };

		it('saves the order and the address once for a form sent to two copies at the same moment', async () => {
			for (let round = 0; round < 5; round += 1) {
				const customerId = await buyer();
				const body = form(customerId);
				const both = await raceAtOnce(2, (copy) => place(copy as 0 | 1, body));
				const ids = both.map((run) => (run.ok ? idOf(run.value) : Promise.reject(run.error as Error)));
				expect(new Set(await Promise.all(ids)).size).toBe(1);
				expect(await standing(customerId)).toEqual(once);
			}
		});

		it('saves neither when it stops between the two, and both when the form is sent again', async () => {
			const book = MongoCustomerRepository.prototype;
			const add = book.addAddress;
			const stops: ReadonlyArray<typeof add> = [
				// After the order, before its address; and right after the address.
				() => Promise.reject(new Error('the server stopped')),
				async function (this: MongoCustomerRepository, ...row) {
					await add.apply(this, row);
					throw new Error('the server stopped');
				},
			];
			for (const stop of stops) {
				const customerId = await buyer();
				const body = form(customerId);
				const stopped = vi.spyOn(book, 'addAddress').mockImplementationOnce(stop);
				expect((await place(0, body)).status).toBe(500);
				expect(stopped).toHaveBeenCalledOnce();
				stopped.mockRestore();
				expect(await standing(customerId)).toEqual(nothing);
				idOf(await place(1, body));
				expect(await standing(customerId)).toEqual(once);
			}
		});

		it('adds nothing when the form is sent again after its answer got lost', async () => {
			const customerId = await buyer();
			const body = form(customerId);
			const id = idOf(await place(0, body));
			for (const copy of [1, 0] as const) expect(idOf(await place(copy, body))).toBe(id);
			expect(await standing(customerId)).toEqual(once);
		});

		it('keeps one address of two orders placed at the same moment for the same place', async () => {
			const customerId = await buyer();
			const both = await raceAtOnce(2, (copy) => place(copy as 0 | 1, form(customerId)));
			const ids = both.map((run) => (run.ok ? idOf(run.value) : Promise.reject(run.error as Error)));
			expect(new Set(await Promise.all(ids)).size).toBe(2);
			expect(await standing(customerId)).toEqual({ ...once, orders: 2 });
		});
	});
});
