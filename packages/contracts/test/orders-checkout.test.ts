import { describe, expect, it } from 'vitest';

import {
	AdminOrderCreate,
	BusinessCreate,
	BusinessWrite,
	CouponBulkAction,
	CouponCode,
	CouponWrite,
	DEFAULT_DOCUMENT_NUMBERING,
	DocumentNumberingSettings,
	EInvoiceWrite,
	EWayBillWrite,
	GST_NUMBER_MAX_LENGTH,
	ManualPaymentWrite,
	NumberedDocumentType,
	Order,
	OrderListQuery,
	OrderSettings,
	PURCHASED_STORED_ORDER_STATUSES,
	PostalAddressInput,
	PriceZoneWrite,
	CustomerAddressReplace,
	SavedAddressWrite,
	SetOffWrite,
	StatusChangeWrite,
	formatPhoneNumber,
} from '../src/index';

const legacyRow = {
	id: 'order_1',
	orderNumber: 'SAHA-TEXTILE-20261101-ABC123',
	currency: 'INR',
	lines: [
		{
			productId: 'prd_1',
			title: { en: 'Saree' },
			sku: 'SKU-1',
			quantity: 1,
			unitPriceINR: 1000,
			unitPricePaid: 1000,
			lineTotalINR: 1000,
			lineTotalPaid: 1000,
		},
	],
	subtotalINR: 1000,
	subtotalPaid: 1000,
	totalINR: 1000,
	totalPaid: 1000,
};

describe('orders (v2 record)', () => {
	it('reads rows written with the first status list without rewriting them', () => {
		expect(Order.parse({ ...legacyRow, status: 'pending' }).status).toBe('awaiting_payment');
		expect(Order.parse({ ...legacyRow, status: 'paid' }).status).toBe('placed');
		expect(Order.parse({ ...legacyRow, status: 'refunded' }).status).toBe('cancelled');
		const order = Order.parse({
			...legacyRow,
			status: 'paid',
			statusTimeline: [{ status: 'paid', at: '2026-11-01T00:00:00Z' }],
		});
		expect(order.statusTimeline[0]?.status).toBe('placed');
		expect(order.channel).toBe('shop');
		expect(order.paymentStatus).toBe('unpaid');
		expect(order.lines[0]?.held).toBe(false);
		expect(order.coupons).toEqual([]);
		expect(order.revision).toBe(0);
	});

	it('filters purchased orders in the database by both status lists', () => {
		expect(PURCHASED_STORED_ORDER_STATUSES).toContain('placed');
		expect(PURCHASED_STORED_ORDER_STATUSES).toContain('paid');
		expect(PURCHASED_STORED_ORDER_STATUSES).not.toContain('awaiting_payment');
	});

	it('lets an open order have no lines left', () => {
		expect(Order.parse({ ...legacyRow, lines: [], status: 'open' }).lines).toEqual([]);
	});

	it('takes a date range on the orders list', () => {
		const query = OrderListQuery.parse({ from: '2026-11-01', to: '2026-11-20', page: '2' });
		expect(query).toMatchObject({ from: '2026-11-01', to: '2026-11-20', page: 2, filter: 'all' });
		expect(() => OrderListQuery.parse({ from: '01/11/2026' })).toThrow();
	});

	it('takes one product and one State on the orders list', () => {
		expect(OrderListQuery.parse({ productId: ' p_1 ', state: 'WB' })).toMatchObject({
			productId: 'p_1',
			state: 'WB',
		});
		expect(() => OrderListQuery.parse({ state: '' })).toThrow();
	});

	it('takes one kind of saree on the orders list', () => {
		expect(OrderListQuery.parse({ kindId: ' cat_banarasi ' })).toMatchObject({ kindId: 'cat_banarasi' });
		expect(() => OrderListQuery.parse({ kindId: '' })).toThrow();
	});
});

describe('addresses (DEC-ADDRESS)', () => {
	const indian = {
		fullName: 'Ananya Sen',
		line1: '12 Lake Road',
		city: 'Kolkata',
		state: 'West Bengal',
		subdivisionCode: 'WB',
		postalCode: '৭০০০২৯',
		countryCode: 'in',
		mobile: { countryCallingCode: '91', number: '098300 12345' },
	};

	it('cleans what was typed: Bengali digits, spaces, the trunk 0, a lower-case country', () => {
		const address = PostalAddressInput.parse(indian);
		expect(address.postalCode).toBe('700029');
		expect(address.countryCode).toBe('IN');
		expect(address.mobile.number).toBe('9830012345');
		expect(formatPhoneNumber(address.mobile)).toBe('+91 9830012345');
	});

	it('needs a name for a saved address', () => {
		expect(() => SavedAddressWrite.parse(indian)).toThrow();
		expect(SavedAddressWrite.parse({ ...indian, label: ' Home ' }).label).toBe('Home');
	});

	it('writes over a customer’s saved address only with the copy it was opened from', () => {
		const home = { ...indian, label: 'Home' };
		expect(CustomerAddressReplace.safeParse(home).success).toBe(false);
		for (const expectedUpdatedAt of ['2026-12-31T10:00:00.000Z', null])
			expect(CustomerAddressReplace.parse({ ...home, expectedUpdatedAt })).toMatchObject({ expectedUpdatedAt });
	});

	it('refuses letters other than English in the delivery details', () => {
		expect(() => PostalAddressInput.parse({ ...indian, city: 'কলকাতা' })).toThrow();
	});
});

describe('document numbers (DEC-NUMBERING)', () => {
	it('defaults to the accepted table, every type present', () => {
		const settings = DocumentNumberingSettings.parse(DEFAULT_DOCUMENT_NUMBERING);
		for (const type of NumberedDocumentType.options) expect(settings.series[type]).toBeDefined();
		expect(settings.series.taxInvoice).toMatchObject({ prefix: 'TI', digits: 6, reset: 'fy' });
		// Six digits on every paper: a series stays 16 characters or fewer, the longest a GST document number may be.
		expect(settings.series.purchaseEntry.digits).toBe(6);
		expect(settings.order).toMatchObject({ kind: 'yearMonthRandom', prefix: 'ST', randomDigits: 6 });
	});

	it('keeps every default within the 16 characters a GST paper may have', () => {
		// Which paper is a GST paper is core's one table (`PAPER_KINDS`); every default fits, so any may become one.
		for (const type of NumberedDocumentType.options) {
			const format = DEFAULT_DOCUMENT_NUMBERING.series[type];
			const longest = `${format.prefix}${format.separator}99-00${format.separator}${'9'.repeat(format.digits)}`;
			expect(longest.length).toBeLessThanOrEqual(GST_NUMBER_MAX_LENGTH);
		}
	});
});

describe('zones (DEC-B2B-ZONES): rules from the builder', () => {
	const rule = {
		id: 'r1',
		scope: { tier: 'category', categoryIds: ['cat_silk'] },
		when: {
			kind: 'group',
			id: 'g1',
			join: 'all',
			items: [{ kind: 'condition', id: 'c1', field: 'line.isOnSale', op: 'is', value: true }],
		},
		price: {
			kind: 'lowerOf',
			formulas: [
				{ kind: 'percentOffBase', base: 'currentSaleOrRegular', percent: 5 },
				{ kind: 'percentOffBase', base: 'regularSelling', percent: 20 },
			],
		},
		rounding: 'endingInNine',
	};
	const base = { code: 'WHOLESALE-A', name: 'Wholesale A', rules: [rule] };

	it('takes nested formulas, conditions on the owner’s variables, and rounding', () => {
		const zone = PriceZoneWrite.parse(base);
		expect(zone.rules[0]).toMatchObject({ enabled: true, floorINR: null, minQuantityPerLine: null });
	});

	it('refuses an unknown formula, field or base and a lower-case code', () => {
		expect(() =>
			PriceZoneWrite.parse({ ...base, rules: [{ ...rule, price: { kind: 'markup', percent: 5 } }] }),
		).toThrow();
		const badField = {
			...rule,
			when: {
				kind: 'group',
				id: 'g',
				join: 'all',
				items: [{ kind: 'condition', id: 'c', field: 'line.colour', op: 'is', value: 'red' }],
			},
		};
		expect(() => PriceZoneWrite.parse({ ...base, rules: [badField] })).toThrow();
		expect(() =>
			PriceZoneWrite.parse({
				...base,
				rules: [{ ...rule, price: { kind: 'percentOffBase', base: 'cost', percent: 5 } }],
			}),
		).toThrow();
		expect(() => PriceZoneWrite.parse({ ...base, code: 'retail' })).toThrow();
	});
});

describe('businesses', () => {
	const base = {
		legalName: 'Boutique Ltd',
		businessType: 'privateLimited',
		kind: 'regular',
		gstin: '27AAPFU0939F1ZV',
		stateCode: '27',
		registeredAddress: { line: '1 Park Street', city: 'Kolkata', pin: '700016' },
		sellsToUs: false,
		customer: { zoneId: 'zone_retail', creditLimitINR: 200000, creditDays: 30 },
	};

	it('needs at least one role', () => {
		expect(BusinessWrite.safeParse(base).success).toBe(true);
		expect(BusinessWrite.safeParse({ ...base, customer: null }).success).toBe(false);
	});

	it('keeps the GSTIN and State together, and one accounts contact', () => {
		expect(BusinessWrite.safeParse({ ...base, stateCode: '19' }).success).toBe(false);
		const two = [
			{ name: 'A', isAccounts: true },
			{ name: 'B', isAccounts: true },
		];
		expect(BusinessWrite.safeParse({ ...base, contacts: two }).success).toBe(false);
	});

	it('takes the standing and the set-off setting with the business, and refuses each at its own box', () => {
		const standing = { standing: 'blocked', reason: 'Two bills late' };
		const setOff = { mode: 'agreement', reference: 'STS/1', signedOn: '2026-04-01', mediaId: 'med_1' };
		expect(BusinessWrite.parse({ ...base, standing, setOff })).toMatchObject({
			standing,
			setOff: { ...setOff, validUntil: null },
		});
		expect(BusinessWrite.parse(base)).not.toHaveProperty('setOff');
		const wrong = { standing: { ...standing, reason: ' ' }, setOff: { ...setOff, reference: '' } };
		const refused = BusinessWrite.safeParse({ ...base, ...wrong }).error?.issues;
		expect(refused?.map(({ path }) => path.join('.'))).toEqual(['standing.reason', 'setOff.reference']);
	});

	it('takes the addresses typed with a new business only, keeping the rules of every other save', () => {
		const mobile = { countryCallingCode: '91', number: '9830012345' };
		const address = { fullName: 'Nila Roy', line1: '4 Sample Lane', city: 'Kolkata', state: 'West Bengal' };
		const shop = { ...address, label: 'Shop', postalCode: '700016', countryCode: 'IN', mobile };
		const { addresses } = BusinessCreate.parse({ ...base, addresses: [shop] });
		expect(addresses).toEqual([expect.objectContaining({ label: 'Shop', isDefault: false })]);
		expect(BusinessWrite.parse({ ...base, addresses: [shop] })).not.toHaveProperty('addresses');
		const wrong = { ...base, customer: null, addresses: [{ ...shop, line1: '' }] };
		const refused = BusinessCreate.safeParse(wrong).error?.issues.map(({ path }) => path.join('.'));
		expect(refused).toContain('addresses.0.line1');
		expect(BusinessCreate.safeParse({ ...base, customer: null }).success).toBe(false);
	});

	it('records a one-off set-off only with its own signed copy', () => {
		const requestKey = 'setoff-0000-0001';
		expect(
			SetOffWrite.safeParse({ requestKey, amountINR: 5000, basis: { kind: 'oneOff' }, note: 'agreed' }).success,
		).toBe(false);
		expect(
			SetOffWrite.safeParse({
				requestKey,
				amountINR: 5000,
				basis: { kind: 'oneOff', reference: 'SO-1', signedOn: '2026-11-20', mediaId: 'med_1' },
				note: 'agreed in writing',
			}).success,
		).toBe(true);
	});
});

describe('coupons (DEC-PROMO-STACK)', () => {
	const coupon = { code: 'diwali10', title: 'Diwali', kind: 'percentOff', value: 10 };

	it('stores codes upper case and defaults to OD4', () => {
		const parsed = CouponWrite.parse(coupon);
		expect(parsed.code).toBe('DIWALI10');
		expect(parsed).toMatchObject({ includeSaleItems: false, usesPerCustomer: 1, combines: false, enabled: true });
		expect(() => CouponCode.parse('a b')).toThrow();
	});

	it('checks values per kind', () => {
		expect(CouponWrite.safeParse({ ...coupon, value: 120 }).success).toBe(false);
		expect(CouponWrite.safeParse({ ...coupon, kind: 'amountOff', value: 99.5 }).success).toBe(false);
		expect(CouponWrite.safeParse({ ...coupon, kind: 'amountOff', value: 500, capINR: 100 }).success).toBe(false);
		expect(CouponWrite.safeParse({ ...coupon, channels: { shop: false, admin: false } }).success).toBe(false);
	});

	it('takes bulk Delete, Turn on and Turn off', () => {
		expect(CouponBulkAction.parse({ action: 'turnOff', ids: ['c1', 'c2'] }).ids).toHaveLength(2);
		expect(() => CouponBulkAction.parse({ action: 'archive', ids: ['c1'] })).toThrow();
	});
});

describe('admin order actions', () => {
	it('records manual payments in rupees with a reference', () => {
		expect(
			ManualPaymentWrite.safeParse({
				method: 'upi',
				amountINR: 27700,
				reference: '',
				receivedOn: '2026-11-20',
				revision: 1,
			}).success,
		).toBe(false);
		expect(
			ManualPaymentWrite.parse({
				method: 'upi',
				amountINR: 27700,
				reference: '402112345678',
				receivedOn: '2026-11-20',
				revision: 1,
			}).received,
		).toBe(true);
	});

	it('takes the courier details for Shipped', () => {
		const change = StatusChangeWrite.parse({
			to: 'shipped',
			shipped: { courierName: 'DTDC', trackingNumber: 'D47512398', shippedOn: '2026-11-20' },
			revision: 3,
		});
		expect(change.shipped?.mode).toBe('manual');
		expect(change.shipped?.trackingUrl).toBeNull();
	});

	it('checks the e-invoice IRN and e-way bill number shapes', () => {
		const ackDate = '2026-11-20T10:00:00+05:30';
		expect(
			EInvoiceWrite.safeParse({ irn: 'a'.repeat(64), ackNo: '112010000000001', ackDate, revision: 1 }).success,
		).toBe(true);
		expect(EInvoiceWrite.safeParse({ irn: 'a'.repeat(63), ackNo: '1', ackDate, revision: 1 }).success).toBe(false);
		const ewb = { number: '391000000001', generatedOn: ackDate, validUntil: ackDate, revision: 1 };
		expect(EWayBillWrite.safeParse(ewb).success).toBe(true);
		expect(EWayBillWrite.safeParse({ ...ewb, number: '39100000000' }).success).toBe(false);
	});

	it('needs an idempotency key and a buyer to create an order', () => {
		const create = {
			cart: { buyer: { kind: 'person', customerId: 'cus_1' }, currency: 'INR', lines: [] },
			delivery: { kind: 'saved', savedAddressId: 'adr_1' },
			billing: null,
			payment: { method: 'keepOpen' },
			idempotencyKey: 'k'.repeat(20),
		};
		expect(AdminOrderCreate.safeParse(create).success).toBe(true);
		expect(AdminOrderCreate.safeParse({ ...create, idempotencyKey: 'short' }).success).toBe(false);
		expect(AdminOrderCreate.safeParse({ ...create, cart: { ...create.cart, buyer: null } }).success).toBe(false);
		// Paying with the wallet needs the screen's figures (review B11).
		expect(AdminOrderCreate.safeParse({ ...create, useWallet: true }).error?.issues[0]?.message).toBe(
			'checkout_expected_needed',
		);
		expect(
			AdminOrderCreate.safeParse({ ...create, useWallet: true, expected: { total: 100, walletTakes: 50 } })
				.success,
		).toBe(true);
		// Order to Invoice brief, picture 4: so does using money held on another order; it goes in that order's parcel.
		const held = { ...create, heldFrom: { orderId: 'ord_a' } };
		expect(AdminOrderCreate.safeParse(held).error?.issues[0]?.message).toBe('checkout_expected_needed');
		const parsed = AdminOrderCreate.parse({ ...held, expected: { total: 100, walletTakes: 0, heldTakes: 50 } });
		expect([parsed.heldFrom, parsed.expected?.heldTakes]).toEqual([{ orderId: 'ord_a', sameParcel: true }, 50]);
	});

	it('turns the e-documents gate on by default (DEC-EDOCS-GATE: IRN switch on; Rule 138’s limit is law data)', () => {
		// The e-way bill limit is RS-GST data read by the movement's day and States (owner lock): no figure here.
		expect(OrderSettings.parse({})).toMatchObject({ eInvoiceRequired: true, eWayBillThresholdINR: null });
		expect(OrderSettings.parse({ eWayBillThresholdINR: 50_000 }).eWayBillThresholdINR).toBe(50_000);
		expect(OrderSettings.parse({}).holdAdminOrderPieces).toBe('fromSave');
		expect(OrderSettings.parse({}).paymentLinkDays).toBe(7);
	});
});
