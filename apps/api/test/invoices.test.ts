import type { Order } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { InvoicesService } from '../src/invoicing/invoices.service';
import { hsnRateTemplates } from './hsn-rates-memory';

const order = (hsn: string | null): Order =>
	({
		id: 'ord_1',
		orderNumber: 'ST-2611-000001',
		currency: 'INR',
		status: 'packed',
		paymentStatus: 'paid',
		shipsFromLocationId: 'loc_bar',
		buyer: { kind: 'business', name: 'Rang Mahal', gstin: '27AAKFR1234M1Z2' },
		addresses: {
			billing: {
				fullName: 'Rang Mahal',
				line1: 'Linking Road',
				city: 'Mumbai',
				postalCode: '400050',
				country: 'IN',
				gstStateCode: '27',
			},
			delivery: {
				fullName: 'Rang Mahal',
				line1: 'Linking Road',
				city: 'Mumbai',
				postalCode: '400050',
				country: 'IN',
				gstStateCode: '27',
			},
		},
		shipping: { chargeINR: 0 },
		lines: [
			{
				lineId: 'a',
				productId: 'p1',
				variationId: 'v1',
				title: { en: 'Katan Banarasi Saree' },
				sku: 'ST-KAT-0901',
				quantity: 1,
				unitPriceINR: 36_500,
				unitPricePaid: 36_500,
				lineTotalINR: 36_500,
				lineTotalPaid: 36_500,
				unitCostINR: 20_000,
				...(hsn ? { tax: { hsn } } : {}),
			},
		],
		subtotalINR: 36_500,
		subtotalPaid: 36_500,
		totalINR: 36_500,
		totalPaid: 36_500,
	}) as unknown as Order;

const setup = (on: boolean, product: Record<string, unknown> = { hsnCode: null }) => {
	const inserted: { id: string; shipmentId: string | null; status: string; lines: { lineId: string }[] }[] = [];
	const posted: { lines: { debitPaise?: number; creditPaise?: number }[] }[] = [];
	const service = new InvoicesService(
		{
			findByShipment: async (shipmentId: string) => inserted.find((i) => i.shipmentId === shipmentId) ?? null,
			listForOrder: async () => [...inserted],
			insert: async (i: never) => void inserted.push(i),
			get: async (id: string) => inserted.find((i) => i.id === id) ?? null,
			list: async () => ({ items: [], total: 0 }),
			linkShipment: async (id: string, shipmentId: string) => {
				const invoice = inserted.find((i) => i.id === id);
				if (!invoice || invoice.shipmentId) throw new Error('invoice_already_linked');
				invoice.shipmentId = shipmentId;
			},
		} as never,
		{
			getFeatures: async () => ({ on: { tax_invoices: on } }),
			getRegistration: async () => ({ id: 'reg_wb', gstin: '19DBYPS6736R1ZZ', stateCode: '19', terms: [] }),
			findRegistrationByGstin: async () => null,
		} as never,
		{
			list: async () => [
				{
					id: 'loc_bar',
					active: true,
					warehouse: true,
					shipsOnline: true,
					gstRegistrationId: 'reg_wb',
					address: '11/1A K.B. Bose Road',
					city: 'Barasat',
					pin: '700124',
					createdAt: '2026-11-23T00:00:00.000Z',
				},
			],
		} as never,
		{
			get: async () => ({ tradeName: 'K.R. Marketing', legalName: 'Proprietor', gstin: '19DBYPS6736R1ZZ' }),
		} as never,
		{ findById: async () => product } as never,
		{
			issue: async (_t: string, on: { gstRegistrationId: string }) => `TI/26-27/000001@${on.gstRegistrationId}`,
			preview: async (_t: string, on: { gstRegistrationId: string }) => `TI/26-27/000002@${on.gstRegistrationId}`,
			previousInSeries: async () => '',
		} as never,
		{
			post: async (request: { lines: { debitPaise?: number; creditPaise?: number }[] }) => (
				posted.push(request),
				{ id: 'jv_1' }
			),
			voucher: async () => ({
				id: 'jv_1',
				number: 'JV/26-27/000003',
				totalPaise: 5_650_000,
				lines: [
					{ ledgerId: 'l_adv', locationId: 'loc_bar', debitPaise: 3_650_000, creditPaise: 0 },
					{ ledgerId: 'l_cogs', locationId: 'loc_bar', debitPaise: 2_000_000, creditPaise: 0 },
				],
			}),
			chart: async () => ({
				ledgers: [
					{ id: 'l_adv', name: 'Customer advances', systemKey: 'customer_advances' },
					{ id: 'l_cogs', name: 'Cost of goods sold', systemKey: 'cost_of_goods_sold' },
				],
			}),
		} as never,
		{ withTransaction: async <T>(work: (context: never) => Promise<T>) => work({} as never) } as never,
		{ advanceHeldINR: async () => 10_000_000 } as never,
		hsnRateTemplates,
	);
	return { service, inserted, posted };
};
const dispatch = (o: Order) => ({
	order: o,
	shipmentId: 'shp_1',
	lineIds: ['a'],
	actorId: 'adm_owner',
	at: '2026-11-23T10:00:00.000Z',
});

describe('tax invoices at dispatch (accounts brief D1, D3)', () => {
	it('issues nothing while Tax invoices at dispatch is off', async () => {
		const { service, inserted } = setup(false);
		expect(await service.issueAtDispatch(dispatch(order('5007')), {} as never)).toBeNull();
		expect(inserted).toHaveLength(0);
	});

	it('issues a numbered invoice per GSTIN with IGST to another State, posted and balanced', async () => {
		const { service, inserted, posted } = setup(true);
		const invoice = await service.issueAtDispatch(dispatch(order('5007')), {} as never);
		expect(invoice).toMatchObject({
			number: 'TI/26-27/000001@reg_wb',
			gstin: '19DBYPS6736R1ZZ',
			placeOfSupply: '27',
			interState: true,
			cgstINR: 0,
			igstINR: 1_738.1,
			totalINR: 36_500,
			ratesPendingCa: true,
			voucherId: 'jv_1',
		});
		expect(inserted).toHaveLength(1);
		const lines = posted[0]?.lines ?? [];
		const debit = lines.reduce((s, l) => s + (l.debitPaise ?? 0), 0);
		const credit = lines.reduce((s, l) => s + (l.creditPaise ?? 0), 0);
		expect(debit).toBe(credit);
	});

	it('invoices what the buyer paid: the line less its coupon share, tax worked out on that', async () => {
		const discounted = order('5007');
		discounted.lines[0] = { ...discounted.lines[0]!, couponINR: 3_650 };
		const invoice = await setup(true).service.issueAtDispatch(dispatch(discounted), {} as never);
		expect(invoice).toMatchObject({ taxableINR: 31_285.71, igstINR: 1_564.29, totalINR: 32_850 });
		expect(invoice?.lines[0]).toMatchObject({ unitPriceINR: 32_850, totalINR: 32_850 });
		const plain = await setup(true).service.issueAtDispatch(dispatch(order('5007')), {} as never);
		expect(plain).toMatchObject({ totalINR: 36_500 });
	});

	it('adds a split’s extra delivery charge to the parcel’s invoice at the goods’ rate (Q1, 30 Nov)', async () => {
		const plain = await setup(true).service.issueAtDispatch(dispatch(order('5007')), {} as never);
		const extra = await setup(true).service.issueAtDispatch(
			{ ...dispatch(order('5007')), extraDeliveryINR: 150 },
			{} as never,
		);
		expect(plain?.extraDeliveryINR).toBe(0);
		expect(extra).toMatchObject({ extraDeliveryINR: 150 });
		expect((extra?.shippingINR ?? 0) - (plain?.shippingINR ?? 0)).toBe(150);
		expect((extra?.totalINR ?? 0) - (plain?.totalINR ?? 0)).toBe(150);
	});

	it('bills a shop order placed as a business by the business’s name, with its own tax ID (OD7)', async () => {
		const { service } = setup(true);
		const shop = order('5007');
		const invoice = await service.issueAtDispatch(
			dispatch({
				...shop,
				buyer: {
					...shop.buyer,
					kind: 'person',
					name: 'Kavya Sharma',
					businessName: 'Loom Ltd',
					taxId: 'GB123',
				},
			} as Order),
			{} as never,
		);
		expect(invoice?.buyer).toMatchObject({ name: 'Loom Ltd', taxId: 'GB123' });
		const nobody = await setup(true).service.issueAtDispatch(
			dispatch({ ...shop, buyer: null } as unknown as Order),
			{} as never,
		);
		expect(nobody?.buyer).toMatchObject({ name: 'Rang Mahal', gstin: null });
	});

	it('bills fabric sold by the metre in metres (MTR), keeping the order’s tenths of a metre inside', async () => {
		const { service } = setup(true, { hsnCode: '5208', soldBy: 'metre' });
		const fabric = order(null);
		fabric.lines[0] = { ...fabric.lines[0]!, quantity: 25, lineTotalINR: 1_050, lineTotalPaid: 1_050 };
		const invoice = await service.issueAtDispatch(dispatch(fabric), {} as never);
		expect(invoice?.lines[0]).toMatchObject({ quantity: 25, unit: 'MTR', ratePercent: 5, totalINR: 1_050 });
	});

	it('refuses to ship a line with no HSN, naming its SKU', async () => {
		const { service } = setup(true);
		await expect(service.issueAtDispatch(dispatch(order(null)), {} as never)).rejects.toThrow(
			'invoice_problem:hsn_missing:ST-KAT-0901',
		);
	});

	it('issues the invoice when a packed order’s e-way bill is generated, and Shipped ties it to the parcel (EI5B)', async () => {
		const { service, inserted } = setup(true);
		expect(await service.issueBeforeDispatch({ ...order('5007'), status: 'processing' }, 'adm_owner')).toBeNull();
		const early = await service.issueBeforeDispatch(order('5007'), 'adm_owner', '2026-11-23T09:00:00.000Z');
		expect(early).toMatchObject({ shipmentId: null, date: '2026-11-23' });
		// Pressing Generate again doesn't issue a second invoice.
		expect((await service.issueBeforeDispatch(order('5007'), 'adm_owner'))?.id).toBe(early?.id);
		const shipped = await service.issueAtDispatch(dispatch(order('5007')), {} as never);
		expect(shipped?.id).toBe(early?.id);
		expect(inserted).toHaveLength(1);
		expect(inserted[0]?.shipmentId).toBe('shp_1');
		expect((await service.currentFor('ord_1'))?.id).toBe(early?.id);
	});

	it('shows the posted lines by name and the checks it passed (Q5)', async () => {
		const { service } = setup(true);
		const invoice = await service.issueAtDispatch(dispatch(order('5007')), {} as never);
		const view = await service.accounting(invoice?.id ?? '');
		expect(view.lines[0]).toMatchObject({ ledgerName: 'Customer advances', locationName: 'loc_bar' });
		expect(Object.fromEntries(view.checks.map((c) => [c.key, c.ok]))).toEqual({
			period_open: true,
			number_in_series: true,
			place_of_supply: true,
			stock_at_cost: true,
			rates: false,
			cancel: false,
		});
		expect(view.checks.find((c) => c.key === 'place_of_supply')?.params).toEqual({
			from: 'West Bengal',
			to: 'Maharashtra',
			tax: 'IGST',
		});
	});
});

describe('a counter sale is invoiced at once (accounts brief P2)', () => {
	it('issues every line now, in the sale’s transaction, and refuses while the switch is off', async () => {
		const { service, inserted } = setup(true);
		const sale = order('5007');
		// A set's own line is never invoiced; its pieces are.
		const withSet = {
			...sale,
			lines: [...sale.lines, { ...sale.lines[0]!, lineId: 'set_1', role: 'bundle' as const }],
		};
		const invoice = await service.issueAtCounter(
			withSet as never,
			'adm_priya',
			'2026-11-23T06:10:00.000Z',
			{} as never,
		);
		expect(invoice.shipmentId).toBeNull();
		expect(invoice.lines.map((l) => l.lineId)).not.toContain('set_1');
		expect(inserted).toHaveLength(1);
		await expect(
			setup(false).service.issueAtCounter(order('5007'), null, '2026-11-23T06:10:00.000Z', {} as never),
		).rejects.toThrow('tax_invoices_off');
	});
});

describe('what a counter invoice will say, before it is made (accounts brief P1)', () => {
	it('takes the tax out of each line in the store’s State, leaves a set’s own line out, and names lines it can’t take', async () => {
		const { service } = setup(true);
		const lines = order('5007').lines;
		const preview = await service.counterPreview([
			...lines,
			{ ...lines[0]!, lineId: 'set_1', role: 'bundle' as const },
		] as never);
		// ₹36,500 at 5%: taxable 34,761.90, CGST and SGST 869.05 each.
		expect(preview).toEqual({
			totals: { taxableINR: 34_761.9, cgstINR: 869.05, sgstINR: 869.05 },
			problems: [],
		});
		expect((await service.counterPreview(order(null).lines as never)).problems).toEqual([
			{ sku: 'ST-KAT-0901', problem: 'hsn_missing' },
		]);
	});
});

describe('the tax invoice made from a stock-out note (Order to Invoice brief, approved 22 Dec 2026)', () => {
	const three = (): Order => {
		const base = order('5007');
		return {
			...base,
			lines: [
				{ ...base.lines[0], quantity: 3, lineTotalINR: 5_400, lineTotalPaid: 5_400, couponINR: 100.01 },
				{ ...base.lines[0], lineId: 'b', sku: 'ST-B', quantity: 1, lineTotalINR: 2_100, lineTotalPaid: 2_100 },
			],
		} as Order;
	};

	it('invoices only the good pieces, from the note’s place, and refuses while invoices are off', async () => {
		const { service, inserted } = setup(true);
		const invoice = await service.issueFromNote(
			three(),
			{ locationId: 'loc_bar', quantities: new Map([['a', 2]]) },
			'adm_owner',
			'2026-12-22T00:52:00.000Z',
			{} as never,
		);
		expect(invoice).toMatchObject({ locationId: 'loc_bar', shipmentId: null });
		expect(invoice.lines.map((l) => [l.lineId, l.quantity])).toEqual([['a', 2]]);
		// ₹5,400 less ₹100.01 coupon, two of three: ₹3,533.33 (each share to the paisa).
		expect(invoice.lines[0]?.totalINR).toBe(3533.33);
		expect(inserted).toHaveLength(1);
		// Nobody said how the order was paid: the invoice keeps nothing of it, and prints no Payment line.
		expect(invoice).not.toHaveProperty('paid');
		await expect(
			setup(false).service.issueFromNote(
				three(),
				{ locationId: 'loc_bar', quantities: new Map([['a', 1]]) },
				null,
				'x',
				{} as never,
			),
		).rejects.toMatchObject({ response: { issues: [{ code: 'tax_invoices_off' }] } });
	});

	it('keeps how the order had been paid, read in the step that makes the invoice, for each way of making one', async () => {
		const kept = { payments: [{ method: 'upi' as const, amountINR: 7_500, reference: 'A' }], dueINR: 0 };
		const paid = vi.fn(async () => kept);
		const at = '2026-12-22T00:52:00.000Z';
		const place = { locationId: 'loc_bar', quantities: new Map([['a', 2]]), paid };
		const ways = [
			setup(true).service.issueFromNote(three(), place, null, at, {} as never),
			setup(true).service.issueBeforeDispatch(three(), null, at, paid),
			setup(true).service.issueAtCounter(three(), null, at, {} as never, null, paid),
			setup(true).service.issueAtDispatch(
				{ order: three(), shipmentId: 'shp_1', lineIds: ['a'], actorId: null, at, paid },
				{} as never,
			),
		];
		for (const invoice of await Promise.all(ways)) expect(invoice?.paid).toEqual(kept);
		expect(paid).toHaveBeenCalledTimes(4);
	});

	it('previews the number a place’s next invoice would get', async () => {
		expect(await setup(true).service.nextNumber('loc_bar')).toBe('TI/26-27/000002@reg_wb');
		// A place under no GST registration has no invoice number to show.
		expect(await setup(true).service.nextNumber('loc_none')).toBeNull();
	});

	it('ties a parcel to the waiting invoice that holds its own lines', async () => {
		const { service, inserted } = setup(true);
		inserted.push(
			{ id: 'ti_mad', shipmentId: null, status: 'issued', lines: [{ lineId: 'b' }] },
			{ id: 'ti_bar', shipmentId: null, status: 'issued', lines: [{ lineId: 'a' }] },
		);
		const linked = await service.issueAtDispatch(dispatch(order('5007')), {} as never);
		expect(linked?.id).toBe('ti_bar');
		expect(inserted.find((i) => i.id === 'ti_bar')?.shipmentId).toBe('shp_1');
	});
});
