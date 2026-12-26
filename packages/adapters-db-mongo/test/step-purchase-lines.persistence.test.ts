import { describe, expect, it } from 'vitest';

import { keepLastPricesPaid } from '../src/migrations/last-prices-paid';
import { stampLinesWithTheirRegistration } from '../src/migrations/line-registration-stamps';
import { listReceiptsReversedApartFromTheirOrders } from '../src/migrations/receipts-reversed-apart';
import { linkTransferredPieces } from '../src/migrations/transferred-pieces-entry';
import { GstRegistrationModel } from '../src/models/company.model';
import { InventoryCostLayerModel, LocationModel } from '../src/models/index';
import { GstReturnModel, JournalLineModel, JournalVoucherModel } from '../src/models/ledger.model';
import { LedgerEntryModel, PaymentModel } from '../src/models/orders-build.model';
import { PurchaseInvoiceModel, PurchaseOrderModel, ShopDetailsModel } from '../src/models/purchasing.model';
import { StockTransferModel } from '../src/models/transfer.model';

import { hasMongoEnv } from './mongo-test-env';
import { type Doc, allStored, everything, ownDatabase, put, stored } from './own-database';
import { AT, journal, locationRow, paymentRow, registrationRow } from './row-fixtures';

/**
 * Four release steps on rows older than what they keep: a purchase line's price before GST (0111), the entry a
 * transferred piece was bought on (0112), the GST registration of a voucher line (0055), and the receipts reversed in
 * the books alone (0060).
 */
describe.skipIf(!hasMongoEnv())('purchase lines, transferred pieces, receipts and voucher lines', () => {
	ownDatabase('step_purchase_lines');

	describe('0111: the price before GST on each purchase line', () => {
		const DONE = 'every purchase line has its price before GST';
		const entry = (id: string, lines: Doc[]): Doc => ({ _id: id, status: 'posted', supplierId: 'sup', lines });
		const order = (id: string, status: string, lines: Doc[]): Doc => ({ _id: id, number: id, status, lines });

		it('says every line has it on an empty database', async () => {
			expect(await keepLastPricesPaid()).toBe(DONE);
		});

		it('works the price out once per line, and shows no ₹0 for a cost nobody knew', async () => {
			const kept = { quantity: 1, soldBy: 'piece', taxableINR: 500, lastCostINR: 0, unitPriceExGstINR: 480 };
			await put(
				PurchaseInvoiceModel,
				entry('pe_1', [
					// 3 pieces for ₹1,000: ₹333.33 each. 25 tenths of a metre for ₹1,000: ₹400 a metre.
					{ quantity: 3, soldBy: 'piece', taxableINR: 1_000, lastCostINR: 0 },
					{ quantity: 25, soldBy: 'metre', taxableINR: 1_000, lastCostINR: 350 },
					kept,
					{ quantity: 0, soldBy: 'piece', taxableINR: 0, lastCostINR: null },
				]),
				entry('pe_done', [kept]),
			);
			await put(
				PurchaseOrderModel,
				order('po_draft', 'draft', [
					{ agreedPriceINR: 0, lastCostINR: 0 },
					{ agreedPriceINR: 250, lastCostINR: 0 },
					{ agreedPriceINR: 0, lastCostINR: 90 },
				]),
				order('po_sent', 'sent', [{ agreedPriceINR: 0, lastCostINR: 0 }]),
				order('po_done', 'draft', [{ agreedPriceINR: 0, lastCostINR: null }]),
			);
			const untouched = [
				await stored(PurchaseInvoiceModel, 'pe_done'),
				await stored(PurchaseOrderModel, 'po_done'),
			];

			expect(await keepLastPricesPaid()).toBe(
				'purchase entry lines given their price before GST: 3 (entries: 1); purchase orders that no longer show ₹0 for a last cost nobody knew: 2; draft order lines waiting for a price to be typed: 1',
			);
			expect((await stored(PurchaseInvoiceModel, 'pe_1'))?.['lines']).toEqual([
				{ quantity: 3, soldBy: 'piece', taxableINR: 1_000, lastCostINR: null, unitPriceExGstINR: 333.33 },
				{ quantity: 25, soldBy: 'metre', taxableINR: 1_000, lastCostINR: 350, unitPriceExGstINR: 400 },
				kept,
				{ quantity: 0, soldBy: 'piece', taxableINR: 0, lastCostINR: null, unitPriceExGstINR: 0 },
			]);
			expect((await stored(PurchaseOrderModel, 'po_draft'))?.['lines']).toEqual([
				{ agreedPriceINR: null, lastCostINR: null },
				{ agreedPriceINR: 250, lastCostINR: null },
				{ agreedPriceINR: 0, lastCostINR: 90 },
			]);
			// An order already sent keeps the price it was sent with.
			expect((await stored(PurchaseOrderModel, 'po_sent'))?.['lines']).toEqual([
				{ agreedPriceINR: 0, lastCostINR: null },
			]);
			expect([
				await stored(PurchaseInvoiceModel, 'pe_done'),
				await stored(PurchaseOrderModel, 'po_done'),
			]).toEqual(untouched);

			const before = await everything();
			expect(await keepLastPricesPaid()).toBe(DONE);
			expect(await everything()).toEqual(before);
		});

		it('counts the orders alone when no entry waits', async () => {
			await put(PurchaseOrderModel, order('po_1', 'sent', [{ agreedPriceINR: 90, lastCostINR: 0 }]));
			expect(await keepLastPricesPaid()).toBe(
				'purchase entry lines given their price before GST: 0 (entries: 0); purchase orders that no longer show ₹0 for a last cost nobody knew: 1; draft order lines waiting for a price to be typed: 0',
			);
		});
	});

	describe('0112: the purchase entry of a transferred piece', () => {
		const DONE = 'every transferred piece whose purchase entry is known already says it';
		const bought = (id: string, purchaseInvoiceId: string | null, over: Doc = {}): Doc => ({
			_id: id,
			variantId: 'var',
			purchaseInvoiceId,
			sourceType: 'purchase_invoice',
			sourceLineId: `line_of_${id}`,
			unitCostINR: 400,
			quantityReceived: 10,
			quantityRemaining: 0,
			receivedAt: new Date('2026-11-01T00:00:00.000Z'),
			...over,
		});
		const arrived = (id: string, sourceLineId: string, quantityReceived: number, over: Doc = {}): Doc =>
			bought(id, null, { sourceType: 'transfer', sourceLineId, quantityReceived, ...over });
		const drawn = (layerId: string, quantity: number, over: Doc = {}): Doc => ({
			layerId,
			quantity,
			unitCostINR: 400,
			receivedAt: '2026-11-01T00:00:00.000Z',
			...over,
		});
		const transfer = (id: string, at: string | null, lines: Doc[], over: Doc = {}): Doc => ({
			_id: id,
			number: `TR/${id}`,
			status: 'received',
			timeline: at
				? [
						{ status: 'sent', at: AT },
						{ status: 'received', at },
					]
				: undefined,
			lines,
			...over,
		});
		const said = async (id: string) => {
			const layer = await stored(InventoryCostLayerModel, id);
			return [layer?.['purchaseInvoiceId'], layer?.['entryLineId'] ?? null];
		};

		it('says it is known on an empty database', async () => {
			expect(await linkTransferredPieces()).toBe(DONE);
		});

		it('gives each arrived layer the entry of the pieces it was drawn from, along a chain of transfers', async () => {
			await put(
				InventoryCostLayerModel,
				bought('a', 'pe_a'),
				bought('b', 'pe_b', { unitCostINR: 450, inputTaxRatePct: 5 }),
				bought('opening', null, { sourceType: 'opening_stock' }),
				// One transfer brought 4 of a and 2 of b; the next took 3 of those 4 on.
				arrived('first_a', 'l1', 4),
				arrived('first_b', 'l1', 2, { unitCostINR: 450, inputTaxRatePct: 5 }),
				arrived('second_a', 'l2', 3),
				arrived('from_opening', 'l3', 1),
				arrived('odd_cost', 'l4', 1, { unitCostINR: 999 }),
				arrived('lost_origin', 'l5', 1),
				arrived('on_the_way', 'l6', 1),
				arrived('known', 'l7', 1, { purchaseInvoiceId: 'pe_z', entryLineId: 'line_z' }),
			);
			await put(
				StockTransferModel,
				// Written later-first: the steps still run in the order the pieces arrived.
				transfer('t2', '2026-12-02T00:00:00.000Z', [
					{ lineId: 'l2', sku: 'SKU-2', arrived: 3, drawn: [drawn('first_a', 3)] },
				]),
				transfer(
					't1',
					null,
					[
						{
							lineId: 'l1',
							sku: 'SKU-1',
							arrived: 6,
							drawn: [
								drawn('a', 4),
								drawn('b', 3, {
									unitCostINR: 450,
									inputTaxRatePct: 5,
									receivedAt: '2026-11-02T00:00:00.000Z',
								}),
							],
						},
					],
					{
						status: 'received_short',
						timeline: [{ status: 'received_short', at: '2026-12-01T00:00:00.000Z' }],
					},
				),
				transfer('t3', null, [
					{ lineId: 'l3', sku: 'SKU-3', arrived: 1, drawn: [drawn('opening', 1)] },
					{ lineId: 'l4', sku: 'SKU-4', arrived: 1, drawn: [drawn('a', 1)] },
					{ lineId: 'l5', sku: 'SKU-5', arrived: 1, drawn: [drawn('gone', 1)] },
					{ lineId: 'l5b', sku: 'SKU-5', arrived: null },
				]),
				transfer('t4', null, [{ lineId: 'l6', sku: 'SKU-6', arrived: null, drawn: [drawn('a', 1)] }], {
					status: 'shipped',
				}),
				transfer('t5', AT, [{ lineId: 'l7', sku: 'SKU-7', arrived: 1, drawn: [drawn('a', 1)] }]),
			);
			// b's pieces came a day later than a's; the arrived layer keeps that day.
			await InventoryCostLayerModel.collection.updateMany({ _id: { $in: ['b', 'first_b'] } } as never, {
				$set: { receivedAt: new Date('2026-11-02T00:00:00.000Z') },
			});

			expect(await linkTransferredPieces()).toBe(
				'cost layers of transferred pieces given back the purchase entry they were bought on: 3',
			);
			expect(await said('first_a')).toEqual(['pe_a', 'line_of_a']);
			expect(await said('first_b')).toEqual(['pe_b', 'line_of_b']);
			expect(await said('second_a')).toEqual(['pe_a', 'line_of_a']);
			for (const id of ['from_opening', 'odd_cost', 'lost_origin', 'on_the_way'])
				expect(await said(id)).toEqual([null, null]);
			expect(await said('known')).toEqual(['pe_z', 'line_z']);

			const before = await everything();
			expect(await linkTransferredPieces()).toBe(DONE);
			expect(await everything()).toEqual(before);
		});

		it('leaves a layer that two entries at one cost on one day could both have given, and names it', async () => {
			await put(
				InventoryCostLayerModel,
				bought('a', 'pe_a'),
				bought('b', 'pe_b'),
				bought('c', 'pe_a', { sourceLineId: 'line_of_a' }),
				arrived('twin', 'l1', 2),
				arrived('same_entry', 'l2', 2),
			);
			await put(
				StockTransferModel,
				transfer('t1', AT, [
					{ lineId: 'l1', sku: 'SKU-1', arrived: 4, drawn: [drawn('a', 2), drawn('b', 2)] },
					{ lineId: 'l2', sku: 'SKU-2', arrived: 4, drawn: [drawn('a', 2), drawn('c', 2)] },
				]),
			);
			expect(await linkTransferredPieces()).toBe(
				"cost layers of transferred pieces given back the purchase entry they were bought on: 1; left as they are, because two entries at one cost on one day can't be told apart: TR/t1 SKU-1",
			);
			expect(await said('twin')).toEqual([null, null]);
			// Two draws on one line of one entry are the same entry.
			expect(await said('same_entry')).toEqual(['pe_a', 'line_of_a']);
			expect(await linkTransferredPieces()).toBe(
				`${DONE}; left as they are, because two entries at one cost on one day can't be told apart: TR/t1 SKU-1`,
			);
		});
	});

	describe('0060: receipts reversed in the books alone', () => {
		const NONE =
			'no receipt or order payment has its entry reversed while its order or account still counts the money';
		const receipt = (id: string, type: string, sourceId: string, number: string | null, over: Doc = {}) =>
			journal(
				id,
				[
					['cash', 1_000, 0],
					['debtors', 0, 1_000],
				],
				{
					source: { type, id: sourceId, number },
					reversedById: `${id}_undo`,
					...over,
				},
			);

		it('says none on an empty database', async () => {
			expect(await listReceiptsReversedApartFromTheirOrders()).toBe(NONE);
		});

		it('names the money an order or an account still counts, oldest first, and changes nothing', async () => {
			await put(
				PaymentModel,
				paymentRow('pay_1', 'ord_1', 500),
				paymentRow('pay_part', 'ord_1', 500, { state: 'partRefunded' }),
				paymentRow('pay_void', 'ord_1', 500, { state: 'void' }),
			);
			await put(
				LedgerEntryModel,
				{
					_id: 'le_1',
					businessId: 'biz',
					side: 'receivable',
					documentId: 'rc_1',
					kind: 'receipt',
					amountINR: -500,
					at: AT,
				},
				{
					_id: 'le_2',
					businessId: 'biz',
					side: 'receivable',
					documentId: 'rc_2',
					kind: 'receiptBounced',
					amountINR: 500,
					at: AT,
				},
				{
					_id: 'le_3',
					businessId: 'biz',
					side: 'receivable',
					documentId: 'rc_3',
					kind: 'receiptReversed',
					amountINR: 500,
					at: AT,
				},
			);
			await receipt('v_part', 'orderPayment', 'pay_part', null, { date: '2026-12-09' });
			await receipt('v_1', 'orderPayment', 'pay_1', 'RC/1', { date: '2026-12-02' });
			await receipt('v_void', 'orderPayment', 'pay_void', 'RC/3');
			await receipt('v_gone', 'orderPayment', 'pay_gone', 'RC/4');
			await receipt('v_biz', 'businessReceipt', 'rc_1', 'RC/5', { date: '2026-12-04' });
			await receipt('v_bounced', 'businessReceipt', 'rc_2', 'RC/6');
			await receipt('v_undone', 'businessReceipt', 'rc_3', 'RC/7');
			// Not a receipt turned round on its own: standing, replaced by a later version, a reversal, another document.
			await receipt('v_standing', 'orderPayment', 'pay_1', 'RC/8', { reversedById: null });
			await receipt('v_replaced', 'orderPayment', 'pay_1', 'RC/9', { supersededById: 'v_1' });
			await receipt('v_reversal', 'orderPayment', 'pay_1', 'RC/10', { reversalOfId: 'v_1' });
			await receipt('v_other', 'expenseBill', 'pay_1', 'EB/1');
			const before = await everything();

			expect(await listReceiptsReversedApartFromTheirOrders()).toBe(
				'FOR THE ACCOUNTANT: these entries were reversed on Accounts › Vouchers while their order or customer account still counts the money: order payment JV/v_1 of 2026-12-02 (RC/1): still counted on its order; business receipt JV/v_biz of 2026-12-04 (RC/5): still clear on the customer\'s account; order payment JV/v_part of 2026-12-09 (pay_part): still counted on its order. Open each order or business and use "Cheque bounced" or "Receipt entered wrongly": the entry is already turned round, so nothing more is booked, and the order and the account then agree with the books. Nothing was changed here.',
			);
			expect(await everything()).toEqual(before);
		});
	});

	describe('0055: the GST registration of each voucher line', () => {
		const ALL_FILED = 'none of them lies in a month whose return is filed';
		const at = (locationId: string, gstRegistrationId: string | null = null): Doc => ({
			locationId,
			gstRegistrationId,
		});

		it('stamps nothing on an empty database', async () => {
			expect(await stampLinesWithTheirRegistration()).toBe(
				`stamped 0 voucher lines in 0 vouchers with the GST registration their location falls under; 0 lines stay unstamped at locations that fall under no registration; ${ALL_FILED}`,
			);
		});

		it('stamps the empty lines by their location, and says which now lie in a filed month', async () => {
			await put(ShopDetailsModel, { _id: 'shop', gstin: '19DBYPS6736R1ZZ' });
			await put(
				GstRegistrationModel,
				registrationRow('reg_home', '19DBYPS6736R1ZZ'),
				registrationRow('reg_mh', '27AAKFR1234M1ZY'),
			);
			await put(
				LocationModel,
				locationRow('loc_home'),
				locationRow('loc_mh', { stateCode: '27', gstRegistrationId: 'reg_mh' }),
				locationRow('loc_none', { stateCode: '27' }),
			);
			const filing = (gstRegistrationId: string, month: string, months: string[]): Doc => ({
				_id: `${gstRegistrationId}:${month}`,
				gstRegistrationId,
				gstin: '19DBYPS6736R1ZZ',
				returnType: 'GSTR-3B',
				month,
				months,
				arn: 'AA190926123456A',
				filedOn: '2026-12-20',
				at: AT,
			});
			// The home registration filed a quarter; Maharashtra filed one month.
			await put(
				GstReturnModel,
				filing('reg_home', '2026-09', ['2026-07', '2026-08', '2026-09']),
				filing('reg_mh', '2026-08', []),
			);
			await journal(
				'aug',
				[
					['a', 500, 0, at('loc_home')],
					['b', 0, 500, at('loc_mh')],
				],
				{ date: '2026-08-10' },
			);
			await journal(
				'jul',
				[
					['a', 500, 0, at('loc_home')],
					['b', 0, 500, at('loc_home', 'reg_own')],
				],
				{ date: '2026-07-10' },
			);
			await journal(
				'dec',
				[
					['a', 500, 0, at('loc_home')],
					['b', 0, 500, at('loc_none')],
				],
				{ date: '2026-12-10' },
			);
			await journal('done', [
				['a', 500, 0, at('loc_mh', 'reg_mh')],
				['b', 0, 500, at('loc_mh', 'reg_mh')],
			]);
			const done = await stored(JournalVoucherModel, 'done');

			const said = await stampLinesWithTheirRegistration();
			// August's voucher has a line at each of two locations: one voucher all the same.
			expect(said).toMatch(/^stamped 4 voucher lines in 3 vouchers with /);
			expect(said).toMatch(
				/; 1 line stays unstamped at locations that fall under no registration; lines now locked by a return already filed, by month, for the accountant to review: 2026-07 \(1\), 2026-08 \(2\)$/,
			);
			const stamps = Object.fromEntries(
				(await allStored(JournalLineModel)).map((line) => [line['_id'], line['gstRegistrationId']]),
			);
			expect(stamps).toEqual({
				'aug:0': 'reg_home',
				'aug:1': 'reg_mh',
				'jul:0': 'reg_home',
				'jul:1': 'reg_own',
				'dec:0': 'reg_home',
				'dec:1': null,
				'done:0': 'reg_mh',
				'done:1': 'reg_mh',
			});
			const inVoucher = async (id: string) =>
				((await stored(JournalVoucherModel, id))?.['lines'] as Doc[]).map((line) => line['gstRegistrationId']);
			expect(await inVoucher('aug')).toEqual(['reg_home', 'reg_mh']);
			expect(await inVoucher('jul')).toEqual(['reg_home', 'reg_own']);
			expect(await inVoucher('dec')).toEqual(['reg_home', null]);
			expect(await stored(JournalVoucherModel, 'done')).toEqual(done);

			const before = await everything();
			expect(await stampLinesWithTheirRegistration()).toBe(
				`stamped 0 voucher lines in 0 vouchers with the GST registration their location falls under; 1 line stays unstamped at locations that fall under no registration; ${ALL_FILED}`,
			);
			expect(await everything()).toEqual(before);
		});

		it('leaves every line when the shop has no registration of its own', async () => {
			await put(ShopDetailsModel, { _id: 'shop', gstin: '19DBYPS6736R1ZZ' });
			await put(LocationModel, locationRow('loc_home'));
			await journal('dec', [
				['a', 500, 0, at('loc_home')],
				['b', 0, 500, at('loc_home')],
			]);
			expect(await stampLinesWithTheirRegistration()).toMatch(
				/^stamped 0 voucher lines in 0 vouchers .*; 2 lines stay unstamped/,
			);
		});
	});
});
