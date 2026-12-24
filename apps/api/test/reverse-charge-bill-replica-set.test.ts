import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { type ExpenseBill, ExpenseBillPayWrite, ExpenseBillWrite } from '@saha-textile/contracts';
import { MongoSelfInvoiceRepository } from '@saha-textile/adapters-db-mongo';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { ExpenseBillsService } from '../src/expense-bills/expense-bills';
import { bootOn, type Books, canRun, owner, refusal, rs, service, shutDown } from './accuracy/boot';
import { oneStore, supplierOf } from './accuracy/one-store';

/**
 * Audit A-03 on the real books: rent billed by a landlord with no GSTIN, posted twice at the same moment, paid and
 * cancelled. One bill, one self-invoice, the GST payable by us once, and the landlord owed the rent alone.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_s28_rcm_test -- pnpm --filter @saha-textile/api exec vitest run test/reverse-charge-bill-replica-set.test.ts
 */
const TODAY = '2026-11-20';
const DATABASE = 'saha_textile_s28_rcm_test';

describe.skipIf(!canRun())('a landlord with no GSTIN bills the rent', () => {
	let app: NestFastifyApplication;
	let books: Books;
	let storeId = '';
	let landlord = '';
	const bills = () => service(app, ExpenseBillsService);
	const invoices = new MongoSelfInvoiceRepository();

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date(`${TODAY}T06:00:00.000Z`));
		({ books, storeId } = await oneStore(app, '2026-04-01'));
		landlord = (await supplierOf(app, 'Dilip Bose')).id;
	}, 180_000);
	afterAll(async () => {
		vi.useRealTimers();
		await shutDown(app);
	});

	const rent = (billNumber: string, answer: { ruleKey: string | null; reason?: string } | null, billDate = TODAY) =>
		bills().create(
			ExpenseBillWrite.parse({
				supplierId: landlord,
				billNumber,
				billDate,
				locationId: storeId,
				lines: [
					{
						expenseLedgerId: books.ledgerId('Rent'),
						what: 'Shop rent',
						taxableINR: 30_000,
						gstRatePct: 0,
						...(answer ? { reverseCharge: answer } : {}),
					},
				],
			}),
		);

	it('is asked about before it posts, and posts at nothing once it is said why it is not under reverse charge', async () => {
		const draft = await rent('DB/1', null);
		expect(await refusal(bills().post(draft.id, owner))).toBe('expense_bill_reverse_charge_ask');
		const none = await rent('DB/2', { ruleKey: null, reason: 'Hire of a billing machine' });
		const posted = await bills().post(none.id, owner);
		expect(posted).toMatchObject({ reverseCharge: false, totalINR: 30_000, igstINR: 0 });
		expect(await books.trial(TODAY)).toEqual({ Rent: rs(30_000), Suppliers: rs(-30_000) });
		await bills().cancel(none.id, 'Typed for the test', owner);
		expect(await books.trial(TODAY)).toEqual({});
	});

	it('makes one self-invoice however many times Post is pressed, owes the rent alone, and is late by its days', async () => {
		// A bill of 1 October entered on 20 November: past the days a self-invoice is due in, its tax in November.
		const draft = await rent('DB/3', { ruleKey: 'shop_rent' }, '2026-10-01');
		const runs = await raceAtOnce(2, () => bills().post(draft.id, owner));
		expect(runs.filter((run) => run.ok)).toHaveLength(1);
		const bill = (runs.find((run) => run.ok) as { value: ExpenseBill }).value;
		expect(bill).toMatchObject({ reverseCharge: true, totalINR: 30_000, cgstINR: 2_700, sgstINR: 2_700 });
		const made = await invoices.issuedForGstin('gst_one', '2026-11-01', '2026-11-30');
		expect(made).toHaveLength(1);
		expect(made[0]).toMatchObject({
			id: bill.selfInvoiceId,
			expenseBillId: bill.id,
			date: TODAY,
			receivedOn: '2026-10-01',
			late: true,
			taxableINR: 30_000,
			cgstINR: 2_700,
			sgstINR: 2_700,
			igstINR: 0,
			totalINR: 35_400,
			rule: { key: 'shop_rent', ratePercent: 18 },
		});
		expect(made[0]?.importOfServices).toBeUndefined();
		// The rent on the bill's day, the tax on the day the self-invoice was made.
		expect(await books.trial('2026-10-31')).toEqual({ Rent: rs(30_000), Suppliers: rs(-30_000) });
		expect(await books.trial(TODAY)).toEqual({
			Rent: rs(30_000),
			Suppliers: rs(-30_000),
			'Input GST (reverse charge)': rs(5_400),
			'GST payable on reverse charge': rs(-5_400),
		});
		// Paid on the GST payment voucher; then it cannot be cancelled from under its payment.
		const pay = ExpenseBillPayWrite.parse({
			amountINR: 30_000,
			paidOn: TODAY,
			mode: 'bank_transfer',
			reference: 'UTR1',
			version: bill.version,
		});
		const { voucher } = await bills().pay(bill.id, pay, owner);
		expect(voucher.paper).toBe('paymentVoucher');
		expect(await refusal(bills().cancel(bill.id, 'Entered twice', owner))).toBe('expense_bill_paid');
	});

	it('takes the tax back with the bill when it is cancelled, once', async () => {
		const before = await books.trial(TODAY);
		const bill = await bills().post((await rent('DB/4', { ruleKey: 'shop_rent' })).id, owner);
		const runs = await raceAtOnce(2, () => bills().cancel(bill.id, 'Entered twice', owner));
		expect(runs.filter((run) => run.ok)).toHaveLength(1);
		expect(await books.trial(TODAY)).toEqual(before);
		expect(await invoices.get(bill.selfInvoiceId as string)).toMatchObject({ status: 'cancelled' });
	});
});
