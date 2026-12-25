import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { DATA_MIGRATIONS, MongoPaymentVoucherRepository } from '@saha-textile/adapters-db-mongo';
import { TdsChallanWrite } from '@saha-textile/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { TdsService } from '../src/ledger/tds.service';
import { SelfInvoicesService } from '../src/self-invoices/self-invoices.service';
import { bootOn, canRun, gstin, owner, refusal, rs, service, shutDown } from './accuracy/boot';
import { TwoAccounts } from './accuracy/two-accounts';

/**
 * TDS challans by line of the section and class of payee, on the whole API and a replica set: real bills paid with
 * their TDS, real challans from the bank, the 26Q working and the books after each step. Worked by hand:
 *
 *   a contractor company's ₹40,000 at 2% = ₹800; a contractor firm's ₹50,000 at 2% = ₹1,000; a person's rent of ₹60,000
 *   at 10% = ₹6,000; all under section 393 and all of November 2026: ₹7,800.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_tds_lines_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/tds-challan-lines-replica-set.test.ts
 */
const DATABASE = 'saha_textile_tds_lines_test';
const PAID = '2026-11-20';
const NOW = '2026-12-05';
const MONTH = '2026-11';

describe.skipIf(!canRun())('a TDS challan pays its own line of the section', { timeout: 90_000 }, () => {
	let app: NestFastifyApplication;
	let shop: TwoAccounts;
	const payees: Record<string, string> = {};
	const tds = () => service(app, TdsService);
	const payable = async () =>
		(await tds().payable())
			.filter((r) => r.month === MONTH)
			.map((r) => [r.line?.code ?? null, r.payee, r.deductedINR, r.paidINR]);
	const on26q = async () =>
		Object.fromEntries(
			(await tds().quarter('2026-Q3')).map((r) => [
				Object.entries(payees).find(([, id]) => id === r.supplierId)?.[0],
				`${r.line} ${r.challan?.cin ?? 'none'}`,
			]),
		);
	const write = (line: string, payee: 'company' | 'others', amountINR: number, cin: string) =>
		TdsChallanWrite.parse({
			month: MONTH,
			code: '393',
			line,
			payee,
			amountINR,
			paidOn: NOW,
			cin,
			paidFromLedgerId: shop.bankId,
		});
	const pay = (...args: Parameters<typeof write>) => tds().challan(write(...args), owner);
	/** What TDS payable holds in the books, and what its rows say is still owed: always the same. */
	const owedInBooks = async () => {
		const booked = 0 - ((await shop.trial(NOW))['tds_payable'] ?? 0);
		const rows = await tds().payable();
		expect(booked).toBe(rs(rows.reduce((sum, r) => sum + r.deductedINR - r.paidINR, 0)));
		return booked / 100;
	};
	const paidWithTds = async (name: string, pan: string, key: string, baseINR: number, tdsINR: number) => {
		payees[name] = await shop.business({ legalName: name, pan, gstin: gstin('19', pan) }, null);
		const bill = await shop.bill(payees[name], baseINR, '2026-11-10');
		await shop.payBill(bill.id, baseINR * 1.18 - tdsINR, PAID, { tds: { key, baseINR } });
	};

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		vi.useFakeTimers({ toFake: ['Date'] });
		shop = new TwoAccounts(app);
		await shop.setUp('2026-04-01', PAID);
		// The key that lets a CIN stand once for each line, as the release builds it.
		await DATA_MIGRATIONS.find((step) => step.id.startsWith('0138'))?.up();
		// A firm deducts whatever its turnover was.
		await paidWithTds('company', 'AABCN2001K', 'contractor_other_payment', 40_000, 800);
		await paidWithTds('firm', 'AABFN2002K', 'contractor_other_payment', 50_000, 1_000);
		await paidWithTds('landlord', 'ABCPN2003K', 'rent_building', 60_000, 6_000);
	}, 240_000);
	beforeEach(() => shop.today(NOW));
	afterAll(async () => {
		vi.useRealTimers();
		await shutDown(app);
	});

	it('names the right challan for rent and for a contractor of one month, whichever was paid first', async () => {
		expect(await payable()).toEqual([
			['1009', 'others', 6_000, 0],
			['1024', 'company', 800, 0],
			['1024', 'others', 1_000, 0],
		]);
		expect(await owedInBooks()).toBe(7_800);
		// The contractor's challan is recorded for its line only, though the month owes ₹7,800 under 393.
		expect(await refusal(pay('1024', 'company', 6_000, 'HDFC 1'))).toBe('tds_challan_over_due');
		expect(
			await refusal(
				tds().challan({ ...write('1009', 'others', 1, 'HDFC 1'), line: undefined, payee: undefined }, owner),
			),
		).toBe('tds_challan_line_needed');
		const rent = await pay('1009', 'others', 6_000, 'HDFC 1');
		expect(await owedInBooks()).toBe(1_800);
		// The company payees' challan, and one bank challan for everyone else: the rent's CIN, for another line.
		await pay('1024', 'company', 800, 'HDFC 2');
		await pay('1024', 'others', 1_000, 'HDFC 1');
		expect(await on26q()).toEqual({ company: '1024 HDFC 2', firm: '1024 HDFC 1', landlord: '1009 HDFC 1' });
		expect(await owedInBooks()).toBe(0);
		expect((await tds().payable()).filter((r) => r.month === MONTH && r.paidINR < r.deductedINR)).toEqual([]);

		// The rent's challan undone frees the rent alone; recorded again, it is named again.
		await tds().undoChallan(rent.id, { reason: 'Wrong bank', on: NOW } as never, owner);
		expect(await on26q()).toEqual({ company: '1024 HDFC 2', firm: '1024 HDFC 1', landlord: '1009 none' });
		expect(await owedInBooks()).toBe(6_000);
		await pay('1009', 'others', 6_000, 'HDFC 1');
		expect(await owedInBooks()).toBe(0);
		// Put back for the next case.
		for (const row of await tds().payable())
			for (const challan of row.challans)
				await tds().undoChallan(challan.id as string, { reason: 'next case', on: NOW } as never, owner);
		expect(await owedInBooks()).toBe(7_800);
	});

	it('two presses, and two lines of one bank challan, at the same moment end with each line paid once', async () => {
		const ended = await raceAtOnce(4, async (index: number): Promise<void> => {
			await (index % 2 ? pay('1009', 'others', 6_000, 'HDFC 9') : pay('1024', 'company', 800, 'HDFC 9'));
		});
		for (const result of ended) if (!result.ok) throw result.error;
		expect(await payable()).toEqual([
			['1009', 'others', 6_000, 6_000],
			['1024', 'company', 800, 800],
			['1024', 'others', 1_000, 0],
		]);
		expect(await on26q()).toEqual({ company: '1024 HDFC 9', firm: '1024 none', landlord: '1009 HDFC 9' });
		expect(await owedInBooks()).toBe(1_000);
	});

	it('leaves the other line alone when a payment is taken back after its challan', async () => {
		// The rent's payment was recorded wrongly: its ₹6,000 of TDS goes, its challan keeps ₹6,000 to spare, and the firm's
		// ₹1,000 still waits for a challan of its own.
		const papers = service(app, SelfInvoicesService);
		const paid = (await new MongoPaymentVoucherRepository().forSupplier(payees['landlord'] as string))[0];
		await papers.cancelPaymentVoucher(paid?.id as string, { reason: 'Paid by the other company' }, owner);
		expect(await payable()).toEqual([
			['1009', 'others', 0, 6_000],
			['1024', 'company', 800, 800],
			['1024', 'others', 1_000, 0],
		]);
		expect(await on26q()).toEqual({ company: '1024 HDFC 9', firm: '1024 none' });
		expect(await owedInBooks()).toBe(-5_000);
		await pay('1024', 'others', 1_000, 'HDFC 10');
		expect((await on26q())['firm']).toBe('1024 HDFC 10');
	});
});
