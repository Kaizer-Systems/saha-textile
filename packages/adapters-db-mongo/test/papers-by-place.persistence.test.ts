import { describe, expect, it } from 'vitest';

import { GovCorrectionModel } from '../src/models/gov-corrections.model';
import { CreditNoteModel, OrderModel } from '../src/models/index';
import { RefundVoucherModel } from '../src/models/returns.model';
import { ShipmentModel } from '../src/models/orders-build.model';
import { PaymentVoucherModel, SelfInvoiceModel } from '../src/models/self-invoices.model';
import { StockOutNoteModel } from '../src/models/stock-out-note.model';
import { MongoDashboardRepository } from '../src/repositories/dashboard.repository';
import { MongoGovCorrectionRepository } from '../src/repositories/gov-corrections.repository';
import { MongoCreditNoteRepository, MongoRefundVoucherRepository } from '../src/repositories/returns.repository';
import {
	MongoPaymentVoucherRepository,
	MongoSelfInvoiceRepository,
} from '../src/repositories/self-invoices.repository';
import { MongoStockOutNoteRepository } from '../src/repositories/stock-out-note.repository';

import { hasMongoEnv } from './mongo-test-env';
import { type Doc, ownDatabase, put } from './own-database';
import { AT, creditNoteRow, orderLineRow, orderRow, refundVoucherRow } from './row-fixtures';

/**
 * Lists of papers for a person who works at some places only: they see those places' papers and nothing else, and no
 * place at all is nothing, never everything.
 */
const KOL = 'loc_kol';
const BAR = 'loc_bar';

describe.skipIf(!hasMongoEnv())('papers by place (integration, rs0)', () => {
	ownDatabase('by_place');
	const range = { from: '2026-12-01', to: '2026-12-31', page: 1, pageSize: 10 };
	/** The ids a list gives for each reach, with how many it says there are. */
	const reaches = async (
		list: (locationIds: string[] | null) => Promise<{ items: { id: string }[]; total: number }>,
	) =>
		Promise.all(
			[null, [KOL], [KOL, BAR], []].map(async (locationIds) => {
				const { items, total } = await list(locationIds);
				return [items.map((one) => one.id), total];
			}),
		);

	it('credit notes and refund vouchers', async () => {
		await put(
			CreditNoteModel,
			creditNoteRow('c1', 'o1', { locationId: KOL, date: '2026-12-05' }),
			creditNoteRow('c2', 'o2', { locationId: BAR, date: '2026-12-06', status: 'draft', number: null }),
			creditNoteRow('c3', 'o3', { locationId: 'loc_mad', date: '2026-12-07' }),
			creditNoteRow('c4', 'o4', { locationId: KOL, date: '2026-11-30' }),
		);
		const notes = new MongoCreditNoteRepository();
		const some = { ...range, search: '', status: null };
		expect(await reaches((locationIds) => notes.list({ ...some, locationIds }))).toEqual([
			[['c3', 'c2', 'c1'], 3],
			[['c1'], 1],
			[['c2', 'c1'], 2],
			[[], 0],
		]);
		expect((await notes.list({ ...some, locationIds: [KOL, BAR], status: 'issued' })).total).toBe(1);
		expect((await notes.list({ ...some, locationIds: [KOL], search: ' cn/C1 ' })).total).toBe(1);

		await put(
			RefundVoucherModel,
			refundVoucherRow('r1', 'o1', 500, { locationId: KOL }),
			refundVoucherRow('r2', 'o2', 700, { locationId: BAR, payee: 'Binu', status: 'to_send' }),
			refundVoucherRow('r3', 'o3', 900, { locationId: 'loc_mad' }),
		);
		const refunds = new MongoRefundVoucherRepository();
		expect(await reaches((locationIds) => refunds.list({ ...some, locationIds }))).toEqual([
			[['r3', 'r2', 'r1'], 3],
			[['r1'], 1],
			[['r2', 'r1'], 2],
			[[], 0],
		]);
		expect((await refunds.list({ ...some, locationIds: [KOL], search: 'binu' })).total).toBe(0);
	});

	it('government corrections, with each chip counted for the same places', async () => {
		const correction = (id: string, locationId: string, status: string): Doc => ({
			_id: id,
			number: `GC/26-27/${id}`,
			tax: 'gst',
			form: 'drc03',
			period: { kind: 'year', year: '2023-24' },
			returnType: null,
			foundBy: 'department',
			order: null,
			whatWasWrong: 'Output tax missed on 3 invoices',
			demand: { taxPaise: 1_800_000, interestPaise: 0, penaltyPaise: 0 },
			status,
			appeal: null,
			locationId,
			payments: [],
			decision: null,
			version: 0,
			createdAt: AT,
			createdBy: null,
			updatedAt: AT,
			updatedBy: null,
		});
		await put(
			GovCorrectionModel,
			correction('g1', KOL, 'paid'),
			correction('g2', BAR, 'paid'),
			correction('g3', KOL, 'closed'),
		);
		const register = new MongoGovCorrectionRepository();
		const some = { filter: 'all', search: '', page: 1, pageSize: 10 } as const;
		expect(await reaches((locationIds) => register.list({ ...some, locationIds }))).toEqual([
			[['g1', 'g2', 'g3'], 3],
			[['g1', 'g3'], 2],
			[['g1', 'g2', 'g3'], 3],
			[[], 0],
		]);
		expect((await register.list({ ...some, locationIds: [KOL] })).counts['all']).toBe(2);
		expect((await register.list({ ...some, locationIds: [] })).counts['all']).toBe(0);
	});

	it('self-invoices and payment vouchers', async () => {
		const invoice = (id: string, locationId: string, receivedOn: string): Doc => ({
			_id: id,
			number: null,
			status: 'draft',
			supplierId: 'sup_bose',
			supplierName: 'Bose Properties',
			supplierAddress: 'Barasat',
			supplierStateCode: '19',
			rule: {
				templateCode: 'RS-RCM',
				templateVersion: 1,
				key: 'shop_rent',
				name: 'Rent of the shop',
				code: '997212',
				ratePercent: 18,
				expenseRole: 'rent',
				source: '13/2017',
			},
			forMonth: '2026-12',
			receivedOn,
			date: null,
			locationId,
			gstRegistrationId: 'reg',
			placeOfSupply: '19',
			interState: false,
			taxableINR: 1_000,
			cgstINR: 90,
			sgstINR: 90,
			igstINR: 0,
			taxINR: 180,
			totalINR: 1_180,
			paidINR: 0,
			late: false,
			journalVoucherId: null,
			cancelReason: null,
			version: 0,
			createdAt: AT,
			createdBy: null,
			updatedAt: AT,
			updatedBy: null,
			issuedAt: null,
			issuedBy: null,
			cancelledAt: null,
			cancelledBy: null,
		});
		await put(SelfInvoiceModel, invoice('s1', KOL, '2026-12-01'), invoice('s2', BAR, '2026-12-20'));
		const invoices = new MongoSelfInvoiceRepository();
		const some = { ...range, filter: 'all', search: '', dueSoonFrom: '2026-12-10' } as const;
		expect(await reaches((locationIds) => invoices.list({ ...some, locationIds }))).toEqual([
			[['s2', 's1'], 2],
			[['s1'], 1],
			[['s2', 's1'], 2],
			[[], 0],
		]);
		expect((await invoices.list({ ...some, locationIds: [KOL] })).counts).toMatchObject({ drafts: 1, due_soon: 0 });

		const voucher = (id: string, locationId: string): Doc => ({
			_id: id,
			number: `PV/${id}`,
			date: '2026-12-05',
			supplierId: 'sup_bose',
			payeeName: 'Bose Properties',
			payeeAddress: 'Barasat',
			against: { kind: 'expenseBill', id: 'eb', number: 'EB/1' },
			amountINR: 1_000,
			mode: 'bank_transfer',
			reference: null,
			paidFromLedgerId: 'bank',
			reverseChargeTaxINR: null,
			supplierPaymentId: null,
			journalVoucherId: null,
			locationId,
			createdAt: AT,
			createdBy: null,
		});
		await put(PaymentVoucherModel, voucher('v1', KOL), voucher('v2', BAR));
		const vouchers = new MongoPaymentVoucherRepository();
		expect(await reaches((locationIds) => vouchers.list({ ...some, locationIds }))).toEqual([
			[['v2', 'v1'], 2],
			[['v1'], 1],
			[['v2', 'v1'], 2],
			[[], 0],
		]);
		expect((await vouchers.list({ ...some, locationIds: [BAR] })).counts['supplier_bills']).toBe(1);
	});

	it('the newest orders on Home: those a place sends any line of, and those with no place yet', async () => {
		const day = (n: number) => ({ createdAt: new Date(Date.UTC(2026, 11, n)) });
		await put(
			OrderModel,
			orderRow('o1', { ...day(1), shipsFromLocationId: KOL }),
			orderRow('o2', {
				...day(2),
				shipsFromLocationId: BAR,
				lines: [orderLineRow('a'), orderLineRow('b', { fromLocationId: KOL })],
			}),
			orderRow('o3', { ...day(3), shipsFromLocationId: BAR }),
			orderRow('o4', { ...day(4) }),
		);
		const home = new MongoDashboardRepository();
		const newest = async (limit: number, reach?: string[] | null) =>
			(await home.recentOrders(limit, reach)).map((order) => order.id);
		expect(await newest(3)).toEqual(['o4', 'o3', 'o2']);
		expect(await newest(9, null)).toEqual(['o4', 'o3', 'o2', 'o1']);
		expect(await newest(9, [KOL])).toEqual(['o4', 'o2', 'o1']);
		expect(await newest(9, [])).toEqual([]);
	});

	it('invoiced pieces that wait to be sent, with the notes and parcels of their orders', async () => {
		const noteRow = (rowId: string, over: Doc = {}): Doc => ({
			rowId,
			lineId: rowId.slice(0, 1),
			variantId: 'v1',
			quantity: 1,
			check: 'good',
			...over,
		});
		const note = (id: string, orderId: string, locationId: string, over: Doc = {}): Doc => ({
			_id: id,
			number: `SN/${id}`,
			orderId,
			orderNumber: `ST-${orderId}`,
			locationId,
			status: 'invoiced',
			rows: [noteRow('a~1')],
			createdAt: AT,
			...over,
		});
		await put(
			OrderModel,
			orderRow('o1', {
				status: 'processing',
				lines: [
					orderLineRow('a', { quantity: 3, role: 'product', leftOut: { quantity: 1, reason: 'damaged' } }),
				],
			}),
			orderRow('o2', { status: 'processing', parcelState: { waiting: 1 } }),
			orderRow('o3', { status: 'processing', parcelState: { waiting: 0 } }),
			orderRow('o4', { status: 'delivered' }),
			orderRow('o5', { status: 'processing' }),
			{ _id: 'o6', orderNumber: 'ST-o6', status: 'processing' },
		);
		await put(
			StockOutNoteModel,
			note('n2', 'o1', BAR, { createdAt: '2026-12-02T06:00:00.000Z' }),
			note('n1', 'o1', KOL, {
				rows: [noteRow('a~1', { check: 'cant_go', reason: 'damaged', comment: ' Torn ' })],
			}),
			note('n3', 'o2', BAR),
			note('n4', 'o3', KOL),
			note('n5', 'o4', KOL),
			note('n6', 'o5', KOL, { status: 'open' }),
			note('n7', 'o6', KOL),
		);
		await put(
			ShipmentModel,
			{
				_id: 's1',
				orderId: 'o1',
				lineIds: ['a'],
				pieces: [{ lineId: 'a', quantity: 1 }],
				status: 'delivered',
				deliveredOn: '2026-12-04',
			},
			// A parcel from before pieces, states and days were kept.
			{ _id: 's2', orderId: 'o1' },
		);
		const notes = new MongoStockOutNoteRepository();
		const full = (over: Doc = {}) => ({
			rowId: 'a~1',
			lineId: 'a',
			variantId: 'v1',
			quantity: 1,
			check: 'good',
			reason: null,
			comment: '',
			photoAssetIds: [],
			outcome: null,
			checkedBy: null,
			checkedAt: null,
			...over,
		});
		const everywhere = await notes.invoicedAwaitingDispatch(['processing'], null);
		expect(everywhere.map((order) => order.orderId).sort()).toEqual(['o1', 'o2', 'o6']);
		expect(everywhere.find((order) => order.orderId === 'o1')).toEqual({
			orderId: 'o1',
			lines: [{ lineId: 'a', quantity: 3, role: 'product', leftOut: { quantity: 1 } }],
			shipments: [
				{
					lineIds: ['a'],
					pieces: [{ lineId: 'a', quantity: 1 }],
					status: 'delivered',
					deliveredOn: '2026-12-04',
				},
				{ lineIds: [], pieces: [], status: null, deliveredOn: null },
			],
			notes: [
				{ locationId: KOL, rows: [full({ check: 'cant_go', reason: 'damaged', comment: 'Torn' })] },
				{ locationId: BAR, rows: [full()] },
			],
		});
		expect(everywhere.find((order) => order.orderId === 'o6')).toMatchObject({ lines: [], shipments: [] });
		const atBar = await notes.invoicedAwaitingDispatch(['processing'], BAR);
		expect(atBar.map((order) => [order.orderId, order.notes.map((one) => one.locationId)]).sort()).toEqual([
			['o1', [BAR]],
			['o2', [BAR]],
		]);
	});
});
