import { MongoTdsRepository } from '@saha-textile/adapters-db-mongo';
import type { TdsFilingWrite } from '@saha-textile/contracts';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { TdsFilingService } from '../src/ledger/tds-filing.service';
import { SelfInvoicesService } from '../src/self-invoices/self-invoices.service';
import { bootOn, canRun, owner, rs, service, shutDown } from './accuracy/boot';
import { TwoAccounts } from './accuracy/two-accounts';

/**
 * A quarter's TDS return on the whole API and a replica set, with real bills and payments: filing it posts nothing, a
 * payment entered late and one undone are taken and listed, the correction clears the list, and the trial balance comes
 * to nothing after every step.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_tds_filing_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/tds-filing-replica-set.test.ts
 */
const DATABASE = 'saha_textile_tds_filing_test';
const QUARTER = '2026-Q3';
/** 2% of ₹50,000. */
const TDS = { key: 'contractor_other_payment', baseINR: 50_000 };

describe.skipIf(!canRun())('a quarter’s TDS return over the real books', { timeout: 90_000 }, () => {
	let app: NestFastifyApplication;
	let shop: TwoAccounts;

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		vi.useFakeTimers({ toFake: ['Date'] });
		shop = new TwoAccounts(app);
		await shop.setUp('2026-04-01', '2026-11-05');
		await shop.switches({ business_set_off: true });
	}, 240_000);
	afterAll(async () => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		await shutDown(app);
	});

	it('is filed once from two copies, keeps its figures, and lists what comes later until it is corrected', async () => {
		const [weaver, carrier] = [await shop.business(), await shop.business()];
		const everyone = [weaver, carrier];
		const [repairs, transport] = [
			await shop.bill(weaver, 100_000, '2026-11-02'),
			await shop.bill(carrier, 100_000, '2026-11-03'),
		];
		const filing = () => service(app, TdsFilingService);
		const state = () => filing().state({ quarter: QUARTER }, new Date());
		await shop.payBill(repairs.id, 40_000, '2026-11-05', { tds: TDS });
		// Paid ₹40,000 and ₹1,000 deducted, of ₹1,18,000.
		expect(await shop.left(repairs.id)).toBe(77_000);
		expect((await shop.trial('2026-11-05'))['tds_payable']).toBe(-rs(1_000));
		expect(await state()).toMatchObject({ mayFile: false, count: 1, amountINR: 1_000, filing: null });

		shop.today('2027-01-25');
		const before = await shop.trial('2027-01-25');
		const write: TdsFilingWrite = {
			quarter: QUARTER,
			filed: 0,
			receipt: '123456789012345',
			filedOn: '2027-01-25',
			acknowledgement: null,
			count: 1,
			amountINR: 1_000,
		};
		const [one, two] = await raceAtOnce(2, () => filing().mark(write, owner, new Date()));
		expect(one).toMatchObject({ ok: true, value: { filed: 1, filing: { by: 'Owner', count: 1, after: [] } } });
		expect(two).toMatchObject({ ok: true, value: { filed: 1, filing: { by: 'Owner', count: 1, after: [] } } });
		expect(await new MongoTdsRepository().filings()).toMatchObject([{ quarter: QUARTER, returns: [{ count: 1 }] }]);
		// Marking it filed is a record of what was done on the portal: nothing in the books moves.
		expect(await shop.trial('2027-01-25')).toEqual(before);

		// Eight days later: the carrier's payment of 20 December is entered, and the weaver's is cancelled.
		shop.today('2027-02-03');
		await shop.payBill(transport.id, 40_000, '2026-12-20', { tds: TDS });
		const [voucher] = (await shop.billNow(repairs.id)).paymentVouchers;
		await service(app, SelfInvoicesService).cancelPaymentVoucher(
			voucher?.id as string,
			{ reason: 'Paid to the wrong firm' },
			owner,
			new Date(),
		);
		expect([await shop.left(repairs.id), await shop.left(transport.id)]).toEqual([118_000, 77_000]);
		expect((await shop.trial('2027-02-03'))['tds_payable']).toBe(-rs(1_000));
		await shop.agree(everyone, '2027-02-03');
		const later = await state();
		expect(later.filing).toMatchObject({ filedOn: '2027-01-25', count: 1, amountINR: 1_000 });
		expect(
			later.filing?.after
				.map((row) => [row.kind, row.day, row.amountINR, row.by])
				.sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
		).toEqual([
			['deduction', '2026-12-20', 1_000, 'Owner'],
			['deduction_undone', '2026-11-05', 1_000, 'Owner'],
		]);

		const corrected = await filing().mark(
			{ ...write, filed: 1, receipt: '543210987654321', filedOn: '2027-02-03' },
			owner,
			new Date(),
		);
		expect(corrected).toMatchObject({ filed: 2, filing: { count: 1, amountINR: 1_000, after: [] } });
		await shop.agree(everyone, '2027-02-03');
	});
});
