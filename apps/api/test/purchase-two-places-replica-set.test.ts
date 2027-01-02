import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	Gstr2bImportWrite,
	GstOpeningWrite,
	GstReturnFilingWrite,
	GstReturnPrepare,
	PeriodLockWrite,
} from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { GstOpeningService } from '../src/gst/gst-opening.service';
import { GstReturnsService } from '../src/gst/gst-returns.service';
import { Gstr2bService } from '../src/gst/gstr2b.service';
import { LedgerService } from '../src/ledger/ledger.service';
import { PurchaseEntriesService } from '../src/purchasing/purchase-entries.service';
import { bootOn, type Books, canRun, gstin, owner, rs, service, shutDown } from './accuracy/boot';
import { buy } from './accuracy/buying';
import { addCatalogue, CATALOGUE } from './accuracy/catalogue';
import { ONE_STORE_GSTIN, oneStore, supplierOf } from './accuracy/one-store';

/**
 * A supplier's bill entered late, on the real books: on 8 May 2026 a bill of 28 April whose goods came on 29 April, 5
 * sarees at ₹1,000 with 5% GST (₹125 each half). April's accounts are open and its GST return is filed. The form, the
 * vouchers and the returns say the same two places: 29 April in the books, May's return for the credit.
 *
 *   bash .claude/audit-verdict-23dec/dbtest.sh saha_textile_s68_two_places_test pnpm --filter @saha-textile/api exec vitest run test/purchase-two-places-replica-set.test.ts
 */
const PAN = 'AAACP1234A';
const WEAVER = gstin('19', PAN);

describe.skipIf(!canRun())('the two places of a bill entered late', { timeout: 60_000 }, () => {
	let app: NestFastifyApplication;
	let books: Books;
	let locationId = '';
	let gstRegistrationId = '';
	let supplierId = '';
	const kept: Record<string, string> = {};
	const at = (day: string) => vi.setSystemTime(new Date(`${day}T06:00:00.000Z`));
	const entries = () => service(app, PurchaseEntriesService);
	const said = (billDate: string, goodsReceivedOn: string, over: Record<string, unknown> = {}) =>
		entries().twoPlaces({ billDate, goodsReceivedOn, supplierId, locationId, ...over }, owner);
	const onBill = async (number: string) => (await entries().get(kept[number] as string, owner)).twoPlaces;

	beforeAll(async () => {
		app = await bootOn('saha_textile_s68_two_places_test');
		vi.useFakeTimers({ toFake: ['Date'] });
		at('2026-05-05');
		({ books, storeId: locationId, registrationId: gstRegistrationId } = await oneStore(app, '2026-04-01'));
		await addCatalogue();
		supplierId = (await supplierOf(app, 'Phulia Weavers', { kind: 'regular', gstin: WEAVER, pan: PAN })).id;
	}, 180_000);
	afterAll(async () => {
		vi.useRealTimers();
		await shutDown(app);
	});

	/** The month's 2B with these bills of ₹5,000 at 5%, and its two returns filed. */
	const close = async (
		month: string,
		filedOn: string,
		bills: readonly (readonly [number: string, day: string])[],
	) => {
		const [year, mm] = month.split('-');
		const inv = bills.map(([inum, day]) => ({
			inum,
			dt: day.split('-').reverse().join('-'),
			txval: 5_000,
			igst: 0,
			cgst: 125,
			sgst: 125,
			rev: 'N',
			itcavl: 'Y',
		}));
		const data = {
			gstin: ONE_STORE_GSTIN,
			rtnprd: `${mm}${year}`,
			gendt: `14-${mm}-${year}`,
			docdata: { b2b: inv.length ? [{ ctin: WEAVER, trdnm: 'Phulia Weavers', inv }] : [] },
		};
		await service(app, Gstr2bService).import(Gstr2bImportWrite.parse({ gstRegistrationId, file: { data } }), owner);
		for (const returnType of ['GSTR-1', 'GSTR-3B'] as const) {
			const returns = service(app, GstReturnsService);
			let draft = await returns.prepare(GstReturnPrepare.parse({ gstRegistrationId, returnType, month }), owner);
			expect(draft.problems).toEqual([]);
			for (const to of ['checked', 'approved'] as const)
				draft = await returns.step(draft.id, { to, version: draft.version }, owner);
			await service(app, LedgerService).markFiled(
				GstReturnFilingWrite.parse({ gstRegistrationId, returnType, month, arn: 'AA1905261234567', filedOn }),
				owner,
			);
		}
	};
	const bought = async (number: string) => {
		const { entry } = await buy(app, {
			supplierId,
			locationId,
			number,
			date: '2026-04-28',
			goodsReceivedOn: '2026-04-29',
			lines: [{ variantId: CATALOGUE.tant.variantId, quantity: 5, unitPriceINR: 1_000 }],
		});
		kept[number] = entry.id;
	};
	const LATE = { booksOn: '2026-04-29', booksOpen: true, creditIn: '2026-05', filedMonth: '2026-04' };

	it('says them before the bill is saved, and again when another day is picked', async () => {
		expect(await said('2026-04-28', '2026-04-29')).toEqual({ ...LATE, creditIn: '2026-04', filedMonth: null });
		await service(app, GstOpeningService).record(
			GstOpeningWrite.parse({
				gstRegistrationId,
				month: '2026-04',
				basis: 'none',
				lastPeriod: null,
				credit: { igst: 0, cgst: 0, sgst: 0 },
				toReclaim: { igst: 0, cgst: 0, sgst: 0 },
				expectedUpdatedAt: null,
			}),
			owner,
		);
		await close('2026-04', '2026-05-05', []);

		at('2026-05-08');
		expect(await said('2026-04-28', '2026-04-29')).toEqual(LATE);
		expect(await said('2026-04-28', '2026-05-02')).toEqual({ ...LATE, booksOn: '2026-05-02', filedMonth: null });
		expect(await said('2026-04-28', '2026-04-29', { supplierId: undefined })).toEqual({
			...LATE,
			creditIn: null,
			filedMonth: null,
		});
		expect(await said('2026-04-28', '2026-05-09')).toBeNull();
	});

	it('posts it to those two places, and the bill goes on saying them', async () => {
		await bought('PW/1');
		await bought('PW/2');
		expect(await onBill('PW/1')).toEqual(LATE);
		// Two bills: goods of ₹10,000 and ₹10,500 owed on 29 April; the ₹500 of GST is ours to claim from 1 May.
		expect(await books.trial('2026-04-30')).toEqual({
			'Stock in hand': rs(10_000),
			'GST input awaiting claim': rs(500),
			Suppliers: -rs(10_500),
		});
		expect(await books.trial('2026-05-01')).toEqual({
			'Stock in hand': rs(10_000),
			'Input CGST': rs(250),
			'Input SGST': rs(250),
			Suppliers: -rs(10_500),
		});
	});

	it('names the return that claimed it, and the next one for a bill the portal has not shown yet', async () => {
		at('2026-06-05');
		await close('2026-05', '2026-06-05', [['PW/1', '2026-04-28']]);
		expect(await onBill('PW/1')).toEqual(LATE);
		expect(await onBill('PW/2')).toEqual({ ...LATE, creditIn: '2026-06' });
	});

	it('says the day without the open month once April is locked', async () => {
		await service(app, LedgerService).lockPeriods(
			PeriodLockWrite.parse({
				months: ['2026-04'],
				parts: ['purchases'],
				state: 'locked',
				reason: 'April closed',
			}),
			owner,
		);
		expect(await onBill('PW/1')).toEqual({ ...LATE, booksOpen: false });
		// A third one can't go there any more: the window offers another day when it is posted.
		expect(await said('2026-04-28', '2026-04-29')).toEqual({
			booksOn: null,
			booksOpen: false,
			creditIn: '2026-06',
			filedMonth: '2026-04',
		});
	});
});
