import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	BusinessWrite,
	type PartyOpening,
	PartyOpeningWrite,
	type SupplierMsme,
	SupplierWrite,
} from '@saha-textile/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { PartyOpeningsService } from '../src/party-openings/party-openings.service';
import { WorklistService } from '../src/payroll/worklist';
import { SmallSuppliersService } from '../src/purchasing/small-suppliers.service';
import { SuppliersService } from '../src/purchasing/suppliers.service';
import { BooksReportsService } from '../src/reports/books-reports.service';
import { SmallSupplierDuesService } from '../src/reports/small-supplier-dues';
import { OWNER_ID, bootOn, canRun, key, owner, rs, service, shutDown } from './accuracy/boot';
import { buy } from './accuracy/buying';
import { addCatalogue, CATALOGUE } from './accuracy/catalogue';
import { TwoAccounts } from './accuracy/two-accounts';

/**
 * The time the law gives to pay a micro or small supplier (MSMED Act 2006, section 15), on the whole API and a replica
 * set (owner, 25 Dec 2026). Every day is counted by hand beside its case. Nothing of it is posted: the books agree
 * before and after (`TwoAccounts.agree`).
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_small_suppliers_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/small-suppliers-replica-set.test.ts
 */
const TODAY = '2026-11-20';
const MICRO: SupplierMsme = {
	udyam: 'UDYAM-WB-10-0012345',
	size: 'micro',
	activity: 'manufacturer',
	agreedDays: null,
};

describe.skipIf(!canRun())('the last legal day to pay a small supplier', { timeout: 90_000 }, () => {
	let app: NestFastifyApplication;
	let shop: TwoAccounts;
	let biz = '';
	let opening: PartyOpening;
	const suppliers = () => service(app, SuppliersService);
	const read = (id = biz) => service(app, SmallSuppliersService).ofSupplier(id);
	const todo = async () =>
		(await service(app, WorklistService).rows(owner)).filter((row) => row.kind === 'pay_by_law');
	const answer = async (msme: SupplierMsme | null) => {
		shop.minute();
		return suppliers().update(biz, SupplierWrite.parse({ ...(await suppliers().get(biz)), msme }), OWNER_ID);
	};
	beforeAll(async () => {
		app = await bootOn('saha_textile_small_suppliers_test');
		vi.useFakeTimers({ toFake: ['Date'] });
		shop = new TwoAccounts(app);
		await shop.setUp('2026-04-01', TODAY);
		await addCatalogue();
	}, 240_000);
	beforeEach(() => shop.today(TODAY));
	afterAll(async () => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		await shutDown(app);
	});

	it('gives no day until somebody has asked the supplier, and the year-end list names it', async () => {
		biz = await shop.business({}, null);
		await buy(app, {
			supplierId: biz,
			locationId: shop.storeId,
			number: 'NW/1',
			date: '2026-11-01',
			lines: [{ variantId: CATALOGUE.tant.variantId, quantity: 10, unitPriceINR: 1_000 }],
		});
		await shop.bill(biz, 20_000, '2026-11-10');
		opening = await service(app, PartyOpeningsService).add(
			biz,
			PartyOpeningWrite.parse({
				requestKey: key(),
				side: 'payable',
				kind: 'bill',
				number: 'OLD/7',
				date: '2026-02-10',
				dueOn: '2026-02-25',
				amountINR: 5_000,
			}),
			owner,
		);
		expect(await read()).toEqual({ cover: 'not_asked', papers: [], lateINR: 0 });
		expect(await todo()).toEqual([]);
		// ₹10,500 of sarees with 5% GST, ₹23,600 of repairs with 18%, ₹5,000 from before the books.
		const report = await service(app, SmallSupplierDuesService).report({ year: '2026-27' });
		expect(report).toMatchObject({ asAt: TODAY, rows: [], totals: { lateINR: 0, withinINR: 0 } });
		expect(report.notAsked).toEqual([{ supplierId: biz, supplierName: expect.any(String), leftINR: 39_100 }]);
	});

	it('gives each unpaid bill its day once they are saved as a micro enterprise', async () => {
		await answer(MICRO);
		const { cover, papers, lateINR } = await read();
		expect(cover).toBe('covered');
		expect(papers.map((p) => [p.kind, p.on, p.state, p.daysLate, p.leftINR])).toEqual([
			// 10 February and 15 days: 25 February, 268 days ago.
			['openingBill', '2026-02-25', 'late', 268, 5_000],
			// Goods of 1 November: 16 November, 4 days ago.
			['purchaseEntry', '2026-11-16', 'late', 4, 10_500],
			// A bill of 10 November: 25 November, in 5 days.
			['expenseBill', '2026-11-25', 'near', 0, 23_600],
		]);
		expect(lateINR).toBe(15_500);
		// Saved on the Businesses form, which does not ask, the answer stays.
		const now = await shop.businesses.get(biz);
		await shop.businesses.update(
			biz,
			BusinessWrite.parse({
				...now,
				sellsToUs: true,
				supplier: { paymentTermsDays: 21, usesItemCodes: false },
				customer: { zoneId: 'zone_retail', creditLimitINR: 500_000, creditDays: 30 },
			}),
			OWNER_ID,
			true,
			true,
		);
		expect(await suppliers().get(biz)).toMatchObject({ paymentTermsDays: 21, msme: MICRO });
	});

	it('puts them on the worklist, each opened at its bill, and the year-end list agrees with the ageing', async () => {
		const [late, soon, old] = await todo().then((rows) => [
			rows.find((row) => row.id.startsWith('pay_by_law:purchaseEntry')),
			rows.find((row) => row.id.startsWith('pay_by_law:expenseBill')),
			rows.find((row) => row.id.startsWith('pay_by_law:openingBill')),
		]);
		expect(late).toMatchObject({ params: { number: 'NW/1', amount: 10_500, day: '2026-11-16', late: 4 } });
		expect(late?.open.path[0]).toBe('/purchase-entries');
		expect(soon).toMatchObject({ params: { amount: 23_600, day: '2026-11-25', late: 0 } });
		expect(old?.open.path).toEqual(['/suppliers', biz]);

		const report = await service(app, SmallSupplierDuesService).report({ year: '2026-27' });
		expect(report.rows.map((row) => [row.on, row.leftINR, row.late])).toEqual([
			['2026-02-25', 5_000, true],
			['2026-11-16', 10_500, true],
			['2026-11-25', 23_600, false],
		]);
		expect(report.totals).toEqual({ lateINR: 15_500, withinINR: 23_600 });
		expect(report.incomeTax?.code).toBe('37(2)(g)');
		expect(report.notAsked).toEqual([]);
		const ageing = await service(app, BooksReportsService).ageing('suppliers');
		expect(ageing.rows.find((row) => row.partyId === biz)?.total).toBe(rs(39_100));
		expect((await shop.agree([biz], TODAY))[biz]).toEqual({ owesUs: 0, weOwe: 39_100 });
	});

	it('reads the 31 March before as its books stood: the old bill was past its day, under the 1961 Act', async () => {
		const before = await service(app, SmallSupplierDuesService).report({ year: '2025-26' });
		expect(before).toMatchObject({ asAt: '2026-03-31', totals: { lateINR: 5_000, withinINR: 0 } });
		// 25 February to 31 March: 34 days.
		expect(before.rows.map((row) => [row.id, row.daysLate])).toEqual([[opening.id, 34]]);
		expect(before.incomeTax?.code).toBe('43B(h)');
	});

	it('counts the days agreed in writing, never more than the law’s most, and lets go of a bill once it is paid', async () => {
		await answer({ ...MICRO, agreedDays: 60 });
		// 45 days, the most the law allows: 1 November to 16 December.
		const agreed = await read();
		expect(agreed.papers.find((p) => p.kind === 'purchaseEntry')).toMatchObject({
			on: '2026-12-16',
			basis: 'most_allowed',
			state: 'open',
		});
		const bill = agreed.papers.find((p) => p.kind === 'expenseBill');
		await shop.payBill(String(bill?.id), 23_000, TODAY);
		expect((await read()).papers.find((p) => p.kind === 'expenseBill')).toMatchObject({ leftINR: 600 });
		await shop.payBill(String(bill?.id), 600, TODAY);
		expect((await read()).papers.map((p) => p.kind)).toEqual(['openingBill', 'purchaseEntry']);
		expect((await shop.agree([biz], TODAY))[biz]).toEqual({ owesUs: 0, weOwe: 15_500 });
	});

	it('gives none to a medium enterprise, a trader or one with no registration', async () => {
		for (const [msme, cover] of [
			[{ ...MICRO, size: 'medium' as const }, 'size'],
			[{ ...MICRO, activity: 'trader' as const }, 'activity'],
			[null, 'not_registered'],
		] as const) {
			await answer(msme);
			expect(await read()).toEqual({ cover, papers: [], lateINR: 0 });
		}
		expect(await todo()).toEqual([]);
		const report = await service(app, SmallSupplierDuesService).report({ year: '2026-27' });
		expect([report.rows, report.notAsked]).toEqual([[], []]);
	});
});
