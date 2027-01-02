import { NotFoundException } from '@nestjs/common';
import type { Order, TaxInvoice } from '@saha-textile/contracts';
import { gstPlaceName } from '@saha-textile/core-domain';
import { describe, expect, it } from 'vitest';

import { orderReceiptData } from '../src/documents/record-prints';
import { InvoicesService } from '../src/invoicing/invoices.service';
import { hsnRateTemplates } from './hsn-rates-memory';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('inv_problem_', 'ord_problem_');

/** Every fallback of issuing and reading tax invoices (accounts brief D1, Q5), one case each. */

const REG = { id: 'reg_wb', gstin: '19DBYPS6736R1ZZ', stateCode: '19', terms: [] };
const BARASAT = {
	id: 'loc_bar',
	name: 'Barasat warehouse',
	active: true,
	warehouse: true,
	shipsOnline: true,
	gstRegistrationId: 'reg_wb',
	address: '11/1A K.B. Bose Road',
	city: 'Barasat',
	pin: '700124',
	createdAt: '2026-11-23T00:00:00.000Z',
};

type Line = Partial<Order['lines'][number]> & Record<string, unknown>;
type Title = Order['lines'][number]['title'];
const saree = (patch: Line = {}): Line => ({
	lineId: 'a',
	productId: 'p1',
	title: { en: 'Katan Banarasi Saree' },
	sku: 'ST-KAT-0901',
	quantity: 1,
	lineTotalINR: 10_500,
	unitCostINR: 6_000,
	// Invoices take only the HSN code from a line; the rate and amounts are worked out again.
	tax: { hsn: '5007', ratePercent: null, taxableINR: null, taxINR: null },
	...patch,
});
const orderOf = (patch: Record<string, unknown> = {}): Order =>
	({
		id: 'ord_1',
		orderNumber: 'ST-2611-000001',
		status: 'packed',
		paymentStatus: 'unpaid',
		shipsFromLocationId: 'loc_bar',
		buyer: { kind: 'person', name: 'Ananya Das', gstin: null },
		addresses: {
			delivery: {
				fullName: 'Ananya Das',
				line1: 'Salt Lake',
				city: 'Kolkata',
				postalCode: '700091',
				gstStateCode: '19',
			},
		},
		shipping: { chargeINR: 105 },
		lines: [saree()],
		...patch,
	}) as unknown as Order;

interface Options {
	issued?: TaxInvoice[];
	locations?: unknown[];
	registration?: unknown;
	byGstin?: unknown;
	shop?: unknown;
	product?: unknown;
	/** The sold variant's own HSN, and its product's main category's. */
	variantHsn?: string;
	categoryHsn?: string;
	/** What the register of issued numbers says stands before a number: its text, '' for none, false for a gap. */
	previous?: string | false;
	voucher?: unknown;
	chart?: unknown;
	/** The businesses on file, for an order on account. */
	businesses?: Record<string, unknown>;
	/** What the store of invoices answers when the new one is saved. */
	insertError?: string;
}

function setup(options: Options = {}) {
	const stored: TaxInvoice[] = [...(options.issued ?? [])];
	const posted: { lines: { role: string }[] }[] = [];
	const asked: string[][] = [];
	const service = new InvoicesService(
		{
			findByShipment: async (id: string) => stored.find((i) => i.shipmentId === id) ?? null,
			listForOrder: async () => [...stored],
			insert: async (invoice: TaxInvoice) => {
				if (options.insertError) throw new Error(options.insertError);
				stored.push(invoice);
			},
			get: async (id: string) => stored.find((i) => i.id === id) ?? null,
			linkShipment: async (id: string, shipmentId: string) => {
				const invoice = stored.find((i) => i.id === id);
				if (invoice) invoice.shipmentId = shipmentId;
			},
		} as never,
		{
			getFeatures: async () => ({ on: { tax_invoices: true } }),
			getRegistration: async () => ('registration' in options ? options.registration : REG),
			findRegistrationByGstin: async () => options.byGstin ?? null,
		} as never,
		{ list: async () => options.locations ?? [BARASAT] } as never,
		{
			get: async () => ('shop' in options ? options.shop : { tradeName: 'K.R. Marketing', gstin: REG.gstin }),
		} as never,
		{
			findById: async (_id: string, audience?: string) => {
				if (options.product === 'throws') throw new Error('gone');
				// Only an admin read finds a product that is off sale.
				if (audience !== 'admin') return null;
				return options.product ?? { hsnCode: null };
			},
		} as never,
		{
			issue: async () => `TI/26-27/00000${stored.length + 1}`,
			previousInSeries: async (type: string, number: string) => (
				asked.push([type, number]),
				options.previous ?? ''
			),
		} as never,
		{
			post: async (request: { lines: { role: string }[] }) => (posted.push(request), { id: 'jv_1' }),
			voucher: async () => {
				if (options.voucher === 'throws') throw new Error('gone');
				return options.voucher;
			},
			chart: async () => options.chart ?? { ledgers: [] },
		} as never,
		{ withTransaction: async <T>(work: (context: never) => Promise<T>) => work({} as never) } as never,
		{ advanceHeldINR: async () => 0 } as never,
		hsnRateTemplates,
		undefined,
		undefined,
		options.businesses
			? ({ findById: async (id: string) => options.businesses?.[id] ?? null } as never)
			: undefined,
		{
			findById: async () => (options.variantHsn ? { taxProfile: { hsnCode: options.variantHsn } } : null),
		} as never,
		{ findById: async () => (options.categoryHsn ? { hsnCode: options.categoryHsn } : null) } as never,
	);
	const ship = (order: Order, shipmentId = 'shp_1', lineIds = ['a']) =>
		service.issueAtDispatch(
			{ order, shipmentId, lineIds, actorId: null, at: '2026-11-23T10:00:00.000Z' },
			{} as never,
		);
	return { service, stored, posted, asked, ship };
}

describe('issuing a tax invoice: every fallback (D1)', () => {
	it('keeps the day its order was made, in India, on a parcel’s invoice and on a counter bill', async () => {
		// 20:00 UTC on 21 Nov is already 22 Nov in India.
		const made = orderOf({ createdAt: '2026-11-21T20:00:00.000Z' });
		expect(await setup().ship(made)).toMatchObject({ date: '2026-11-23', orderDate: '2026-11-22' });
		const bill = await setup().service.issueAtCounter(made, null, '2026-11-23T10:00:00.000Z', {} as never);
		expect(bill.orderDate).toBe('2026-11-22');
		expect(await setup().ship(orderOf())).not.toHaveProperty('orderDate');
	});

	it('takes the default location, the shop GSTIN’s registration, the legal name, and the delivery name', async () => {
		const { ship } = setup({
			locations: [{ ...BARASAT, gstRegistrationId: null }],
			byGstin: REG,
			shop: { tradeName: '', legalName: 'Legal Name', gstin: REG.gstin },
		});
		const invoice = await ship(orderOf({ shipsFromLocationId: undefined, buyer: undefined }));
		expect(invoice).toMatchObject({
			locationId: 'loc_bar',
			gstRegistrationId: 'reg_wb',
			seller: { name: 'Legal Name' },
			buyer: { name: 'Ananya Das', gstin: null },
			interState: false,
		});
		expect(invoice?.cgstINR).toBeGreaterThan(0);
	});

	it('names the seller by GSTIN and the buyer "Customer" when nothing else is known, and taxes in the seller’s State', async () => {
		const { ship } = setup({ shop: { tradeName: '', legalName: '', gstin: null } });
		const invoice = await ship(orderOf({ buyer: undefined, addresses: undefined, shipping: undefined }));
		expect(invoice).toMatchObject({
			seller: { name: REG.gstin },
			buyer: { name: 'Customer', address: '' },
			placeOfSupply: '19',
			shippingINR: 0,
		});
	});

	it('refuses with no location to ship from, or no GST registration for it', async () => {
		await expect(setup().ship(orderOf({ shipsFromLocationId: 'loc_x' }))).rejects.toThrow(
			'invoice_problem:no_location',
		);
		await expect(setup({ registration: null, shop: null }).ship(orderOf())).rejects.toThrow(
			'invoice_problem:no_gst_registration',
		);
		await expect(
			setup({ locations: [{ ...BARASAT, gstRegistrationId: null }], shop: { gstin: null } }).ship(orderOf()),
		).rejects.toThrow('invoice_problem:no_gst_registration');
	});

	it('never invoices an order abroad as an export under export off: the Indian invoice address decides, or it waits', async () => {
		// Owner log "Addresses and the invoice (export off)": with no address in India the invoice is refused.
		const exportOff = () => {
			const made = setup();
			(made.service as unknown as { shippingRules: unknown }).shippingRules = {
				getSettings: async () => ({ abroadPolicy: 'exportOffIndianInvoice', homeCountry: 'IN' }),
			};
			return made;
		};
		// With no settings saved the shop sends nothing abroad (indiaOnly), so such an invoice is refused too.
		await expect(
			setup().ship(
				orderOf({
					addresses: { delivery: { fullName: 'A', line1: 'B', city: 'C', postalCode: '1', country: 'US' } },
				}),
			),
		).rejects.toThrow('invoice_problem:delivery_abroad');
		const abroad = orderOf({
			addresses: {
				delivery: { fullName: 'A', line1: 'Main St', city: 'Austin', postalCode: '73301', country: 'US' },
			},
		});
		await expect(exportOff().ship(abroad)).rejects.toThrow('invoice_problem:invoice_address_needed');
		// Both abroad, with the Indian address given at checkout: a domestic invoice to it, by its State.
		const withIndian = orderOf({
			addresses: {
				billing: { fullName: 'A', line1: 'Main St', city: 'Austin', postalCode: '73301', country: 'US' },
				delivery: { fullName: 'A', line1: 'Main St', city: 'Austin', postalCode: '73301', country: 'US' },
				addressInIndia: {
					fullName: 'Ananya Das',
					line1: '12 Park Street',
					city: 'Mumbai',
					state: 'Maharashtra',
					postalCode: '400001',
				},
			},
		});
		const toMumbai = await exportOff().ship(withIndian);
		expect(toMumbai).toMatchObject({
			placeOfSupply: '27',
			interState: true,
			buyer: { address: '12 Park Street, Mumbai, 400001', stateCode: '27' },
			billedTo: { line1: '12 Park Street', city: 'Mumbai', postalCode: '400001', stateCode: '27' },
		});
		// What "Shipped to" says of a parcel abroad waits for the CA (B3.2): the invoice names no second address.
		expect(toMumbai).not.toHaveProperty('shippedTo');
		// The address staff added on the order wins over the one given at checkout.
		const staffAdded = orderOf({
			addresses: {
				...(withIndian.addresses as object),
				invoice: {
					source: 'staff',
					address: {
						fullName: 'Ananya Das',
						line1: '4 Ring Road',
						city: 'Delhi',
						state: 'Delhi',
						postalCode: '110001',
					},
				},
			} as never,
		});
		expect(await exportOff().ship(staffAdded)).toMatchObject({ placeOfSupply: '07' });
		// Delivered in India, billed abroad: the Indian delivery address.
		const giftToIndia = orderOf({
			addresses: {
				billing: { fullName: 'A', line1: 'Main St', city: 'Austin', postalCode: '73301', country: 'US' },
				delivery: {
					fullName: 'Ananya Das',
					line1: 'Salt Lake',
					city: 'Kolkata',
					postalCode: '700091',
					gstStateCode: '19',
					country: 'IN',
				},
			},
		});
		expect(await exportOff().ship(giftToIndia)).toMatchObject({ placeOfSupply: '19', interState: false });
		// Standard export (decision 7, not selectable yet): goods going abroad are an export, paying IGST without a LUT.
		const standard = setup();
		(standard.service as unknown as { shippingRules: unknown }).shippingRules = {
			getSettings: async () => ({ abroadPolicy: 'standardExport', homeCountry: 'IN' }),
		};
		expect(await standard.ship({ ...abroad, currency: 'INR' })).toMatchObject({
			placeOfSupply: '96',
			interState: true,
			export: { basis: 'igst', lut: null, currency: 'INR', rateINR: null },
		});
		const unknownState = orderOf({
			addresses: { delivery: { fullName: 'A', line1: 'X', city: 'Y', country: 'IN' } },
		});
		expect(await setup().ship(unknownState)).toMatchObject({ placeOfSupply: '19', interState: false });
	});

	// CA B1.1: IGST Act s.10(1)(ca), CBIC Circular 209/3/2024-GST.
	it('taxes a buyer without a GST number in the State their parcel goes to, and makes the invoice out to it', async () => {
		const at = (fullName: string, city: string, postalCode: string, gstStateCode: string) => ({
			fullName,
			line1: '5 Zoo Road',
			city,
			postalCode,
			gstStateCode,
			country: 'IN',
		});
		const kolkata = at('Rina Basu', 'Kolkata', '700045', '19');
		const guwahati = at('Rina Basu', 'Guwahati', '781024', '18');
		const person = { kind: 'person', name: 'Rina Basu', gstin: null } as unknown as Order['buyer'];
		const sent = (billing: object, delivery: object, buyer = person) =>
			setup().ship(orderOf({ buyer, addresses: { billing, delivery } as never }));

		// Billed in our own State, sent to another: IGST, not CGST and SGST.
		const away = await sent(kolkata, guwahati);
		expect(away).toMatchObject({
			placeOfSupply: '18',
			interState: true,
			buyer: { address: '5 Zoo Road, Guwahati, 781024', stateCode: '18' },
			cgstINR: 0,
			sgstINR: 0,
		});
		expect(away?.igstINR).toBeGreaterThan(0);
		// The receipt voucher for the money paid before names the same State as the invoice.
		const paidOrder = orderOf({ buyer: person, addresses: { billing: kolkata, delivery: guwahati } as never });
		const paid = { recordedAt: '2026-11-22T06:00:00.000Z', amountINR: 10_605, method: 'upi' };
		const receipt = orderReceiptData(paidOrder, paid as never, { lines: [] } as never, 'IN');
		expect(receipt.values['placeOfSupply']).toBe(gstPlaceName(away?.placeOfSupply ?? ''));
		// The other way round: CGST and SGST, for the same money.
		const home = await sent(guwahati, kolkata);
		expect(home).toMatchObject({ placeOfSupply: '19', interState: false, igstINR: 0, totalINR: away?.totalINR });

		// Still open with the CA, so as before: somebody else's parcel (B1.3) and a buyer with a GST number (B1.4).
		const billedAtHome = {
			placeOfSupply: '19',
			interState: false,
			buyer: { address: '5 Zoo Road, Kolkata, 700045' },
		};
		expect(await sent(kolkata, { ...guwahati, fullName: 'Mitali Basu' })).toMatchObject(billedAtHome);
		const business = { ...person, kind: 'business', gstin: '19AAAAA0000A1ZZ' } as unknown as Order['buyer'];
		expect(await sent(kolkata, guwahati, business)).toMatchObject(billedAtHome);
	});

	it('keeps the address it is made out to and the parcel’s, as the order held them that day, and taxes as before', async () => {
		const surat = {
			fullName: 'Rang Mahal Textiles',
			line1: '14 Ring Road',
			line2: 'Second floor',
			city: 'Surat',
			postalCode: '395002',
			gstStateCode: '24',
			country: 'IN',
		};
		const jaipur = {
			fullName: 'Rang Mahal, Jaipur store',
			line1: '7 Johari Bazaar',
			city: 'Jaipur',
			postalCode: '302003',
			gstStateCode: '08',
			country: 'IN',
		};
		const buyer = {
			kind: 'business',
			name: 'Reena Shah',
			businessName: 'Rang Mahal Textiles LLP',
			gstin: '24AAKFR1234M1Z2',
		} as unknown as Order['buyer'];
		const sent = (billing: object, delivery: object) =>
			setup().ship(orderOf({ buyer, addresses: { billing, delivery } as never }));
		// ₹10,500 of goods and ₹105 delivery with 5% GST inside: ₹10,100 and ₹505, all of it IGST to Gujarat.
		const tax = {
			placeOfSupply: '24',
			interState: true,
			taxableINR: 10_100,
			cgstINR: 0,
			sgstINR: 0,
			igstINR: 505,
			totalINR: 10_605,
			buyer: { address: '14 Ring Road, Surat, 395002', stateCode: '24' },
		};
		const billedTo = {
			name: 'Rang Mahal Textiles',
			line1: '14 Ring Road',
			line2: 'Second floor',
			city: 'Surat',
			postalCode: '395002',
			stateCode: '24',
		};
		const order = orderOf({ buyer, addresses: { billing: surat, delivery: jaipur } as never });
		const away = await setup().ship(order);
		expect(away).toMatchObject(tax);
		expect(away?.billedTo).toEqual(billedTo);
		expect(away?.shippedTo).toEqual({
			name: 'Rang Mahal, Jaipur store',
			line1: '7 Johari Bazaar',
			line2: null,
			city: 'Jaipur',
			postalCode: '302003',
			stateCode: '08',
		});
		// Kept as issued: the order's own address changed later never reaches the invoice.
		(order.addresses as unknown as { delivery: { city: string } }).delivery.city = 'Udaipur';
		expect(away?.shippedTo?.city).toBe('Jaipur');

		// The parcel goes where the invoice does: one address, and the same tax.
		const home = await sent(surat, { ...surat });
		expect(home).toMatchObject({ ...tax, billedTo });
		expect(home).not.toHaveProperty('shippedTo');
		// No State on the billing address: taxed in the seller's State as before, and the invoice says it knows none.
		const unknown = await sent({ ...surat, gstStateCode: undefined }, jaipur);
		expect(unknown).toMatchObject({ placeOfSupply: '19', interState: false, cgstINR: 252.5, sgstINR: 252.5 });
		expect([unknown?.billedTo?.stateCode, unknown?.shippedTo?.stateCode]).toEqual([null, '08']);
		// An order from before addresses were kept has neither.
		const bare = await setup().ship(orderOf({ buyer, addresses: undefined }));
		expect(bare).not.toHaveProperty('billedTo');
		expect(bare).not.toHaveProperty('shippedTo');
	});

	it('reads the HSN from the product when the line has none, and names the piece when it can’t', async () => {
		const fromProduct = setup({ product: { hsnCode: '5007' } });
		expect((await fromProduct.ship(orderOf({ lines: [saree({ tax: undefined })] })))?.lines[0]?.hsn).toBe('5007');
		await expect(
			setup({ product: 'throws' }).ship(orderOf({ lines: [saree({ tax: undefined })] })),
		).rejects.toThrow('invoice_problem:hsn_missing:ST-KAT-0901');
	});

	it('titles a line in another language or by its SKU, and counts an uncosted piece at nothing', async () => {
		const { ship, posted } = setup();
		const invoice = await ship(
			orderOf({
				lines: [
					// Titles without English on purpose, as an older row may hold.
					saree({ title: { bn: 'কাতান শাড়ি' } as unknown as Title, unitCostINR: undefined }),
					saree({ lineId: 'b', title: {} as unknown as Title, sku: 'ST-B' }),
				],
			}),
			'shp_1',
			['a', 'b'],
		);
		expect(invoice?.lines.map((l) => l.title)).toEqual(['কাতান শাড়ি', 'ST-B']);
		expect(posted[0]?.lines.filter((l) => l.role === 'cost_of_goods_sold')).toHaveLength(1);
	});

	it('refuses a parcel of only a set’s own line: nothing to invoice', async () => {
		await expect(setup().ship(orderOf({ lines: [saree({ role: 'bundle' })] }))).rejects.toThrow(
			/^invoice_problem:no_lines$/,
		);
	});

	it('charges delivery on the first invoice only, and never invoices a line twice', async () => {
		const { ship, stored } = setup();
		const order = orderOf({ lines: [saree(), saree({ lineId: 'b', sku: 'ST-B' })] });
		expect((await ship(order, 'shp_1', ['a']))?.shippingINR).toBe(105);
		expect((await ship(order, 'shp_1', ['a']))?.id).toBe(stored[0]?.id);
		expect((await ship(order, 'shp_2', ['b']))?.shippingINR).toBe(0);
		expect(await ship(order, 'shp_3', ['a'])).toBeNull();
	});

	it('says the pieces went on another invoice meanwhile; a fault of the store stays a fault', async () => {
		await expect(setup({ insertError: 'tax_invoice_line_taken' }).ship(orderOf())).rejects.toMatchObject({
			response: { issues: [{ code: 'invoice_problem:just_invoiced' }] },
		});
		await expect(setup({ insertError: 'db_down' }).ship(orderOf())).rejects.toThrow('db_down');
	});

	it('ties a waiting invoice to the parcel and invoices only the lines added since', async () => {
		const { service, ship, stored } = setup();
		const waiting = await service.issueBeforeDispatch(orderOf(), null, '2026-11-23T09:00:00.000Z');
		const grown = orderOf({ lines: [saree(), saree({ lineId: 'b', sku: 'ST-B' })] });
		const second = await ship(grown, 'shp_1', ['a', 'b']);
		expect(stored).toHaveLength(2);
		expect(stored[0]?.shipmentId).toBe('shp_1');
		expect(second).toMatchObject({ shipmentId: null, lines: [{ lineId: 'b' }] });
		expect(waiting?.id).toBe(stored[0]?.id);
		expect(await service.issueBeforeDispatch(grown, null)).toMatchObject({ id: second?.id });
	});

	it('invoices only the lines the parcel itself sells, when the caller names them (OS-05)', async () => {
		const order = orderOf({ lines: [saree(), saree({ lineId: 'b', sku: 'ST-TNT-0420' })] });
		const send = (sellNow: string[]) => {
			const { service, stored } = setup();
			const parcel = { order, shipmentId: 'shp_1', lineIds: ['a', 'b'], sellNow, actorId: null };
			return service
				.issueAtDispatch({ ...parcel, at: '2026-11-23T10:00:00.000Z' }, {} as never)
				.then((invoice) => ({ lines: invoice?.lines.map((line) => line.lineId), stored }));
		};
		expect((await send(['b'])).lines).toEqual(['b']);
		// Both pieces are on a stock-out note: its invoice is to come, and this parcel makes none.
		expect(await send([])).toEqual({ lines: undefined, stored: [] });
	});

	it('refuses to invoice a line twice, whether the first invoice is read or only the store knows of it (OS-05)', async () => {
		const place = { locationId: 'loc_bar', quantities: new Map([['a', 1]]) };
		const refusal = (made: ReturnType<typeof setup>, order: Order) =>
			made.service.issueFromNote(order, place, null, '2026-11-23T10:00:00.000Z', {} as never).then(
				() => null,
				(error: unknown) => error as { status?: number; message: string; response?: { issues: unknown[] } },
			);
		// The line is on an issued invoice already: the refusal names the piece, and nothing is posted.
		const read = setup();
		const first = await read.ship(orderOf());
		expect(first?.lines.map((line) => line.lineId)).toEqual(['a']);
		const before = read.posted.length;
		expect(await refusal(read, orderOf())).toMatchObject({
			status: 409,
			response: { issues: [{ code: 'invoice_problem:line_already_invoiced:ST-KAT-0901' }] },
		});
		expect([read.stored.length, read.posted.length]).toEqual([1, before]);
		// Another copy of the API saved its invoice in between: the store's own rule refuses this one.
		expect(await refusal(setup({ insertError: 'tax_invoice_line_taken' }), orderOf())).toMatchObject({
			status: 409,
			response: { issues: [{ code: 'invoice_problem:just_invoiced' }] },
		});
		// Anything else that goes wrong while saving is told as it is.
		expect(await refusal(setup({ insertError: 'connection lost' }), orderOf())).toMatchObject({
			message: 'connection lost',
		});
	});

	it('keeps the credit days of the business an order on account is for, and none for a business no longer on file', async () => {
		const onAccount = orderOf({
			buyer: { kind: 'business', name: 'Das Boutique', gstin: null, businessId: 'biz_1' },
			placedWith: 'onAccount',
		});
		const known = setup({ businesses: { biz_1: { roles: { customer: { creditDays: 30 } } } } });
		expect((await known.ship(onAccount))?.credit).toEqual({ days: 30, dueOn: '2026-12-23' });
		expect((await setup({ businesses: {} }).ship(onAccount))?.credit).toEqual({ days: 0, dueOn: '2026-11-23' });
		// An order paid as it is placed carries no credit days.
		expect((await setup({ businesses: {} }).ship(orderOf()))?.credit).toBeUndefined();
	});

	it('issues nothing before dispatch when every line is already invoiced', async () => {
		const { service, ship } = setup();
		await ship(orderOf());
		expect(await service.issueBeforeDispatch(orderOf(), null)).toBeNull();
		expect((await service.currentFor('ord_1'))?.shipmentId).toBe('shp_1');
		expect(await setup().service.currentFor('ord_1')).toBeNull();
	});
});

describe('the HSN a line is invoiced under, and so its GST rate', () => {
	// A garment above the 5% band is 18%, a saree 5%: the wrong code would charge the wrong tax.
	const invoiced = async (options: Options, line: Line = {}) => {
		const order = orderOf({ lines: [saree({ tax: undefined, variationId: 'var_1', ...line })] });
		const [row] = (await setup(options).ship(order))?.lines ?? [];
		return [row?.hsn, row?.ratePercent];
	};

	it('is its variant’s own, else its product’s, else its main category’s, whatever the product’s status now', async () => {
		const product = { hsnCode: '5007', categoryIds: ['cat_1'], status: 'disabled' };
		const follows = { ...product, hsnCode: null };
		expect(await invoiced({ product, variantHsn: '6204', categoryHsn: '5208' })).toEqual(['6204', 18]);
		expect(await invoiced({ product, categoryHsn: '6204' })).toEqual(['5007', 5]);
		expect(await invoiced({ product: follows, categoryHsn: '6204' })).toEqual(['6204', 18]);
		// A line with its own copy keeps it; a line of no variant goes by the product.
		const copy = { hsn: '5208', ratePercent: null, taxableINR: null, taxINR: null };
		expect(await invoiced({ product, variantHsn: '6204' }, { tax: copy })).toEqual(['5208', 5]);
		expect(await invoiced({ product, variantHsn: '6204' }, { variationId: null })).toEqual(['5007', 5]);
	});

	it('is refused when none of them has one', async () => {
		await expect(invoiced({ product: { hsnCode: null, categoryIds: ['cat_1'] } })).rejects.toThrow(
			'invoice_problem:hsn_missing:ST-KAT-0901',
		);
		await expect(invoiced({ product: { hsnCode: null, categoryIds: [] } })).rejects.toThrow('hsn_missing');
	});
});

describe('reading a tax invoice and its books view: every fallback (Q5)', () => {
	const base = async (options: Options = {}, patch: Partial<TaxInvoice> = {}) => {
		const made = setup(options);
		const invoice = await made.ship(orderOf());
		Object.assign(made.stored[0] ?? {}, patch);
		return { ...made, id: invoice?.id ?? '' };
	};

	it('passes an order’s list through, and refuses an unknown invoice', async () => {
		const { service } = setup();
		expect(await service.listForOrder('ord_1')).toEqual([]);
		await expect(service.get('ti_x')).rejects.toBeInstanceOf(NotFoundException);
	});

	it('shows no lines for an invoice not posted, or whose voucher can’t be read', async () => {
		const unposted = await base({}, { voucherId: null });
		expect(await unposted.service.accounting(unposted.id)).toMatchObject({
			voucherId: null,
			voucherNumber: null,
			lines: [],
			totalPaise: 0,
			checks: expect.arrayContaining([{ key: 'period_open', ok: false, params: { month: '2026-11' } }]),
		});
		const unreadable = await base({ voucher: 'throws' });
		expect((await unreadable.service.accounting(unreadable.id)).lines).toEqual([]);
	});

	it('makes no entry where nothing moves in the books, and finds nothing missing', async () => {
		const free = (patch: Line = {}) =>
			orderOf({ shipping: { chargeINR: 0 }, lines: [saree({ lineTotalINR: 0, ...patch })] });
		// Goods a discount paid in full: only their cost is in the entry.
		const costed = setup();
		expect(await costed.ship(free())).toMatchObject({ totalINR: 0, voucherId: 'jv_1' });
		expect(costed.posted.map((entry) => entry.lines.map((line) => line.role))).toEqual([
			['cost_of_goods_sold', 'stock_in_hand'],
		]);
		const made = setup();
		const invoice = await made.ship(free({ unitCostINR: null }));
		expect(invoice).toMatchObject({ number: 'TI/26-27/000001', totalINR: 0, voucherId: null });
		expect(made.posted).toEqual([]);
		expect(await made.service.accounting(invoice?.id ?? '')).toMatchObject({
			voucherId: null,
			lines: [],
			checks: expect.arrayContaining([{ key: 'period_open', ok: true, params: { month: '2026-11' } }]),
		});
	});

	it('names ledgers and locations it knows, and shows the ids of ones it doesn’t', async () => {
		const made = await base({
			voucher: {
				id: 'jv_1',
				number: 'JV/26-27/000003',
				totalPaise: 100,
				lines: [
					{ ledgerId: 'l_known', locationId: 'loc_bar', debitPaise: 100, creditPaise: 0 },
					{ ledgerId: 'l_gone', locationId: 'loc_gone', debitPaise: 0, creditPaise: 100 },
				],
			},
			chart: { ledgers: [{ id: 'l_known', name: 'Sundry debtors', systemKey: 'debtors_control' }] },
		});
		const view = await made.service.accounting(made.id);
		expect(view.lines.map((l) => [l.ledgerName, l.locationName])).toEqual([
			['Sundry debtors', 'Barasat warehouse'],
			['l_gone', 'loc_gone'],
		]);
		expect(view.checks.find((c) => c.key === 'stock_at_cost')).toMatchObject({ ok: false });
	});

	it('says where the goods went, CGST and SGST at home, a shipped invoice and confirmed rates', async () => {
		const made = await base({}, { ratesPendingCa: false });
		const checks = (await made.service.accounting(made.id)).checks;
		expect(checks.find((c) => c.key === 'place_of_supply')?.params).toEqual({
			from: 'West Bengal',
			to: 'West Bengal',
			tax: 'CGST + SGST',
		});
		expect(checks.find((c) => c.key === 'rates')?.ok).toBe(true);
		expect(checks.find((c) => c.key === 'cancel')?.params).toEqual({ shipped: 'yes' });
		const waiting = await base({}, { shipmentId: null });
		expect((await waiting.service.accounting(waiting.id)).checks.at(-1)?.params).toEqual({ shipped: 'no' });
		const abroad = await base(
			{},
			{ placeOfSupply: '96', seller: { ...REG, name: 'S', address: '', stateCode: '00' } },
		);
		expect(
			(await abroad.service.accounting(abroad.id)).checks.find((c) => c.key === 'place_of_supply')?.params,
		).toMatchObject({
			from: '00',
			to: 'Outside India',
		});
	});

	it('says what the register of issued numbers holds before it: a number, a gap, or none for the first', async () => {
		const check = async (previous?: string | false) => {
			const made = await base({ previous }, { number: 'TI/26-27/000005' });
			const { checks } = await made.service.accounting(made.id);
			expect(made.asked).toEqual([['taxInvoice', 'TI/26-27/000005']]);
			return checks.find((row) => row.key === 'number_in_series');
		};
		expect(await check('TI/26-27/000004')).toEqual({
			key: 'number_in_series',
			ok: true,
			params: { previous: 'TI/26-27/000004' },
		});
		expect(await check(false)).toMatchObject({ ok: false, params: {} });
		expect(await check()).toMatchObject({ ok: true, params: {} });
	});
});
