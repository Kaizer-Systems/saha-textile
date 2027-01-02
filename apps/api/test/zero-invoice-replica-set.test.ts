import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { getMongoose, MongoCompanyRepository, MongoGstReturnRepository } from '@saha-textile/adapters-db-mongo';
import {
	GstReturnFiling,
	GstReturnPrepare,
	type Order,
	ShipsFromWrite,
	type TaxInvoice,
} from '@saha-textile/contracts';
import { addDays, financialYearOfDay, financialYearSpan, istDay, monthEnd } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { GstReturnsService } from '../src/gst/gst-returns.service';
import { InvoicesService } from '../src/invoicing/invoices.service';
import { YearCloseService } from '../src/ledger/year-close';
import { CustomerMoneyService } from '../src/reports/customer-money.service';
import { OrderShipsFromService } from '../src/routing/order-ships-from.service';
import { canRun, owner, rs, service, shutDown } from './accuracy/boot';
import { bootForDiscounts, discountShop, type DiscountShop } from './accuracy/discount-shop';

/**
 * Goods a coupon or promotional gift card money pays in full, on the whole API and a real replica set, from the shop's
 * bag to the parcel leaving: the tax invoice is for ₹0, its entry holds only what really moves (the goods' cost, the
 * delivery when it is paid), and without anything to move there is no entry. What reads the invoices and the books
 * afterwards finds nothing missing, the year's closing included.
 *
 *   RUN_DB_IT=1 with a MONGODB_URI, then pnpm --filter @saha-textile/api exec vitest run test/zero-invoice-replica-set.test.ts
 */
const DATABASE = 'saha_textile_zero_invoice_test';
/** The saree stands in the store, the shawl in Barasat, and the blouse is made to order, so nothing says what it cost. */
const GOODS = {
	p_saree: { priceINR: 2_000, stands: { in: 'store', costINR: 600 } },
	p_shawl: { priceINR: 1_500, stands: { in: 'barasat', costINR: 400 } },
	p_blouse: { priceINR: 1_200, stands: null },
} as const;
const TODAY = istDay(new Date());
/** The financial year the cases fall in, whichever day they run on: the books start with it. */
const YEAR = financialYearOfDay(TODAY, 4);

describe.skipIf(!canRun())('goods a discount pays in full', { timeout: 120_000 }, () => {
	let app: NestFastifyApplication;
	let shop: DiscountShop;
	/** The tax invoice with nothing to post. */
	let noEntry: TaxInvoice;
	const at = <T>(type: abstract new (...args: never[]) => T): T => service(app, type);

	beforeAll(async () => {
		app = await bootForDiscounts(DATABASE);
		shop = await discountShop(app, YEAR.from, GOODS);
	}, 240_000);
	afterAll(async () => {
		vi.useRealTimers();
		if (app) await getMongoose().connection.dropDatabase();
		await shutDown(app);
	});

	/** Each place checks its pieces and makes its tax invoice; then each place's parcel leaves. */
	const leaves = async ({ id }: Order): Promise<TaxInvoice[]> => {
		const places = await shop.invoiced(id);
		for (const lineIds of places) await shop.sent(id, { lineIds });
		const invoices = await at(InvoicesService).listForOrder(id);
		// Every parcel left with its own invoice.
		expect(invoices.map((invoice) => [invoice.status, !!invoice.shipmentId])).toEqual(
			places.map(() => ['issued', true]),
		);
		return invoices;
	};
	/** An invoice's entry as its page shows it, debit positive; null without one. Its check finds nothing missing. */
	const entry = async ({ id }: TaxInvoice) => {
		const { voucherId, lines, checks } = await at(InvoicesService).accounting(id);
		expect(checks.find((check) => check.key === 'period_open')?.ok).toBe(true);
		return (
			voucherId &&
			Object.fromEntries(lines.map((line) => [line.ledgerName, (line.debitPaise - line.creditPaise) / 100]))
		);
	};
	const only = ([invoice, ...others]: TaxInvoice[]): TaxInvoice => {
		expect(others).toEqual([]);
		return invoice as TaxInvoice;
	};

	it('leaves on a coupon for the whole price: only the cost is in the entry', async () => {
		const before = (await shop.onHand('p_saree', shop.store)) as number;
		const order = await shop.bought({ p_saree: 1 }, { couponCodes: ['ALLOFIT'] });
		const invoice = only(await leaves(order));
		expect(invoice).toMatchObject({ totalINR: 0, taxableINR: 0, lines: [{ totalINR: 0, ratePercent: 5 }] });
		expect(await entry(invoice)).toEqual({ 'Cost of goods sold': 600, 'Stock in hand': -600 });
		expect(await shop.onHand('p_saree', shop.store)).toBe(before - 1);
	});

	it('leaves without an entry when the cost of its goods is not known', async () => {
		const order = await shop.bought({ p_blouse: 1 }, { couponCodes: ['ALLOFIT'] });
		// No stock says where a made-to-order piece goes from, so staff give its order a place.
		expect(order.shipsFromLocationId ?? null).toBeNull();
		await at(OrderShipsFromService).assign(
			order.id,
			ShipsFromWrite.parse({ locationId: shop.store, revision: order.revision }),
			owner,
		);
		noEntry = only(await leaves(order));
		expect(noEntry).toMatchObject({ totalINR: 0, voucherId: null });
		expect(noEntry.number).toMatch(/\d+$/);
		expect(await entry(noEntry)).toBeNull();
	});

	it('leaves when promotional gift card money covers the goods, the delivery free or paid', async () => {
		await shop.promotional(GOODS.p_saree.priceINR);
		const free = only(await leaves(await shop.bought({ p_saree: 1 }, { useGiftCards: true })));
		expect(free.totalINR).toBe(0);
		expect(await entry(free)).toEqual({ 'Cost of goods sold': 600, 'Stock in hand': -600 });

		await shop.promotional(GOODS.p_saree.priceINR);
		await shop.inWallet(100);
		await shop.delivery(100);
		const paid = only(await leaves(await shop.bought({ p_saree: 1 }, { useGiftCards: true, useWallet: true })));
		await shop.delivery(0);
		expect(paid).toMatchObject({ totalINR: 100, shippingINR: 100, lines: [{ totalINR: 0 }] });
		expect(await entry(paid)).toEqual({
			'Customer advances': 100,
			Sales: -95.24,
			'Output CGST': -2.38,
			'Output SGST': -2.38,
			'Cost of goods sold': 600,
			'Stock in hand': -600,
		});
	});

	it('leaves in two parcels from two places, each with its own invoice and cost', async () => {
		const order = await shop.bought({ p_saree: 1, p_shawl: 1 }, { couponCodes: ['ALLOFIT'] });
		const invoices = await leaves(order);
		const byPlace = new Map(invoices.map((invoice) => [invoice.locationId, invoice]));
		expect([...byPlace.keys()].sort()).toEqual([shop.store, shop.barasat].sort());
		for (const [place, cost] of [
			[shop.store, 600],
			[shop.barasat, 400],
		] as const)
			expect(await entry(byPlace.get(place) as TaxInvoice)).toEqual({
				'Cost of goods sold': cost,
				'Stock in hand': -cost,
			});
	});

	it('is in the GST return by its number, and no customer’s money is left waiting for an invoice', async () => {
		const draft = await at(GstReturnsService).prepare(
			GstReturnPrepare.parse({ gstRegistrationId: 'gst_one', returnType: 'GSTR-1', month: TODAY.slice(0, 7) }),
			owner,
		);
		expect(draft.problems).toEqual([]);
		// Six invoices for outward supply, the one without an entry among them.
		expect(draft.portal).toMatchObject({
			doc_issue: {
				doc_det: expect.arrayContaining([
					expect.objectContaining({
						doc_num: 1,
						docs: [expect.objectContaining({ totnum: 6, cancel: 0, net_issue: 6 })],
					}),
				]),
			},
		});
		const { totals } = await at(CustomerMoneyService).report(owner);
		expect(totals).toMatchObject({ paidNotInvoiced: 0, held: 0 });
	});

	it('stands in a month filed and a year closed, and both read as they did before', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date(`${addDays(YEAR.to, 20)}T06:00:00.000Z`));
		const month = TODAY.slice(0, 7);
		const filed = new MongoGstReturnRepository();
		const file = (returnType: 'GSTR-1' | 'GSTR-3B', of: string) =>
			filed.insert(
				GstReturnFiling.parse({
					gstRegistrationId: 'gst_one',
					gstin: noEntry.gstin,
					returnType,
					month: of,
					arn: `AA19${of.replace('-', '')}1234567`,
					filedOn: istDay(new Date()),
					at: new Date().toISOString(),
				}),
			);
		const { months } = financialYearSpan(YEAR.label, 4);
		for (const of of months) {
			if (of !== month) await file('GSTR-1', of);
			await file('GSTR-3B', of);
		}
		// The month's own GSTR-1: worked out, checked and approved as the accountants do, then filed.
		const returns = at(GstReturnsService);
		const asked = GstReturnPrepare.parse({ gstRegistrationId: 'gst_one', returnType: 'GSTR-1', month });
		let draft = await returns.prepare(asked, owner);
		for (const to of ['checked', 'approved'] as const)
			draft = await returns.step(draft.id, { to, version: draft.version }, owner);
		await file('GSTR-1', month);

		const years = at(YearCloseService);
		await years.stockNotCounted(YEAR.label, { locationId: null, reason: 'Counted at the start only' }, owner);
		const [bank] = (await years.view(YEAR.label)).banks;
		await years.confirmBank(YEAR.label, bank?.bankAccountId as string, { statementBalanceINR: 0 }, owner);
		const { revision } = await years.view(YEAR.label);
		const { checks } = await years.confirm(
			YEAR.label,
			{ profitChoice: null, accruals: true, suspenseNote: 'Looked into', revision },
			owner,
		);
		expect(checks.filter(({ state }) => state === 'attention').map((check) => check.key)).toEqual(['closing']);
		// Sold for ₹95.24 (the delivery) what cost ₹2,800: four sarees at ₹600 and a shawl at ₹400.
		expect(await years.postClosing(YEAR.label, owner)).toMatchObject({ profitPaise: rs(95.24 - 2_800) });
		expect((await years.close(YEAR.label, owner)).closedAt).not.toBeNull();

		// The invoice's page finds nothing missing (`entry`), and the month's return gives the same figures as filed.
		expect(await entry(noEntry)).toBeNull();
		const registration = await new MongoCompanyRepository().getRegistration('gst_one');
		const again = await returns.gstr1Between(registration as never, `${month}-01`, monthEnd(month), month);
		expect(again.portal).toEqual(draft.portal);
		expect(again.problems).toEqual([]);
	});
});
