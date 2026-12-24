import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { MongoSupplierRepository } from '@saha-textile/adapters-db-mongo';
import { ExpenseBillWrite, PaymentVoucherCancel, SupplierAdvanceWrite, SupplierWrite } from '@saha-textile/contracts';
import { istDay } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { ExpenseBillsService } from '../src/expense-bills/expense-bills';
import { PREPAID_EXPENSES, SupplierPrepaymentsService } from '../src/expense-bills/supplier-prepayments';
import { LedgerService } from '../src/ledger/ledger.service';
import { SuppliersService } from '../src/purchasing/suppliers.service';
import { SelfInvoicesService } from '../src/self-invoices/self-invoices.service';
import { bootOn, type Books, canRun, key, OWNER_ID, owner, refusal, rs, service, shutDown } from './accuracy/boot';
import { oneStore } from './accuracy/one-store';

/**
 * A supplier's money paid ahead, used twice at the same moment on the real books (R2-13): one advance and two bills, one
 * recharge and two uses, an advance cancelled while a bill is set against it, a recharge bill cancelled while it is
 * used; and each of the two forms sent twice. The money is used once, and what is held never goes below nothing. A set-off
 * and a use undone turn their entries round once, with the bill and the supplier put right.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_supplier_prepayments_test -- pnpm --filter @saha-textile/api exec vitest run test/supplier-prepayments-once-replica-set.test.ts
 */
const DATABASE = 'saha_textile_supplier_prepayments_test';
const DAY = '2026-05-10';

describe.skipIf(!canRun())('a supplier’s money paid ahead, used twice at once', () => {
	let app: NestFastifyApplication;
	let books: Books;
	let storeId = '';
	let bankId = '';
	let prepaidId = '';
	const prepayments = () => service(app, SupplierPrepaymentsService);
	const bills = () => service(app, ExpenseBillsService);

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		({ books, storeId, bankId } = await oneStore(app, '2026-04-01'));
		prepaidId = await service(app, LedgerService).ensureRoleLedger(...PREPAID_EXPENSES, OWNER_ID);
		await books.load();
	}, 900_000);
	afterAll(async () => shutDown(app));

	const supplier = async (name: string, over: Record<string, unknown> = {}) =>
		(
			await service(app, SuppliersService).create(
				SupplierWrite.parse({
					legalName: name,
					shortName: name,
					kind: 'unregistered',
					gstin: null,
					stateCode: '19',
					address: { line: 'Jadavpur', city: 'Kolkata', pin: '700032' },
					paymentTermsDays: 15,
					...over,
				}),
				OWNER_ID,
			)
		).id;
	const advance = (over: Partial<SupplierAdvanceWrite> = {}) =>
		SupplierAdvanceWrite.parse({
			amountINR: 10_000,
			paidOn: DAY,
			mode: 'bank_transfer',
			reference: 'UTR 55',
			paidFromLedgerId: bankId,
			requestKey: key(),
			...over,
		});
	const pay = (supplierId: string, write = advance()) =>
		prepayments().payAdvance(supplierId, write, { id: bankId }, owner);
	const billed = async (supplierId: string, billNumber: string, expenseLedgerId: string, taxableINR = 10_000) => {
		const draft = await bills().create(
			ExpenseBillWrite.parse({
				supplierId,
				billNumber,
				billDate: DAY,
				locationId: storeId,
				lines: [
					{
						expenseLedgerId,
						what: 'Courier charges',
						taxableINR,
						gstRatePct: 0,
						reverseCharge: { ruleKey: null, reason: 'Typed for the test' },
					},
				],
			}),
		);
		return bills().post(draft.id, owner);
	};
	const code = async (run: { ok: boolean; error?: unknown }) => refusal(Promise.reject(run.error));

	it('sets one advance against one of two bills, whichever comes first', async () => {
		const id = await supplier('Advance One');
		await pay(id);
		const expense = books.ledgerId('Bank charges');
		const [first, second] = [await billed(id, 'A-1', expense), await billed(id, 'A-2', expense)];
		const before = (await books.trial(DAY))['Advances to suppliers'];
		const runs = await raceAtOnce(2, (index: number) => {
			const bill = index ? second : first;
			return prepayments().setOff(bill.id, { amountINR: 10_000, date: DAY, version: bill.version }, owner);
		});
		expect(runs.filter((run) => run.ok)).toHaveLength(1);
		expect(await code(runs.find((run) => !run.ok) as never)).toBe('expense_bill_advance_short');
		expect((await books.trial(DAY))['Advances to suppliers'] ?? 0).toBe((before ?? 0) - rs(10_000));
		expect((await prepayments().view(id)).advanceHeldINR).toBe(0);
	});

	it('cancels an advance or sets a bill against it, never both', async () => {
		const id = await supplier('Advance Two');
		const paid = await pay(id);
		const bill = await billed(id, 'B-1', books.ledgerId('Bank charges'));
		const before = (await books.trial(DAY))['Advances to suppliers'] ?? 0;
		const runs = await raceAtOnce<unknown>(2, (index: number) =>
			index
				? service(app, SelfInvoicesService).cancelPaymentVoucher(
						paid.id,
						PaymentVoucherCancel.parse({ reason: 'Paid to the wrong account' }),
						owner,
					)
				: prepayments().setOff(bill.id, { amountINR: 10_000, date: DAY, version: bill.version }, owner),
		);
		expect(runs.filter((run) => run.ok)).toHaveLength(1);
		expect(['expense_bill_advance_short', 'payment_voucher_advance_used']).toContain(
			await code(runs.find((run) => !run.ok) as never),
		);
		const today = new Date().toISOString().slice(0, 10);
		expect((await books.trial(today))['Advances to suppliers'] ?? 0).toBe(before - rs(10_000));
	});

	it('undoes a set-off on the bill and the books together, once however often it is pressed (R5-10)', async () => {
		const id = await supplier('Advance Four');
		await pay(id);
		const bill = await billed(id, 'D-1', books.ledgerId('Bank charges'));
		const set = await prepayments().setOff(bill.id, { amountINR: 4_000, date: DAY, version: bill.version }, owner);
		const entryId = set.setOffs?.[0]?.journalVoucherId as string;
		const today = istDay(new Date());
		const before = await books.trial(today);
		// The voucher's own page never turns it round by itself: the bill would go on saying it is paid.
		const alone = service(app, LedgerService).reverseEntry(
			entryId,
			{ date: today, reason: 'Wrong bill', idempotencyKey: key() },
			owner,
		);
		expect(await refusal(alone)).toBe('voucher_posted_by_document');
		const undo = () =>
			prepayments().undoSetOff(bill.id, entryId, { reason: 'Wrong bill', version: set.version }, owner);
		const runs = await raceAtOnce(2, undo);
		expect(runs.some((run) => run.ok)).toBe(true);
		for (const run of runs) if (!run.ok) expect(await code(run)).toBe('expense_bill_changed');
		// Sent again after an answer that never came: the bill as it stands.
		expect(await undo()).toMatchObject({ paidINR: 0, setOffs: [] });
		const after = await books.trial(today);
		expect((after['Advances to suppliers'] ?? 0) - (before['Advances to suppliers'] ?? 0)).toBe(rs(4_000));
		expect((after['Suppliers'] ?? 0) - (before['Suppliers'] ?? 0)).toBe(rs(-4_000));
		expect((await prepayments().view(id)).advanceHeldINR).toBe(10_000);
	}, 60_000);

	it('pays an advance once for one opening of the form, and refuses the same key with another amount', async () => {
		const id = await supplier('Advance Three');
		const before = await books.trial(DAY);
		const write = advance();
		const runs = await raceAtOnce(2, () => pay(id, write));
		const answers = runs.map((run) => {
			if (!run.ok) throw run.error;
			return run.value;
		});
		answers.push(await pay(id, write));
		expect(new Set(answers.map((voucher) => voucher.number)).size).toBe(1);
		expect(await refusal(pay(id, { ...write, amountINR: 12_000 }))).toBe('supplier_advance_already_booked');
		const after = await books.trial(DAY);
		expect((after['HDFC current account'] ?? 0) - (before['HDFC current account'] ?? 0)).toBe(rs(-10_000));
		expect((await prepayments().view(id)).advanceHeldINR).toBe(10_000);
	});

	it('uses a recharge once: two uses at once, one form sent twice, and its bill cancelled meanwhile', async () => {
		const id = await supplier('Prepaid One', {
			rechargeStyle: 'prepaid',
			usedUpLedgerId: books.ledgerId('Bank charges'),
		});
		const bill = await billed(id, 'C-1', prepaidId);
		const use = (amountINR: number, requestKey = key()) =>
			prepayments().useUp(id, { amountINR, date: DAY, note: '', requestKey }, owner);
		const two = await raceAtOnce(2, () => use(7_000));
		expect(two.filter((run) => run.ok)).toHaveLength(1);
		expect(await code(two.find((run) => !run.ok) as never)).toBe('supplier_prepaid_short');
		// One form sent twice, while the supplier's own form, open since before, is saved: the uses all stay.
		const open = await new MongoSupplierRepository().findById(id);
		const same = key();
		for (const run of await raceAtOnce(2, () => use(1_000, same))) if (!run.ok) throw run.error;
		if (open) await new MongoSupplierRepository().save(open);
		expect(await refusal(use(500, same))).toBe('supplier_prepaid_already_used');
		expect(await prepayments().view(id)).toMatchObject({ prepaidINR: 2_000, used: [{}, {}] });
		expect((await books.trial(DAY))['Prepaid expenses']).toBe(rs(2_000));
		// A second recharge of ₹3,000: cancelled, or used, never both.
		const more = await billed(id, 'C-2', prepaidId, 3_000);
		const last = await raceAtOnce<unknown>(2, (index: number) =>
			index ? use(5_000) : bills().cancel(more.id, 'Entered twice', owner),
		);
		expect(last.filter((run) => run.ok)).toHaveLength(1);
		expect(['supplier_prepaid_short', 'expense_bill_prepaid_used']).toContain(
			await code(last.find((run) => !run.ok) as never),
		);
		expect((await prepayments().view(id)).prepaidINR).toBeGreaterThanOrEqual(0);
		expect(bill.status).toBe('posted');
	});

	it('undoes a use on the supplier and the books together, once however often it is pressed (R5-10)', async () => {
		const id = await supplier('Prepaid Two', {
			rechargeStyle: 'prepaid',
			usedUpLedgerId: books.ledgerId('Bank charges'),
		});
		await billed(id, 'D-2', prepaidId);
		const used = await prepayments().useUp(id, { amountINR: 2_500, date: DAY, note: '', requestKey: key() }, owner);
		const useId = used.used[0]?.id as string;
		const today = istDay(new Date());
		const before = await books.trial(today);
		const undo = () => prepayments().undoUse(id, useId, { reason: 'Wrong month' }, owner);
		for (const run of await raceAtOnce(2, undo)) if (!run.ok) throw run.error;
		expect(await undo()).toMatchObject({ prepaidINR: 10_000, used: [] });
		const after = await books.trial(today);
		expect((after['Prepaid expenses'] ?? 0) - (before['Prepaid expenses'] ?? 0)).toBe(rs(2_500));
		expect((after['Bank charges'] ?? 0) - (before['Bank charges'] ?? 0)).toBe(rs(-2_500));
	}, 60_000);
});
