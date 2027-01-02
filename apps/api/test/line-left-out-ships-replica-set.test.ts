import { resolve } from 'node:path';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	CustomerModel,
	DATA_MIGRATIONS,
	getMongoose,
	LocationModel,
	LocationStockModel,
	MongoAdminOrderRepository,
	MongoDebitNoteRepository,
	MongoOrderPaymentRepository,
	MongoRefundVoucherRepository,
	MongoShipmentRepository,
	MongoShippingRuleRepository,
	MongoTaxInvoiceRepository,
	StockHoldModel,
} from '@saha-textile/adapters-db-mongo';
import {
	AdminOrderCreate,
	CouponWrite,
	ManualPaymentWrite,
	MoneyLandingWrite,
	MoneyLeftRefundWrite,
	type Order,
	ParcelStatusWrite,
	ParcelWrite,
	ReceiptBounced,
	ReviewSubmitRequest,
	ShippingSettings,
	StatusChangeWrite,
	type StockOutNote,
	StockOutRowWrite,
	type TaxInvoice,
} from '@saha-textile/contracts';
import { istDay, type NotificationMessage, type NotificationPort } from '@saha-textile/core-domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { AdminOrderCreateService } from '../src/admin-orders/admin-order-create.service';
import { AdminOrdersService } from '../src/admin-orders/admin-orders.service';
import { ReceiptUndoService } from '../src/admin-orders/receipt-undo.service';
import { CompanyService } from '../src/company/company.service';
import { DocumentFormatsService } from '../src/documents/document-formats.service';
import { invoicePaymentLine } from '../src/documents/payment-line';
import { NOTIFICATION_PORT } from '../src/infra/tokens';
import { MoneyLandingService } from '../src/ledger/money-landing';
import { CouponsService } from '../src/orders-setup/coupons.service';
import { ReviewsService } from '../src/media/reviews.service';
import { OpeningStockService } from '../src/purchasing/opening-stock.service';
import { RefundVouchersService } from '../src/returns/refund-vouchers.service';
import { ReturnsService } from '../src/returns/returns.service';
import { NoteInvoiceService } from '../src/stock-out-notes/note-invoice.service';
import { StockOutNotesService } from '../src/stock-out-notes/stock-out-notes.service';
import { bootOn, canRun, key, owner, OWNER_ID, service, shutDown } from './accuracy/boot';
import { addCatalogue, CATALOGUE } from './accuracy/catalogue';
import { oneStore } from './accuracy/one-store';

/**
 * An order one of whose lines its stock-out note left out whole, on the whole API and a real replica set: checked,
 * invoiced, shipped and delivered, in one parcel and in two. The order closes without that line, which stays held where
 * the note put it, is in no parcel, on no challan and on no return form, and whose money goes back once.
 *
 *   RUN_DB_IT=1 with a MONGODB_URI, then pnpm --filter @saha-textile/api exec vitest run test/line-left-out-ships-replica-set.test.ts
 */
const DATABASE = 'saha_textile_line_left_out_test';
const ACTOR = { id: OWNER_ID, name: 'Owner' } as never;
const RIGHTS = { belowCost: true, creditOverride: true, keepOpen: true };
const STOCK = 20;
const { tant, banarasi, kurta } = CATALOGUE;
type Item = (typeof CATALOGUE)[keyof typeof CATALOGUE];

describe.skipIf(!canRun())('an order with a line left out whole on its stock-out note', { timeout: 120_000 }, () => {
	let app: NestFastifyApplication;
	let storeId = '';
	let bankId = '';
	let sent: NotificationMessage[] = [];
	const today = istDay(new Date());
	const admin = () => service(app, AdminOrdersService);
	const stored = async (id: string) => (await new MongoAdminOrderRepository().findById(id)) as Order;
	const parcels = (id: string) => new MongoShipmentRepository().listByOrder(id);
	const invoices = (id: string) => new MongoTaxInvoiceRepository().listForOrder(id);
	const vouchers = (id: string) => new MongoRefundVoucherRepository().listForOrder(id);

	beforeAll(async () => {
		// The browser tests' small country files, which hold the State used here: without them the API reads the bucket's.
		process.env.GEO_DATA_DIR = resolve(__dirname, '../../../e2e/fixtures/geo');
		app = await bootOn(DATABASE);
		for (const step of ['0008', '0013']) await DATA_MIGRATIONS.find((row) => row.id.startsWith(step))?.up();
		const store = await oneStore(app, '2026-04-01');
		({ storeId, bankId } = store);
		await LocationModel.updateOne({ _id: storeId }, { $set: { shipsOnline: true } });
		await service(app, MoneyLandingService).save(
			MoneyLandingWrite.parse({ receivedByBank: store.bankId, expectedUpdatedAt: null }),
			OWNER_ID,
		);
		await service(app, CompanyService).saveFeatures({ tax_invoices: true }, OWNER_ID, true, null);
		await addCatalogue();
		await service(app, OpeningStockService).post(
			[tant, banarasi, kurta].map(({ sku }, index) => ({
				row: index + 1,
				sku,
				quantity: STOCK,
				unitCostINR: 1_000,
				receivedOn: null,
				note: '',
			})),
			`opening-${key()}`,
			OWNER_ID,
		);
		// The shop's own pre-made delivery rule, at no charge, so a staff order can be priced.
		await new MongoShippingRuleRepository().saveSettings(
			ShippingSettings.parse({
				domestic: { kind: 'ruleSet', ruleSetId: 'premade-add-per-unit' },
				international: { kind: 'ruleSet', ruleSetId: 'premade-add-per-unit' },
				defaultCharges: { domestic: 0, internationalFirst: 2_000, internationalFurther: 900 },
				revision: 1,
			}),
			0,
		);
		await CustomerModel.create({
			_id: 'cus_1',
			email: 'rina@example.test',
			displayName: 'Rina Das',
			status: 'active',
		} as never);
	}, 240_000);
	beforeEach(() => {
		vi.restoreAllMocks();
		sent = [];
		vi.spyOn(app.get<NotificationPort>(NOTIFICATION_PORT, { strict: false }), 'send').mockImplementation(
			async (message) => {
				sent.push(message);
				return { status: 'sent', providerMessageId: null, outboxEntryId: 'out_1' };
			},
		);
	});
	afterAll(async () => {
		await getMongoose().connection.dropDatabase();
		await shutDown(app);
	});

	const address = {
		fullName: 'Rina Das',
		line1: '10 Sample Street',
		city: 'Kolkata',
		state: 'West Bengal',
		subdivisionCode: 'WB',
		postalCode: '700016',
		countryCode: 'IN',
		mobile: { countryCallingCode: '91', number: '9830012345' },
	};
	/** An order staff make for a shopper, one piece of each item, paid in full by bank transfer. */
	const paidOrder = async (items: readonly Item[]) => {
		const made = await service(app, AdminOrderCreateService).create(
			AdminOrderCreate.parse({
				cart: {
					buyer: { kind: 'person', customerId: 'cus_1' },
					currency: 'INR',
					lines: items.map(({ productId, variantId }) => ({
						productId,
						variationId: variantId,
						quantity: 1,
					})),
				},
				delivery: { kind: 'new', address },
				billing: { kind: 'new', address },
				couponCodes: [],
				payment: {
					method: 'manual',
					payment: ManualPaymentWrite.omit({ revision: true }).parse({
						method: 'bankTransfer',
						amountINR: items.reduce((sum, item) => sum + item.priceINR, 0),
						reference: `UTR${key()}`,
						receivedOn: today,
					}),
				},
				idempotencyKey: key(),
			}),
			ACTOR,
			RIGHTS,
		);
		return made.id;
	};
	/** The order's stock-out note, every piece good but this item's one, if any, which is torn; then its tax invoice. */
	const invoicedWithout = async (id: string, torn: Item | null) => {
		const desk = service(app, StockOutNotesService);
		let [note] = (await desk.list(id, owner)) as StockOutNote[];
		for (const row of note?.rows ?? []) {
			const bad = row.variantId === torn?.variantId;
			const mark = StockOutRowWrite.parse({
				check: bad ? 'cant_go' : 'good',
				reason: bad ? 'damaged' : null,
				comment: bad ? 'Tear near the border' : '',
				outcome: bad ? 'leave_out' : null,
				revision: note?.revision,
			});
			note = await desk.check(id, note?.id ?? '', row.rowId, mark, owner);
		}
		await service(app, NoteInvoiceService).invoice(
			id,
			note?.id ?? '',
			{ revision: note?.revision ?? 0, moneyLeft: 'hold' },
			owner,
		);
	};
	const place = async ({ variantId }: Item) => {
		const row = await LocationStockModel.findById(`${variantId}:${storeId}`).lean<{
			onHand: number;
			held: number;
			reserved: number;
		}>();
		return [row?.onHand, row?.held, row?.reserved];
	};
	const openHolds = async ({ variantId }: Item) =>
		(
			await StockHoldModel.find({ variantId }).lean<
				{ quantity: number; reason: string; locationId: string; status: string }[]
			>()
		).map((hold) => [hold.quantity, hold.reason, hold.locationId, hold.status]);
	const shipped = (tracking: string, over: object = {}) => ({
		courierName: 'DTDC',
		trackingNumber: tracking,
		shippedOn: today,
		...over,
	});
	const ship = async (id: string, over: object = {}) =>
		admin().changeStatusFromMenu(
			id,
			StatusChangeWrite.parse({
				to: 'shipped',
				shipped: shipped('D100', over),
				revision: (await stored(id)).revision,
			}),
			ACTOR,
		);
	const skusIn = (order: Order, lineIds: readonly string[]) =>
		lineIds.map((lineId) => order.lines.find((line) => line.lineId === lineId)?.sku);
	/** What the buyer was told of parcels: the message, its channel, this parcel's pieces, the order's, and whether all went. */
	const told = () =>
		sent
			.filter((message) => /^order_(shipped|delivered)$/.test(message.templateKey))
			.map(({ templateKey, channel, variables }) => [
				templateKey,
				channel,
				variables?.['parcel_items'],
				variables?.['order_items'],
				variables?.['all_done'],
			]);
	const giveBack = async (id: string, revision: number) =>
		service(app, RefundVouchersService).giveBackLeft(
			id,
			MoneyLeftRefundWrite.parse({
				revision,
				refund: { how: 'bank_transfer', ledgerId: bankId, reference: `UTR${key()}` },
			}),
			ACTOR,
		);

	it('ships and is delivered in one parcel; the piece left out stays held and its money goes back once', async () => {
		const before = { good: await place(tant), torn: await place(banarasi) };
		expect([before.good, before.torn]).toEqual([
			[STOCK, 0, 0],
			[STOCK, 0, 0],
		]);
		const id = await paidOrder([tant, banarasi]);
		await invoicedWithout(id, banarasi);
		expect(await stored(id)).toMatchObject({
			status: 'packed',
			moneyLeft: { amountINR: banarasi.priceINR, settledAt: null },
		});

		// Shipped pressed twice at once: one parcel, with the good piece alone.
		const { revision } = await stored(id);
		const pressed = await raceAtOnce(2, () =>
			admin().changeStatusFromMenu(
				id,
				StatusChangeWrite.parse({ to: 'shipped', shipped: shipped('D100'), revision }),
				ACTOR,
			),
		);
		expect(pressed.filter((one) => one.ok)).toHaveLength(1);
		const [parcel, ...more] = await parcels(id);
		expect(more).toEqual([]);
		const order = await stored(id);
		expect(order.status).toBe('shipped');
		expect(skusIn(order, parcel?.lineIds ?? [])).toEqual([tant.sku]);
		expect(parcel?.challans).toEqual([]);
		// Nothing is sold again as it leaves, and the piece left out is where the note put it.
		expect(await place(tant)).toEqual([STOCK - 1, 0, 0]);
		expect(await place(banarasi)).toEqual([STOCK, 1, 0]);
		expect(await openHolds(banarasi)).toEqual([[1, 'damaged', storeId, 'open']]);

		await admin().changeStatusFromMenu(
			id,
			StatusChangeWrite.parse({
				to: 'delivered',
				delivered: { deliveredOn: today },
				revision: order.revision,
			}),
			ACTOR,
		);
		const closed = await stored(id);
		expect(closed.status).toBe('delivered');
		expect(closed.closedAt).toBeTruthy();
		expect(closed.parcelState).toEqual({ waiting: 0, delivered: 1 });
		// The buyer is told once of each, and that the one piece that goes is all of it.
		expect(told()).toEqual([
			['order_shipped', 'email', '1', '1', true],
			['order_shipped', 'sms', '1', '1', true],
			// The order delivered as a whole speaks of no parcel.
			['order_delivered', 'email', '', '', true],
			['order_delivered', 'sms', '', '', true],
		]);
		// Only what went can come back.
		const form = await service(app, ReturnsService).view(id);
		expect(form.returnable.map((line) => line.sku)).toEqual([tant.sku]);
		// And only what went can be reviewed: the product page doesn't offer the other, and the server refuses it.
		const reviews = service(app, ReviewsService);
		expect(await reviews.mine('cus_1', tant.productId)).toEqual({ state: 'can_review', orderId: id });
		expect(await reviews.mine('cus_1', banarasi.productId)).toEqual({ state: 'needs_delivery' });
		const review = (productId: string) =>
			reviews.submit(
				'cus_1',
				ReviewSubmitRequest.parse({ orderId: id, productId, rating: 5, title: 'Lovely', body: 'Soft cotton' }),
			);
		await expect(review(banarasi.productId)).rejects.toMatchObject({
			response: { issues: [{ code: 'not_a_verified_buyer' }] },
		});
		expect(await review(tant.productId)).toMatchObject({ productId: tant.productId, status: 'pending' });
		expect((await invoices(id)).map((invoice) => [invoice.totalINR, invoice.orderDate])).toEqual([
			[tant.priceINR, today],
		]);

		// Its money goes back once, however often it is pressed.
		const presses = await raceAtOnce(2, () => giveBack(id, closed.revision));
		expect(presses.filter((one) => one.ok)).toHaveLength(1);
		await expect(giveBack(id, (await stored(id)).revision)).rejects.toThrow('money_left_none');
		expect((await vouchers(id)).map(({ reason, amountINR }) => [reason, amountINR])).toEqual([
			['pieces_left_out', banarasi.priceINR],
		]);
		expect((await stored(id)).moneyLeft?.settledAt).toBeTruthy();
		// The one payment was for more than this invoice: it is named without an amount, and stays named as it was.
		const reference = (await new MongoOrderPaymentRepository().listByOrder(id))[0]?.reference;
		expect((await invoices(id)).map((invoice) => invoicePaymentLine(invoice, 0))).toEqual([
			`Paid · Bank transfer · ref ${reference}`,
		]);
		// The torn piece waits where it was for somebody's decision: giving the money back moves no stock.
		expect([await place(tant), await place(banarasi)]).toEqual([
			[STOCK - 1, 0, 0],
			[STOCK, 1, 0],
		]);
	});

	it('ships in two parcels, the line between them left out: the second takes the rest and closes the order', async () => {
		const before = { tant: await place(tant), banarasi: await place(banarasi), kurta: await place(kurta) };
		const id = await paidOrder([tant, banarasi, kurta]);
		await invoicedWithout(id, banarasi);
		const packed = await stored(id);
		const lineOf = (item: Item) => packed.lines.find((line) => line.sku === item.sku)?.lineId as string;

		await ship(id, { pieces: [{ lineId: lineOf(tant), quantity: 1 }] });
		const split = await admin().detail(id);
		expect(split.order.status).toBe('shipped');
		// One piece waits for a parcel, and it is not the one left out.
		expect(split.parcels).toMatchObject({ orderItems: 2, shippedItems: 1, leftByLine: { [lineOf(kurta)]: 1 } });
		expect(split.parcels?.unshippedLineIds).toEqual([lineOf(kurta)]);

		await admin().addParcel(
			id,
			ParcelWrite.parse({
				shipped: shipped('D200', { lineIds: [lineOf(kurta)] }),
				revision: split.order.revision,
			}),
			ACTOR,
		);
		// A parcel before the last is told by email alone.
		expect(told()).toEqual([
			['order_shipped', 'email', '1', '2', false],
			['order_shipped', 'email', '1', '2', true],
			['order_shipped', 'sms', '1', '2', true],
		]);
		const left = await parcels(id);
		expect(left.map((parcel) => skusIn(packed, parcel.lineIds))).toEqual([[tant.sku], [kurta.sku]]);
		// One invoice in two parcels: a challan travels with each, and neither names the piece left out.
		const challans = left.flatMap((parcel) => parcel.challans);
		expect(challans.map((one) => [one.parcelNo, one.parcelsOf, one.rows.map((row) => row.sku)])).toEqual([
			[1, 2, [tant.sku]],
			[2, 2, [kurta.sku]],
		]);
		expect(challans.reduce((sum, one) => sum + one.totalINR, 0)).toBeCloseTo(tant.priceINR + kurta.priceINR, 2);

		for (const [index, parcel] of left.entries()) {
			const now = await stored(id);
			await admin().moveParcel(
				id,
				parcel.id,
				ParcelStatusWrite.parse({ to: 'delivered', deliveredOn: today, revision: now.revision }),
				ACTOR,
			);
			expect((await stored(id)).status).toBe(index === 0 ? 'shipped' : 'delivered');
		}
		expect((await stored(id)).parcelState).toEqual({ waiting: 0, delivered: 2 });
		const form = await service(app, ReturnsService).view(id);
		expect(form.returnable.map((line) => line.sku)).toEqual([tant.sku, kurta.sku]);
		expect(form.parcels.flatMap((parcel) => parcel.pieces.map((piece) => piece.lineId))).toEqual([
			lineOf(tant),
			lineOf(kurta),
		]);
		const moved = (was: unknown[], by: number[]) => was.map((count, index) => Number(count) + (by[index] ?? 0));
		expect(await place(tant)).toEqual(moved(before.tant, [-1]));
		expect(await place(kurta)).toEqual(moved(before.kurta, [-1]));
		expect(await place(banarasi)).toEqual(moved(before.banarasi, [0, 1]));
		const { revision } = await stored(id);
		await giveBack(id, revision);
		expect((await vouchers(id)).map(({ reason, amountINR }) => [reason, amountINR])).toEqual([
			['pieces_left_out', banarasi.priceINR],
		]);
	});

	it('says on each paper how it was paid, and nothing that comes later changes what it says', async () => {
		const payments = new MongoOrderPaymentRepository();
		const lines = async (id: string) => ({
			invoices: (await invoices(id)).map((invoice) => invoicePaymentLine(invoice, 0)),
			notes: await Promise.all(
				(await new MongoDebitNoteRepository().listForOrder(id)).map((note) =>
					service(app, ReturnsService).paymentLineOf(note),
				),
			),
		});
		const pay = async (id: string, amountINR: number, reference: string) =>
			admin().recordPayment(
				id,
				ManualPaymentWrite.parse({
					method: 'upi',
					amountINR,
					reference,
					receivedOn: today,
					revision: (await stored(id)).revision,
				}),
				ACTOR,
			);
		/** Two sarees in two parcels, the second at an extra ₹80 delivery: a supplementary invoice bills it. */
		const inTwoParcels = async (between: (id: string) => Promise<unknown>) => {
			const id = await paidOrder([tant, kurta]);
			const reference = (await payments.listByOrder(id))[0]?.reference;
			await invoicedWithout(id, null);
			const lineOf = (order: Order, item: Item) => order.lines.find((line) => line.sku === item.sku)?.lineId;
			const order = await stored(id);
			await ship(id, { pieces: [{ lineId: lineOf(order, tant), quantity: 1 }], extraDeliveryINR: 80 });
			await between(id);
			await admin().addParcel(
				id,
				ParcelWrite.parse({
					shipped: shipped('D300', { lineIds: [lineOf(order, kurta)] }),
					revision: (await stored(id)).revision,
				}),
				ACTOR,
			);
			return { id, paid: `Paid · Bank transfer · ref ${reference}` };
		};

		// The charge is paid after its paper is made: no line until the money covers it, and the line stands from then on.
		const later = await inTwoParcels(async () => undefined);
		expect(await lines(later.id)).toEqual({ invoices: [later.paid], notes: [null] });
		await pay(later.id, 30, 'UPI1');
		expect((await lines(later.id)).notes).toEqual([null]);
		await pay(later.id, 50, 'UPI2');
		const covered = ['Paid · UPI ₹30.00 (ref UPI1), UPI ₹50.00 (ref UPI2)'];
		expect(await lines(later.id)).toEqual({ invoices: [later.paid], notes: covered });
		// One of them bounces afterwards, by the order page's own action, and the order owes its money again.
		const upi = (await payments.listByOrder(later.id)).find((payment) => payment.reference === 'UPI2');
		await service(app, ReceiptUndoService).paymentBounced(
			later.id,
			upi?.id ?? '',
			ReceiptBounced.parse({ returnedOn: today, reason: 'Returned by the bank' }),
			owner,
			ACTOR,
		);
		expect((await stored(later.id)).balance?.dueINR).toBe(50);
		expect(await lines(later.id)).toEqual({ invoices: [later.paid], notes: covered });

		// Paid before the second parcel left: the note keeps the money it found, and names where it came from.
		const ahead = await inTwoParcels((id) => pay(id, 80, 'UPI3'));
		const [note] = await new MongoDebitNoteRepository().listForOrder(ahead.id);
		expect(note?.paidAhead).toEqual({
			amountINR: 80,
			payments: [{ paymentId: expect.any(String), method: 'upi', amountINR: 80, reference: 'UPI3' }],
			owedBeforeINR: 0,
		});
		expect(await lines(ahead.id)).toEqual({ invoices: [ahead.paid], notes: ['Paid · UPI · ref UPI3'] });
	});

	it('invoices an order a coupon pays for entirely, and says that there is nothing to pay', async () => {
		await service(app, CouponsService).create(
			CouponWrite.parse({
				code: 'WHOLE-100',
				title: 'The whole order',
				kind: 'percentOff',
				value: 100,
				scope: { kind: 'wholeOrder' },
			}),
			OWNER_ID,
		);
		const { id } = await service(app, AdminOrderCreateService).create(
			AdminOrderCreate.parse({
				cart: {
					buyer: { kind: 'person', customerId: 'cus_1' },
					currency: 'INR',
					lines: [{ productId: tant.productId, variationId: tant.variantId, quantity: 1 }],
				},
				delivery: { kind: 'new', address },
				billing: null,
				couponCodes: ['WHOLE-100'],
				payment: { method: 'paymentLink' },
				idempotencyKey: key(),
			}),
			ACTOR,
			RIGHTS,
		);
		expect(await stored(id)).toMatchObject({ status: 'placed', paymentStatus: 'paid', totalINR: 0 });
		await invoicedWithout(id, null);
		const [invoice] = await invoices(id);
		expect(invoice).toMatchObject({ totalINR: 0, paid: { payments: [], dueINR: 0 } });
		expect(invoicePaymentLine(invoice as TaxInvoice, 0)).toBe(
			'Nothing to pay: the discounts cover the whole order',
		);
		expect((await stored(id)).status).toBe('packed');
	});

	it('keeps who printed its note first while two print it and a piece is marked, and shows it once in the history', async () => {
		vi.spyOn(app.get(DocumentFormatsService, { strict: false }), 'renderActive').mockResolvedValue(
			new Uint8Array([37]),
		);
		const id = await paidOrder([tant, kurta]);
		const desk = service(app, StockOutNotesService);
		const [note] = (await desk.list(id, owner)) as StockOutNote[];
		const printsIn = async () =>
			(await admin().detail(id)).order.history.filter(({ kind }) => kind === 'notePrinted');
		expect(await printsIn()).toEqual([]);
		const mark = StockOutRowWrite.parse({ check: 'good', revision: note?.revision });
		const noteId = note?.id ?? '';
		const [printed] = await Promise.all([
			raceAtOnce(2, () => desk.print(id, noteId, owner)),
			// Refused when a print was kept first: the screen reads the note again and the piece is marked then.
			desk.check(id, noteId, note?.rows[0]?.rowId ?? '', mark, owner).catch(() => null),
		]);
		expect(printed.filter((one) => one.ok)).toHaveLength(2);
		const first = await printsIn();
		expect(first).toMatchObject([{ by: OWNER_ID, detail: { note: note?.number } }]);
		// Printed or opened again: the first print stands, with its own hour.
		await desk.print(id, noteId, owner);
		expect(await printsIn()).toEqual(first);
		// Read from the note: the order keeps no copy.
		expect((await stored(id)).history.map(({ kind }) => kind)).not.toContain('notePrinted');
	});
});
