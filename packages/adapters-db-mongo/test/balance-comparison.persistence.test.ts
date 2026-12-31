import { InventoryCostLayer } from '@saha-textile/contracts';
import { compareBalances, describeBalances, type BalanceFigure } from '@saha-textile/core-domain';
import { beforeAll, describe, expect, it } from 'vitest';

import {
	AttributeDefinitionModel,
	CouponModel,
	CouponUseModel,
	CustomerWalletModel,
	EmployeeModel,
	ExpenseBillModel,
	GiftCardEntryModel,
	GiftCardLotModel,
	GiftCardModel,
	InventoryCostLayerModel,
	InventoryLedgerModel,
	JournalLineModel,
	LedgerModel,
	LocationModel,
	LocationStockModel,
	OrderModel,
	PartyOpeningModel,
	PaymentModel,
	PaymentVoucherModel,
	ProductModel,
	ProductVariantModel,
	PurchaseInvoiceModel,
	RefundVoucherModel,
	SelfInvoiceModel,
	ShopEventModel,
	SupplierPaymentModel,
	WalletEntryModel,
} from '../src/models/index';
import { MongoBalanceComparison } from '../src/repositories/balance-comparison';
import { MongoInventoryCostLayerRepository } from '../src/repositories/inventory.repository';
import { MongoStockMovement } from '../src/repositories/purchasing.repository';
import { MongoTransactionManager } from '../src/transaction-manager';

import { hasMongoEnv } from './mongo-test-env';
import { type Doc, everything, ownDatabase, put } from './own-database';

/** The nightly comparison of kept balances with what they were added up from: it names, and changes nothing. */
describe.runIf(hasMongoEnv())('kept balances beside their entries', () => {
	ownDatabase('balances');
	const balances = new MongoBalanceComparison();
	const look = (figure: BalanceFigure, after: string | null = null, limit = 50) =>
		balances.page(figure, after, limit);
	/** What a figure names, on its first page. */
	const named = async (figure: BalanceFigure) =>
		(await look(figure)).differences.map(({ name, says }) => `${name}: ${says}`);

	describe('stock', () => {
		const item = (id: string, stock: Doc | undefined) => ({
			_id: id,
			sku: id.toUpperCase(),
			productId: 'p',
			optionSelectionHash: id,
			stock,
		});
		const place = (variantId: string, locationId: string, counts: Doc) => ({
			_id: `${variantId}:${locationId}`,
			variantId,
			locationId,
			...counts,
		});
		const move = (id: string, variantId: string, locationId: string | undefined, deltas: Doc) => ({
			_id: id,
			variantId,
			locationId,
			...deltas,
		});
		const layer = (variantId: string, quantityRemaining: number) => ({
			_id: `lay_${variantId}`,
			variantId,
			quantityRemaining,
		});
		const godown = {
			_id: 'loc_g',
			shortCode: 'G',
			name: 'Godown',
			active: true,
			warehouse: true,
			shipsOnline: true,
		};
		const store = {
			_id: 'loc_s',
			shortCode: 'S',
			name: 'Store',
			active: true,
			warehouse: true,
			shipsOnline: false,
		};

		it('says nothing where item, places, movements, cost and the website’s share agree', async () => {
			await put(LocationModel, godown, store);
			await put(
				ProductVariantModel,
				item('v_ok', { tracked: true, quantity: 7, held: 1, reserved: 2, offWebsite: 2 }),
				// Its stock isn't kept: nothing has to have a cost.
				item('v_free', { tracked: false, quantity: -3 }),
				item('v_new', undefined),
			);
			await put(
				LocationStockModel,
				place('v_ok', 'loc_g', { onHand: 4, held: 0, reserved: 2 }),
				place('v_ok', 'loc_s', { onHand: 3, held: 1 }),
				place('v_free', 'loc_g', { onHand: -3 }),
			);
			await put(
				InventoryLedgerModel,
				move('m1', 'v_ok', 'loc_g', { quantityDelta: 5, heldDelta: 0 }),
				move('m2', 'v_ok', 'loc_g', { quantityDelta: -1, heldDelta: 0, reservedDelta: 2 }),
				move('m3', 'v_ok', 'loc_s', { quantityDelta: 3, heldDelta: 1 }),
				move('m4', 'v_free', 'loc_g', { quantityDelta: -3 }),
			);
			await put(InventoryCostLayerModel, layer('v_ok', 7));
			expect(await look('stock')).toEqual({ checked: 3, differences: [], next: null });
		});

		it('names each side that differs, by its SKU and its place', async () => {
			await put(LocationModel, store);
			await put(
				ProductVariantModel,
				item('v_a', { tracked: true, quantity: 5, held: 1 }),
				item('v_b', { tracked: true, quantity: 2 }),
			);
			await put(
				LocationStockModel,
				place('v_a', 'loc_s', { onHand: 4, held: 1 }),
				place('v_b', 'loc_x', { onHand: 2 }),
			);
			await put(
				InventoryLedgerModel,
				move('m1', 'v_a', 'loc_s', { quantityDelta: 4, heldDelta: 0 }),
				move('m2', 'v_b', undefined, { quantityDelta: 2 }),
			);
			await put(InventoryCostLayerModel, layer('v_b', 2));
			expect(await named('stock')).toEqual([
				'V_A: 5 in stock, its places say 4',
				'V_A at Store: 1 on hold, its movements say 0',
				'V_A: 5 in stock, 0 with a cost',
				'V_A: 0 kept off the website, its places say 3',
				// A place that is gone is named by its id, and pieces moved without a place by that.
				'V_B at loc_x: 2 in stock, its movements say 0',
				'V_B at no place: 0 in stock, its movements say 2',
			]);
			// While a place that began or stopped selling on the website is counted again, its share is left alone.
			await LocationModel.collection.updateOne({ _id: 'loc_s' } as never, { $set: { websiteRecount: 'r1' } });
			expect(await named('stock')).not.toContain('V_A: 0 kept off the website, its places say 3');
		});

		it('goes through a large shop a page at a time', async () => {
			const ids = ['v1', 'v2', 'v3', 'v4'];
			await put(ProductVariantModel, ...ids.map((id) => item(id, { tracked: true, quantity: 1 })));
			await put(InventoryCostLayerModel, ...ids.map((id) => layer(id, 1)));
			const first = await look('stock', null, 2);
			expect([first.checked, first.next]).toEqual([2, 'v2']);
			const second = await look('stock', first.next, 2);
			expect(second.differences.map(({ name }) => name)).toEqual(['V3', 'V4']);
			expect(await look('stock', second.next, 2)).toEqual({ checked: 0, differences: [], next: null });
			const { figures } = await compareBalances({ balances, atOnce: 3 });
			expect(figures[0]).toEqual({ figure: 'stock', checked: 4, different: 4, stopped: null });
		});

		describe('while pieces are sold and brought in', () => {
			beforeAll(async () => {
				// Written inside transactions below: the collections are there before the first one.
				await Promise.all(
					[LocationStockModel, InventoryLedgerModel, InventoryCostLayerModel].map((model) =>
						model.createCollection(),
					),
				);
			});

			it('never takes a move going on for a difference', async () => {
				await put(LocationModel, godown);
				await put(ProductVariantModel, item('v_busy', { tracked: true, quantity: 0, held: 0 }));
				const movement = new MongoStockMovement();
				const step = new MongoTransactionManager();
				const bringIn = (at: number) =>
					step.withTransaction(async (context) => {
						await movement.move(
							{
								variantId: 'v_busy',
								productId: 'p',
								quantityDelta: 1,
								heldDelta: 0,
								source: 'manual_adjustment',
								reasonCode: null,
								note: null,
								referenceType: null,
								referenceId: null,
								referenceNumber: null,
								actorUserId: null,
								approverUserId: null,
								locationId: 'loc_g',
								at: '2026-12-31T10:00:00.000Z',
							},
							context,
						);
						const layer = InventoryCostLayer.parse({
							id: `lay_${at}`,
							variantId: 'v_busy',
							unitCostINR: 100,
							quantityReceived: 1,
							quantityRemaining: 1,
							receivedAt: '2026-12-31T10:00:00.000Z',
						});
						await new MongoInventoryCostLayerRepository().createLayer(layer, context);
					});
				let busy = true;
				const moves = (async () => {
					for (let at = 0; at < 25; at += 1) await bringIn(at);
				})().finally(() => (busy = false));
				let looks = 0;
				while (busy) {
					expect(await named('stock')).toEqual([]);
					looks += 1;
				}
				await moves;
				expect(looks).toBeGreaterThan(3);
				expect(await look('stock')).toEqual({ checked: 1, differences: [], next: null });
			});
		});
	});

	it('compares a wallet with its entries, and names no person', async () => {
		await put(CustomerWalletModel, { _id: 'cus_1', balancePaise: 1_010 }, { _id: 'cus_2', balancePaise: 500 });
		await put(
			WalletEntryModel,
			{ _id: 'w1', customerId: 'cus_1', amountINR: 20.2 },
			{ _id: 'w2', customerId: 'cus_1', amountINR: -10.1 },
			{ _id: 'w3', customerId: 'cus_2', amountINR: 4 },
		);
		expect(await named('wallet')).toEqual(['Wallet of cus_2: keeps ₹5, its entries say ₹4']);
	});

	it('compares a gift card with its lots and its entries', async () => {
		const card = (id: string, last4: string, leftPaise?: number) => ({ _id: id, codeHash: id, last4, leftPaise });
		await put(GiftCardModel, card('gc_1', '1111', 30_000), card('gc_2', '2222', 5_000), card('gc_3', '3333'));
		await put(
			GiftCardLotModel,
			{ _id: 'l1', cardId: 'gc_1', leftPaise: 10_000 },
			{ _id: 'l2', cardId: 'gc_1', leftPaise: 20_000 },
			{ _id: 'l3', cardId: 'gc_2', leftPaise: 4_000 },
		);
		await put(
			GiftCardEntryModel,
			{ _id: 'e1', cardId: 'gc_1', amountPaise: 50_000 },
			{ _id: 'e2', cardId: 'gc_1', amountPaise: -20_000 },
			{ _id: 'e3', cardId: 'gc_2', amountPaise: 6_000 },
		);
		expect(await named('gift_card')).toEqual([
			'Gift card ending 2222 (gc_2): keeps ₹50, its lots say ₹40',
			'Gift card ending 2222 (gc_2): has lots of ₹40, its entries say ₹60',
		]);
	});

	it('compares a coupon’s count with the orders that used it', async () => {
		await put(CouponModel, { _id: 'c1', code: 'PUJA', usedCount: 3 }, { _id: 'c2', code: 'OK', usedCount: 0 });
		await put(CouponUseModel, { _id: 'u1', couponId: 'c1', orderId: 'o1' });
		expect(await look('coupon')).toEqual({
			checked: 2,
			differences: [{ name: 'Coupon PUJA', says: 'used 3 times, 1 orders used it' }],
			next: null,
		});
	});

	it('compares what an order says was paid with the payments that came in', async () => {
		const pay = (id: string, orderId: string, state: string, amountINR: number) => ({
			_id: id,
			orderId,
			state,
			amountINR,
		});
		await put(
			OrderModel,
			{ _id: 'o_1', orderNumber: 'ST-1', balance: { paidINR: 150.5 } },
			{ _id: 'o_2', orderNumber: null, balance: { paidINR: 0 } },
			{ _id: 'o_3', orderNumber: 'ST-3', balance: { paidINR: 80 } },
			// Without a summary there is nothing kept to compare.
			{ _id: 'o_4', orderNumber: 'ST-4' },
		);
		await put(
			PaymentModel,
			pay('p1', 'o_1', 'received', 100),
			pay('p2', 'o_1', 'refunded', 50.5),
			pay('p3', 'o_1', 'pending', 10),
			pay('p4', 'o_2', 'partRefunded', 20),
			pay('p5', 'o_4', 'received', 70),
		);
		expect(await look('order')).toEqual({
			checked: 3,
			differences: [
				{ name: 'Order o_2', says: 'says paid ₹0, its payments say ₹20' },
				{ name: 'Order ST-3', says: 'says paid ₹80, its payments say ₹0' },
			],
			next: null,
		});
	});

	describe('what is paid of a bill', () => {
		it('a purchase bill: its payments that stand, and set-offs that weren’t undone', async () => {
			await put(
				PurchaseInvoiceModel,
				{
					_id: 'pe_1',
					number: 'PE/1',
					paidINR: 118,
					businessSetOffs: [{ amountINR: 8 }, { amountINR: 5, undone: { on: '2026-12-30' } }],
				},
				{ _id: 'pe_2', number: null, billNumber: 'B-77', paidINR: 50 },
				{ _id: 'pe_3', number: null },
			);
			await put(
				SupplierPaymentModel,
				{ _id: 'sp1', purchaseEntryId: 'pe_1', amountINR: 100, tdsINR: 10, reversedAt: null },
				{ _id: 'sp2', purchaseEntryId: 'pe_2', amountINR: 20 },
				{ _id: 'sp3', purchaseEntryId: 'pe_2', amountINR: 30, reversedAt: '2026-12-30T06:00:00.000Z' },
			);
			expect(await look('purchase_bill')).toEqual({
				checked: 3,
				differences: [{ name: 'Bill B-77', says: 'says paid ₹50, its payments say ₹20' }],
				next: null,
			});
		});

		it('an expense bill, a self-invoice and an opening bill: their vouchers that weren’t cancelled', async () => {
			const voucher = (id: string, kind: string, against: string, more: Doc) => ({
				_id: id,
				number: id,
				against: { kind, id: against },
				status: 'paid',
				...more,
			});
			await put(
				ExpenseBillModel,
				{
					_id: 'eb_1',
					number: 'EB/1',
					paidINR: 121,
					setOffs: [{ amountINR: 20 }],
					businessSetOffs: [{ amountINR: 1 }],
				},
				{ _id: 'eb_2', number: 'EB/2', paidINR: 90 },
			);
			await put(SelfInvoiceModel, { _id: 'si_1', number: 'SI/1', paidINR: 40 });
			await put(
				PartyOpeningModel,
				{ _id: 'po_1', kind: 'bill', number: 'OLD-9', paidINR: 10 },
				// Money paid ahead under the old books is no bill.
				{ _id: 'po_2', kind: 'advance', number: 'ADV-1', paidINR: 999 },
			);
			await put(
				PaymentVoucherModel,
				voucher('v1', 'expenseBill', 'eb_1', { amountINR: 90, tdsINR: 9, exchangeINR: 1 }),
				voucher('v2', 'expenseBill', 'eb_2', { amountINR: 90, status: 'cancelled' }),
				voucher('v3', 'selfInvoice', 'si_1', { amountINR: 40 }),
				// The same id, of another kind of bill.
				voucher('v4', 'selfInvoice', 'po_1', { amountINR: 10 }),
			);
			expect(await named('expense_bill')).toEqual(['Bill EB/2: says paid ₹90, its payments say ₹0']);
			expect(await named('self_invoice')).toEqual([]);
			expect(await look('opening_bill')).toEqual({
				checked: 1,
				differences: [{ name: 'Bill OLD-9', says: 'says paid ₹10, its payments say ₹0' }],
				next: null,
			});
		});

		it('names a bill without a number by its id', async () => {
			await put(SelfInvoiceModel, { _id: 'si_draft', number: null, paidINR: 1 });
			expect(await named('self_invoice')).toEqual(['Bill si_draft: says paid ₹1, its payments say ₹0']);
		});
	});

	describe('refunds', () => {
		const paid = { state: 'refunded', amountINR: 100, refundedINR: 100, method: 'upi' };

		it('names an order whose refunds don’t tie with its payments, by its number or its id', async () => {
			await put(OrderModel, { _id: 'o_1', orderNumber: 'ST-1', status: 'delivered' });
			await put(PaymentModel, { _id: 'p_1', orderId: 'o_1', ...paid }, { _id: 'p_2', orderId: 'o_2', ...paid });
			await put(RefundVoucherModel, {
				_id: 'rv_1',
				number: 'RV/1',
				orderId: 'o_1',
				paymentId: 'p_1',
				amountINR: 150,
			});
			expect(await look('refund')).toEqual({
				checked: 1,
				differences: [
					{ name: 'Order ST-1', says: 'refunds add up to more than was paid (paid ₹100, refunded ₹150)' },
					{
						name: 'Order ST-1',
						says: 'one payment was refunded more than it paid (paid ₹100, refunded ₹150)',
					},
					{
						name: 'Order o_2',
						says: 'a payment reads as refunded with no refund voucher (paid ₹100, refunded ₹100)',
					},
				],
				next: null,
			});
		});

		it('says nothing when they tie', async () => {
			await put(PaymentModel, { _id: 'p_1', orderId: 'o_1', ...paid });
			await put(RefundVoucherModel, {
				_id: 'rv_1',
				number: 'RV/1',
				orderId: 'o_1',
				paymentId: 'p_1',
				amountINR: 100,
			});
			expect(await look('refund')).toEqual({ checked: 1, differences: [], next: null });
		});
	});

	describe('staff advances', () => {
		const advances = { _id: 'l_adv', name: 'Staff advances', systemKey: 'staff_advance' };
		const line = (id: string, debitPaise: number, creditPaise: number) => ({
			_id: id,
			ledgerId: 'l_adv',
			debitPaise,
			creditPaise,
		});

		it('compares what employees owe together with the ledger', async () => {
			await put(LedgerModel, advances, { _id: 'l_cash', name: 'Cash', systemKey: 'cash' });
			await put(
				EmployeeModel,
				{ _id: 'e1', advanceDueINR: 300 },
				{ _id: 'e2', advanceDueINR: 200.5 },
				{ _id: 'e3' },
			);
			expect(await named('staff_advance')).toEqual(['Staff advances: employees owe ₹500.5, the books say ₹0']);
			await put(JournalLineModel, line('j1', 60_050, 0), line('j2', 0, 10_000), {
				...line('j3', 777, 0),
				ledgerId: 'l_cash',
			});
			expect(await look('staff_advance')).toEqual({ checked: expect.any(Number), differences: [], next: null });
		});

		it('compares nothing before the books are set up', async () => {
			await put(EmployeeModel, { _id: 'e1', advanceDueINR: 300 });
			expect(await look('staff_advance')).toEqual({ checked: 0, differences: [], next: null });
		});
	});

	it('names a launch that is live with neither a list of its products nor a report', async () => {
		const launch = (id: string, more: Doc = {}) => ({ _id: id, type: 'launch', status: 'live', name: id, ...more });
		await put(
			ShopEventModel,
			launch('Before'),
			launch('Listed', { launchList: { productIds: [] } }),
			launch('Reported', { launchReport: { failed: [] } }),
			launch('Waiting', { status: 'scheduled' }),
			launch('Sale', { type: 'sale' }),
		);
		expect(await look('launch')).toEqual({
			checked: 3,
			differences: [
				{
					name: 'Launch Before',
					says: 'started without a list of its products and has no report: look whether they are live',
				},
			],
			next: null,
		});
	});

	it('names a product that offers a value its attribute no longer has, or an attribute that is gone', async () => {
		const attribute = (code: string, label: Doc, ...codes: string[]) => ({
			_id: `att_${code}`,
			code,
			label,
			terms: codes.map((term) => ({ code: term })),
		});
		const product = (sku: string, groups: Record<string, string[]>, more: Doc = {}) => ({
			_id: `p_${sku}`,
			sku,
			slug: sku,
			status: 'live',
			optionGroups: Object.entries(groups).map(([attributeCode, codes]) => ({
				attributeCode,
				terms: codes.map((code) => ({ code })),
			})),
			...more,
		});
		await put(
			AttributeDefinitionModel,
			attribute('colour', { en: 'Colour' }, 'red', 'blue'),
			attribute('size', { bn: 'মাপ' }, 'm'),
		);
		await put(
			ProductModel,
			product('A', { colour: ['red'], size: ['m'] }),
			product('B', { colour: ['red', 'teal'], size: ['xl', 'm'] }),
			product('C', { colour: ['blue'], pallu: ['long'] }),
			product('D', { colour: ['teal'] }, { status: 'discontinued' }),
		);
		const pages = [await look('option_value')];
		while (pages.at(-1)?.next) pages.push(await look('option_value', pages.at(-1)?.next));
		expect(pages).toEqual([
			{
				checked: 3,
				differences: [{ name: 'B', says: 'offers teal, which “Colour” no longer has' }],
				next: 'colour',
			},
			{ checked: 2, differences: [{ name: 'B', says: 'offers xl, which “size” no longer has' }], next: 'size' },
			{
				checked: 0,
				differences: [{ name: 'C', says: 'offers pallu, which is no attribute any more' }],
				next: null,
			},
		]);
	});

	it('looks at an empty shop, and changes nothing anywhere', async () => {
		await put(CustomerWalletModel, { _id: 'cus_1', balancePaise: 5 });
		const before = await everything();
		const result = await compareBalances({ balances });
		expect(result.figures.map(({ stopped }) => stopped)).toEqual(result.figures.map(() => null));
		expect(describeBalances(result)).toMatch(/^1 to look at, nothing changed: Wallet of cus_1: keeps ₹0\.05, /);
		expect(await everything()).toEqual(before);
	});
});
