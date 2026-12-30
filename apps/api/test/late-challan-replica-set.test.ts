import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	DATA_MIGRATIONS,
	GstReturnDraftModel,
	GstReturnModel,
	IssuedNumberModel,
	MongoCompanyRepository,
	MongoGstReturnDraftRepository,
	MongoGstReturnRepository,
	MongoTransactionManager,
} from '@saha-textile/adapters-db-mongo';
import {
	GstReturnFiling,
	GstReturnPrepare,
	GstReturnStep,
	Order,
	Shipment,
	type GstReturnDraft,
	type ParcelChallan,
	type TaxInvoice,
} from '@saha-textile/contracts';
import { splitTax } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { ParcelChallansService } from '../src/admin-orders/parcel-challans.service';
import { GstReturnsController } from '../src/gst/gst-returns.controller';
import { bootOn, canRun, owner, service, shutDown } from './accuracy/boot';
import { ONE_STORE_GSTIN } from './accuracy/one-store';
import { TwoAccounts } from './accuracy/two-accounts';

/**
 * One invoice in three parcels, on the whole API and a real database. The invoice is of 27 November 2026; November's
 * GSTR-1 was filed on 11 December. By hand:
 *
 *   parcel   left          keyed         the challan's day   listed in
 *   1        28 November   28 November   28 November         November's table 13
 *   2        29 November   14 December   29 November         December's: November's was filed without it
 *   3        12 December   14 December   12 December         December's, by its own day
 *
 * No return is rewritten by any of it: one filed or approved keeps its figures, and a draft that isn't approved yet says
 * that the books moved and waits to be prepared again.
 *
 *   RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/late-challan-replica-set.test.ts
 */
const DATABASE = 'saha_textile_late_challan_test';
const PIECES = ['red', 'maroon', 'cream'];
const PRICE = 2_100;

describe.skipIf(!canRun())('the GSTR-1 a parcel’s challan is listed in', { timeout: 90_000 }, () => {
	let app: NestFastifyApplication;
	let shop: TwoAccounts;
	let gstRegistrationId = '';

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		vi.useFakeTimers({ toFake: ['Date'] });
		shop = new TwoAccounts(app);
		await shop.setUp('2026-04-01', '2026-11-27');
		const [registration] = await new MongoCompanyRepository().listRegistrations();
		gstRegistrationId = registration?.id ?? '';
	}, 240_000);
	afterAll(async () => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		await shutDown(app);
	});

	const order = () =>
		Order.parse({
			id: 'lc_1',
			orderNumber: 'ST-lc_1',
			currency: 'INR',
			lines: PIECES.map((lineId) => ({
				lineId,
				productId: `p_${lineId}`,
				title: { en: `Saree ${lineId}` },
				sku: `ST-${lineId}`,
				quantity: 1,
				unitPriceINR: PRICE,
				unitPricePaid: PRICE,
				lineTotalINR: PRICE,
				lineTotalPaid: PRICE,
			})),
			subtotalINR: 3 * PRICE,
			subtotalPaid: 3 * PRICE,
			totalINR: 3 * PRICE,
			totalPaid: 3 * PRICE,
			status: 'packed',
			paymentStatus: 'paid',
			channel: 'admin',
			buyer: { kind: 'person', customerId: 'cus_1', name: 'Priya Sharma' },
			createdAt: '2026-11-27T05:00:00.000Z',
		});
	const invoice = () =>
		({
			id: 'ti_lc',
			number: 'TI/26-27/000001',
			date: '2026-11-27',
			gstRegistrationId,
			gstin: ONE_STORE_GSTIN,
			locationId: shop.storeId,
			orderId: 'lc_1',
			buyer: { name: 'Priya Sharma', gstin: null, address: '10 Sample Street', stateCode: '19' },
			interState: false,
			billOfSupply: false,
			shippingINR: 0,
			extraDeliveryINR: 0,
			lines: PIECES.map((lineId) => ({
				lineId,
				sku: `ST-${lineId}`,
				title: `Saree ${lineId}`,
				hsn: '520852',
				quantity: 1,
				unit: 'PCS',
				unitPriceINR: PRICE,
				ratePercent: 5,
				...splitTax(PRICE, 5, false),
			})),
			status: 'issued',
		}) as unknown as TaxInvoice;
	const parcel = (at: number, shippedOn: string) =>
		Shipment.parse({
			id: `lc_p${at + 1}`,
			orderId: 'lc_1',
			number: `ST-lc_1/P${at + 1}`,
			lineIds: [PIECES[at]],
			pieces: [{ lineId: PIECES[at], quantity: 1 }],
			mode: 'manual',
			courierName: 'Delhivery',
			trackingNumber: `DLV${at + 1}`,
			shippedOn,
			createdBy: owner.userId,
			createdAt: new Date().toISOString(),
		});
	/** The challan of a parcel that left on a day, keyed now, in a transaction of the parcel's own. */
	const leaves = (at: number, day: string, after: () => void = () => undefined): Promise<ParcelChallan[]> =>
		new MongoTransactionManager().withTransaction(async (context) => {
			const challans = await service(app, ParcelChallansService).issue(
				{
					order: order(),
					shipment: parcel(at, day),
					earlier: PIECES.slice(0, at).map((_, one) => parcel(one, day)),
					invoice: invoice(),
					at: new Date(`${day}T06:00:00.000Z`),
					by: owner.userId,
				},
				context,
			);
			after();
			return challans;
		});
	const line = (number = '') => IssuedNumberModel.findOne({ series: 'deliveryChallan', number }).lean();
	const prepared = (month: string) =>
		service(app, GstReturnsController).prepare(
			GstReturnPrepare.parse({ gstRegistrationId, returnType: 'GSTR-1', month }),
			owner,
		);
	/** The delivery challans in table 13 of a month's GSTR-1, worked out now: from, to and how many. */
	const listed = async (month: string) => {
		const worked = await prepared(month);
		const { doc_issue } = worked.portal as {
			doc_issue?: { doc_det: Array<{ docs: Array<{ from: string; to: string; totnum: number }> }> };
		};
		return (doc_issue?.doc_det ?? [])
			.flatMap(({ docs }) => docs)
			.filter(({ from }) => from.startsWith('DC/'))
			.map(({ from, to, totnum }) => [from, to, totnum]);
	};
	/** Every return as it is kept: the filings, and the drafts with their figures and steps. */
	const returnsKept = async () => ({
		filed: await GstReturnModel.find().sort({ _id: 1 }).lean(),
		drafts: await GstReturnDraftModel.find().sort({ _id: 1 }).lean(),
	});
	/** Whether a draft says that the books moved since it was prepared, and what its next step answers. */
	const says = async (draft: GstReturnDraft) => {
		const returns = service(app, GstReturnsController);
		const { changed } = await returns.changes(draft.id);
		if (!changed) return 'the same';
		await expect(
			returns.step(draft.id, GstReturnStep.parse({ to: 'checked', version: draft.version }), owner),
		).rejects.toMatchObject({ response: { message: 'gst_return_figures_changed' } });
		return 'changed';
	};

	it('is its own month’s while that is open, and the next open one once it is filed, in one return only', async () => {
		shop.today('2026-11-28');
		const [first] = await leaves(0, '2026-11-28');
		// Printed when the first parcel leaves, it knows of one more: the pieces still to go.
		expect(first).toMatchObject({ date: '2026-11-28', parcelNo: 1, parcelsOf: 2 });
		expect(await line(first?.number)).not.toHaveProperty('reportedIn');

		await new MongoGstReturnRepository().insert(
			GstReturnFiling.parse({
				gstRegistrationId,
				gstin: ONE_STORE_GSTIN,
				returnType: 'GSTR-1',
				month: '2026-11',
				arn: 'AA1911262345678',
				filedOn: '2026-12-11',
				at: '2026-12-11T06:00:00.000Z',
			}),
		);
		shop.today('2026-12-14');
		const [second] = await leaves(1, '2026-11-29');
		const [third] = await leaves(2, '2026-12-12');
		// The challan keeps the day the goods left; its line in the register says which return lists it.
		expect(second?.date).toBe('2026-11-29');
		expect(await line(second?.number)).toMatchObject({ day: '2026-11-29', reportedIn: '2026-12' });
		expect(await line(third?.number)).toMatchObject({ day: '2026-12-12' });
		expect(await line(third?.number)).not.toHaveProperty('reportedIn');

		expect(await listed('2026-12')).toEqual([[second?.number, third?.number, 2]]);
	});

	it('keeps neither the number nor its return when the parcel is refused after all', async () => {
		const before = await IssuedNumberModel.countDocuments({ series: 'deliveryChallan' });
		await expect(
			leaves(1, '2026-11-29', () => {
				throw new Error('refused');
			}),
		).rejects.toThrow('refused');
		expect(await IssuedNumberModel.countDocuments({ series: 'deliveryChallan' })).toBe(before);
	});

	it('rewrites no return: a draft it joins says that its figures moved, and an approved one is passed over', async () => {
		const draft = await prepared('2026-12');
		expect(await says(draft)).toBe('the same');
		const before = await returnsKept();
		const [late] = await leaves(1, '2026-11-30');
		expect(await line(late?.number)).toMatchObject({ day: '2026-11-30', reportedIn: '2026-12' });
		// November's filing and December's draft are as they were; the draft can't go on until it is prepared again.
		expect(await returnsKept()).toEqual(before);
		expect(await says(draft)).toBe('changed');

		const again = await prepared('2026-12');
		expect(await says(again)).toBe('the same');
		const drafts = new MongoGstReturnDraftRepository();
		await drafts.save(
			{ ...again, status: 'approved', approvedBy: owner.userId, approvedAt: new Date().toISOString() },
			again.version,
		);
		const approved = await returnsKept();
		shop.today('2027-01-05');
		const [later] = await leaves(1, '2026-12-30');
		expect(await line(later?.number)).toMatchObject({ day: '2026-12-30', reportedIn: '2027-01' });
		expect(await returnsKept()).toEqual(approved);
	});

	it('is told its return by the release step when it was numbered before the rule, and no return is rewritten', async () => {
		const step = () => DATA_MIGRATIONS.find(({ id }) => id === '0148-challans-in-no-return')?.up();
		// As it was kept before: keyed on 5 January for 30 December, after December's GSTR-1 was approved.
		const old = await IssuedNumberModel.findOne({ series: 'deliveryChallan', reportedIn: '2027-01' }).lean();
		await IssuedNumberModel.updateOne({ _id: old?._id }, { $unset: { reportedIn: 1 } });
		const draft = await prepared('2027-01');
		expect(await says(draft)).toBe('the same');
		const before = await returnsKept();

		expect(await step()).toBe(
			`1 delivery challan entered after the GSTR-1 of the month was closed, now in table 13 of a later one: ${old?.number} (2026-12-30) in 2027-01`,
		);
		expect(await line(old?.number)).toMatchObject({ day: '2026-12-30', reportedIn: '2027-01' });
		expect(await returnsKept()).toEqual(before);
		expect(await says(draft)).toBe('changed');
		expect(await listed('2027-01')).toEqual([[old?.number, old?.number, 1]]);

		const told = await returnsKept();
		expect(await step()).toBe('no delivery challan is missing from a GSTR-1');
		expect(await returnsKept()).toEqual(told);
	});
});
