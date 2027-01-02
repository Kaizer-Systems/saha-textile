import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	CustomerModel,
	DATA_MIGRATIONS,
	MongoAdminOrderRepository,
	MongoProductRepository,
	MongoProductVariantRepository,
	OrderModel,
} from '@saha-textile/adapters-db-mongo';
import {
	CashSettingsWrite,
	CounterExchangeWrite,
	CounterSaleWrite,
	EmployeeWrite,
	type Order,
	OrderBuyer,
	OrderListQuery,
	Product,
	ProductVariant,
} from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AdminOrderCreateService } from '../src/admin-orders/admin-order-create.service';
import { AdminOrdersService } from '../src/admin-orders/admin-orders.service';
import { CashService } from '../src/cash/cash.service';
import { CompanyService } from '../src/company/company.service';
import { CounterExchangeService } from '../src/counter/counter-exchange.service';
import { CounterSalesService } from '../src/counter/counter-sales.service';
import { EDocsOrderBridge } from '../src/edocs/edocs-order-bridge';
import { EDocsService } from '../src/edocs/edocs.service';
import { PayrollService } from '../src/payroll/payroll.service';
import { OpeningStockService } from '../src/purchasing/opening-stock.service';
import { bootOn, canRun, count, gstin, key, owner, OWNER_ID, service, shutDown } from './accuracy/boot';
import { ONE_STORE_GSTIN, oneStore } from './accuracy/one-store';

/**
 * The phone number on a counter bill, on the whole API and a real replica set: the till keeps it as a number with its
 * country's code, so the order page, the search, the e-invoice, a return and an exchange can all read it. A bill saved
 * before, with the phone as it was typed, reads the same until and after migration 0140 puts it right. A saree is ₹2,000.
 *
 *   RUN_DB_IT=1 with a MONGODB_URI, then pnpm --filter @saha-textile/api exec vitest run test/counter-phone-replica-set.test.ts
 */
const DATABASE = 'saha_textile_counter_phone_test';
const SHREYA = { countryCallingCode: '91', number: '9831122334' };
const BUSINESS_GSTIN = gstin('19', 'AAACR4321K');

type Buyer = { name?: string; phone: string; address?: string; gstin?: string };

describe.skipIf(!canRun())('the phone number on a counter bill', { timeout: 120_000 }, () => {
	let app: NestFastifyApplication;
	let storeId = '';
	let salesmanId = '';
	const orders = new MongoAdminOrderRepository();
	const order = async (id: string) => (await orders.findById(id)) as Order;
	const stored = (id: string) => OrderModel.collection.findOne({ _id: id as never });
	/** The bills a search on the orders list finds, by their buyers' names. */
	const found = async (words: string) =>
		(await orders.list(OrderListQuery.parse({ q: words, pageSize: 50 }))).orders
			.map((row) => row.buyer?.name)
			.sort();

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		const shop = await oneStore(app, '2026-04-01');
		storeId = shop.storeId;
		await service(app, CompanyService).saveFeatures({ tax_invoices: true }, OWNER_ID, true, null);
		await new MongoProductRepository().save(
			Product.parse({
				id: 'p_saree',
				type: 'simple',
				sku: 'SKU-SAREE',
				title: { en: 'Saree' },
				slug: 'saree',
				basePriceINR: 2_000,
				status: 'live',
				hsnCode: '520852',
			}),
		);
		await new MongoProductVariantRepository().save(
			ProductVariant.parse({
				id: 'v_saree',
				productId: 'p_saree',
				sku: 'SKU-SAREE',
				status: 'live',
				optionSelections: [{ attributeCode: 'base', termCode: 'base' }],
				optionSelectionHash: 'base',
				isBaseVariant: true,
				priceINR: 2_000,
				compareAtPriceINR: null,
				stock: { tracked: true, quantity: 0, held: 0 },
			}),
		);
		await service(app, OpeningStockService).post(
			[{ row: 1, sku: 'SKU-SAREE', quantity: 5_000, unitCostINR: 100, receivedOn: null, note: '' }],
			`opening-${key()}`,
			OWNER_ID,
		);
		salesmanId = (
			await service(app, PayrollService).createEmployee(
				EmployeeWrite.parse({
					name: 'Sohini Pal',
					locationId: storeId,
					joinedOn: '2026-04-01',
					dateOfBirth: '1990-05-01',
					ptState: '19',
					structure: { basic: 9_000, special: 9_000 },
				}),
			)
		).id;
		const cash = service(app, CashService);
		const { settings } = await cash.settingsView();
		await cash.saveSettings(
			CashSettingsWrite.parse({
				boxes: [
					{
						name: 'Counter',
						locationId: storeId,
						kind: 'day_sheet',
						floatPaise: 0,
						countedBy: 'cashier',
						reviewedBy: 'location_manager',
					},
				],
				denominations: settings.denominations,
				rules: settings.rules,
				expectedUpdatedAt: settings.updatedAt,
			}),
			OWNER_ID,
		);
		const box = (await cash.settingsView()).boxes[0];
		await cash.open({ boxId: box?.id ?? '', count: count(0), carryDifference: false }, owner);
		await CustomerModel.create({
			_id: 'cus_ritu',
			email: 'ritu@example.test',
			phone: '+919830055555',
			displayName: 'Ritu Agarwal',
			status: 'active',
		} as never);
	}, 240_000);
	afterAll(() => shutDown(app));

	const bill = (buyer: Buyer, over: { quantity?: number; method?: 'upi' | 'cash'; requestKey?: string } = {}) => {
		const totalINR = 2_000 * (over.quantity ?? 1);
		const method = over.method ?? 'upi';
		return CounterSaleWrite.parse({
			locationId: storeId,
			lines: [{ productId: 'p_saree', quantity: over.quantity ?? 1 }],
			buyer,
			payments: [{ method, amountINR: totalINR, reference: method === 'upi' ? 'UPI 1' : '' }],
			cashHandedINR: method === 'cash' ? totalINR : 0,
			expectedTotalINR: totalINR,
			salesmanEmployeeId: salesmanId,
			requestKey: over.requestKey ?? key(),
		});
	};
	const sell = async (...args: Parameters<typeof bill>): Promise<Order> =>
		order((await service(app, CounterSalesService).sell(bill(...args), owner)).orderId);
	/** Puts a bill back as the till saved it before: the phone as typed, and the search words made from it. */
	const asBefore = async (id: string, typed: string) => {
		const doc = await stored(id);
		const digits = String(doc?.['buyer'].mobile?.number ?? 'none');
		await OrderModel.collection.updateOne(
			{ _id: id as never },
			{
				$set: {
					'buyer.mobile': typed,
					searchKeys: [
						...(doc?.['searchKeys'] as string[]).filter((word) => !word.endsWith(digits)),
						'UNDEFINEDUNDEFINED',
					],
				},
				$unset: { 'buyer.mobileAsTyped': '' },
			},
		);
	};
	const oldBill = async (buyer: Buyer, over: Parameters<typeof bill>[1] = {}) => {
		const made = await sell({ ...buyer, phone: '99999 00000' }, over);
		await asBefore(made.id, buyer.phone);
		return made.id;
	};

	it.each([
		['98311 22334', SHREYA],
		['+91 98311-22334', SHREYA],
		['098311 22334', SHREYA],
		['+44 7700 900123', { countryCallingCode: '44', number: '7700900123' }],
	])('keeps %s as a number with its country’s code, as the order page reads it', async (phone, mobile) => {
		const made = await sell({ name: 'Shreya Ghosh', phone });
		const { order: shown } = await service(app, AdminOrdersService).detail(made.id);
		expect(OrderBuyer.parse(shown.buyer)).toMatchObject({ name: 'Shreya Ghosh', mobile });
		expect((await stored(made.id))?.['buyer'].mobile).toEqual(mobile);
	});

	it('is found by its phone however it is typed, and never by the word “undefined”', async () => {
		await sell({ name: 'Mitali Das', phone: '90000 11111' });
		for (const words of ['90000 11111', '9000011111', '+91 90000-11111', '919000011111', '90000'])
			expect(await found(words), words).toEqual(['Mitali Das']);
		expect(await found('undefined')).toEqual([]);
	});

	it('puts the buyer’s phone on the e-invoice', async () => {
		const made = await sell({
			name: 'Rang Mahal',
			phone: '+91 9830077777',
			address: '5 Lake Road',
			gstin: BUSINESS_GSTIN,
		});
		const sent: Record<string, Record<string, unknown>>[] = [];
		const edocs = service(app, EDocsService);
		const answer = { irn: 'i'.repeat(64), ackNo: '1', ackDate: '2026-12-26', signedQr: 'qr' };
		const spies = [
			vi.spyOn(edocs, 'automatic').mockResolvedValue({
				gstin: ONE_STORE_GSTIN,
				path: 'irpDirect',
				gateway: {
					kind: 'eInvoice',
					gateway: { generate: async (_gstin: string, json: never) => (sent.push(json), answer) },
				},
			} as never),
			vi.spyOn(edocs, 'eInvoiceDuty').mockResolvedValue({ applies: true, reportWithinDays: null } as never),
		];
		const raised = await service(app, EDocsOrderBridge).raise(made, 'eInvoice');
		for (const spy of spies) spy.mockRestore();
		expect(raised).toMatchObject({ kind: 'raised' });
		expect(sent[0]?.['BuyerDtls']).toMatchObject({ Gstin: BUSINESS_GSTIN, Ph: '9830077777' });
	});

	it('refuses a phone it can’t read, says what was typed, and saves nothing', async () => {
		const before = await OrderModel.countDocuments();
		for (const phone of ['98311 2233', '98311 223345', 'no phone', '0044 7700 900123'])
			await expect(sell({ name: 'Rina Sen', phone }), phone).rejects.toMatchObject({
				response: { issues: [{ code: 'counter_phone_unreadable', params: { phone } }] },
			});
		expect(await OrderModel.countDocuments()).toBe(before);
	});

	it('leaves a bill without a phone, and a business’s bill whose own record holds an odd one, as they were', async () => {
		const none = await sell({ phone: '' });
		expect(none.buyer).toMatchObject({ name: 'Counter sale', mobile: null });
		expect(none.buyer).not.toHaveProperty('mobileAsTyped');
		const odd = { name: 'Rang Mahal', phone: '2466-1234', address: '5 Lake Road', gstin: BUSINESS_GSTIN };
		const business = await sell(odd);
		expect(business.buyer).toMatchObject({ mobile: null, mobileAsTyped: '2466-1234', gstin: BUSINESS_GSTIN });
		expect(await found('24661234')).toEqual(['Rang Mahal']);
	});

	it('links a bill to an account by the phone exactly as sent, as before', async () => {
		expect((await sell({ name: 'Ritu', phone: '+919830055555' })).buyer?.customerId).toBe('cus_ritu');
		expect((await sell({ name: 'Ritu', phone: '98300 55555' })).buyer?.customerId).toBeNull();
	});

	it('links a past buyer found in the box to the account picked, however it and an older bill spell the phone', async () => {
		// The same phone on two accounts: as the number read from it, and as an older save kept what was typed.
		await CustomerModel.create([
			{ _id: 'cus_asread', phone: '+447700900461', displayName: 'Meera Kapoor', status: 'active' },
			{ _id: 'cus_astyped', phone: '+4407700900461', displayName: 'Meera Kapur', status: 'active' },
		] as never);
		const mobile = { countryCallingCode: '44', number: '7700900461' };
		await oldBill({ name: 'Meera Kapoor', phone: '+44 07700 900461' });
		await oldBill({ name: 'Meera Kapur', phone: '+44 7700 900461' });
		for (const [name, id] of [
			['Kapoor', 'cus_asread'],
			['Kapur', 'cus_astyped'],
		] as const) {
			const [row, ...others] = await service(app, AdminOrderCreateService).searchCustomers(name, 10);
			expect(others).toEqual([]);
			const made = await sell({ name: row?.name, phone: row?.phone ?? '' });
			expect(made.buyer, name).toMatchObject({ customerId: id, mobile });
			expect(await exchange(made.id), name).toMatchObject({ customerId: id, mobile });
		}
	});

	it('answers a second press with the bill it made, whether that bill holds a number or a text', async () => {
		const requestKey = key();
		const buyer = { name: 'Shreya Ghosh', phone: '98311 22334' };
		const first = await sell(buyer, { requestKey });
		expect((await sell(buyer, { requestKey })).id).toBe(first.id);
		await asBefore(first.id, buyer.phone);
		expect((await sell(buyer, { requestKey })).id).toBe(first.id);
		await expect(sell({ ...buyer, phone: '98311 22335' }, { requestKey })).rejects.toThrow(
			'counter_sale_already_made',
		);
	});

	/** ₹1,20,000 in cash in the morning and ₹1,00,000 in the afternoon is ₹2,20,000 from one person in a day. */
	it.each([
		['a number', '97000 00001', false],
		['a text of before', '97000 00002', true],
	])('counts one buyer’s cash of the day together when the first bill holds %s', async (_, phone, old) => {
		const buyer = { name: 'Bithi Roy', phone, address: '9 Rashbehari Avenue' };
		if (old) await oldBill(buyer, { quantity: 60, method: 'cash' });
		else await sell(buyer, { quantity: 60, method: 'cash' });
		await expect(sell({ ...buyer, phone: `+91${phone}` }, { quantity: 50, method: 'cash' })).rejects.toMatchObject({
			response: { issues: [{ code: 'cash_receipt_over_limit', params: { takenINR: 120_000 } }] },
		});
	});

	const exchange = async (id: string) => {
		const line = (await order(id)).lines[0];
		const swap = await service(app, CounterExchangeService).exchange(
			id,
			CounterExchangeWrite.parse({
				back: [{ lineId: line?.lineId, quantity: 1, goes: 'stock' }],
				out: [{ productId: 'p_saree', quantity: 1 }],
				settle: 'upi',
				expectedBackINR: 2_000,
				expectedOutINR: 2_000,
				reference: '',
				requestKey: key(),
			}),
			owner,
		);
		return (await order(swap.sale?.orderId as string)).buyer;
	};

	it('keeps the first bill’s phone and account on the bill of an exchange', async () => {
		const mobile = { countryCallingCode: '91', number: '9830055555' };
		const linked = await sell({ name: 'Ritu Agarwal', phone: '+919830055555' });
		expect(await exchange(linked.id)).toMatchObject({ customerId: 'cus_ritu', name: 'Ritu Agarwal', mobile });
		const plain = await sell({ name: 'Ritu Agarwal', phone: '98300 55555' });
		expect(await exchange(plain.id)).toMatchObject({ customerId: null, mobile });
		// A bill of before whose phone can't be read is exchanged all the same.
		const odd = await oldBill({ name: 'Bithi Roy', phone: '98311 2233' });
		expect(await exchange(odd)).toMatchObject({ customerId: null, mobile: null, mobileAsTyped: '98311 2233' });
	});

	it('reads a bill of before as a number at once, and migration 0140 puts the bill and its search right', async () => {
		const step = () => DATA_MIGRATIONS.find((row) => row.id.startsWith('0140'))?.up();
		await step();
		const old = await oldBill({ name: 'Purnima Dey', phone: '96000 11111' });
		const unread = await oldBill({ name: 'Anjali Bose', phone: '96000 1111' });
		const shown = async (id: string) => (await service(app, AdminOrdersService).detail(id)).order.buyer;
		const mobile = { countryCallingCode: '91', number: '9600011111' };

		// Before the step: the page reads both, and the search still knows only the word they were saved with.
		expect(await shown(old)).toMatchObject({ mobile });
		expect(await shown(unread)).toMatchObject({ mobile: null, mobileAsTyped: '96000 1111' });
		expect(await found('undefined')).toEqual(['Anjali Bose', 'Purnima Dey']);
		expect(await found('96000 11111')).toEqual([]);

		const revision = (await order(old)).revision;
		const unreadNumber = (await order(unread)).orderNumber;
		// Two copies at once: each bill is counted by one of them only.
		const said = (await Promise.all([step(), step()])).map(String);
		expect(
			said.filter((words) => words.startsWith('1 counter bill keeps its buyer’s phone as a number now')),
		).toHaveLength(1);
		for (const words of said) expect(words).toContain(unreadNumber);

		expect((await stored(old))?.['buyer'].mobile).toEqual(mobile);
		expect((await stored(unread))?.['buyer'].mobile).toBe('96000 1111');
		expect((await order(old)).revision).toBe(revision);
		expect(await found('undefined')).toEqual([]);
		expect(await found('9600011111')).toEqual(['Purnima Dey']);
		expect(await found('+91 96000 11111')).toEqual(['Purnima Dey']);
		expect(await found('96000 1111')).toEqual(['Anjali Bose', 'Purnima Dey']);
		expect(await found('Purnima')).toEqual(['Purnima Dey']);

		const kept = await stored(old);
		expect(await step()).toMatch(/^0 counter bills keep their buyer’s phone as a number now\. Not a phone number/);
		expect(await stored(old)).toEqual(kept);
	});
});
