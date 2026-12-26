import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	IssuedNumberModel,
	MongoOrderPaymentRepository,
	MongoSelfInvoiceRepository,
	MongoTdsRepository,
} from '@saha-textile/adapters-db-mongo';
import { BookPart, BusinessReceiptWrite, type LedgerEntry, PeriodLockWrite } from '@saha-textile/contracts';
import { GST_RETURNS_SET } from '@saha-textile/core-domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { AccountsTemplatesService } from '../src/accounts-templates/accounts-templates.service';
import { BusinessReceiptsService } from '../src/admin-orders/business-receipts.service';
import { SetOffBills } from '../src/business-set-off/set-off-bills';
import { SetOffOrders } from '../src/business-set-off/set-off-orders';
import { ExpenseBillsService } from '../src/expense-bills/expense-bills';
import { LedgerService } from '../src/ledger/ledger.service';
import { TdsService } from '../src/ledger/tds.service';
import { bootOn, canRun, key, owner, refusal, rs, service, shutDown } from './accuracy/boot';
import { ACTOR, TwoAccounts } from './accuracy/two-accounts';

/**
 * Set-off between a business's customer account and its supplier account, on the whole API and a replica set (owner,
 * 25 Dec 2026): after every step the trial balance comes to nothing and the ledgers, both accounts, the papers, the
 * statements and the aged lists say the same (`TwoAccounts.agree`).
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_set_off_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/business-set-off-replica-set.test.ts
 */
const DATABASE = 'saha_textile_set_off_test';
const TODAY = '2026-11-20';
const code = (result: { ok: boolean; error?: unknown }) =>
	(result.error as { response?: { issues?: { code: string }[] } } | undefined)?.response?.issues?.[0]?.code;

describe.skipIf(!canRun())('set-off between a business’s two accounts', { timeout: 90_000 }, () => {
	let app: NestFastifyApplication;
	let shop: TwoAccounts;
	const payments = new MongoOrderPaymentRepository();
	const everyone: string[] = [];
	const business = async (...args: Parameters<TwoAccounts['business']>) => {
		const id = await shop.business(...args);
		everyone.push(id);
		return id;
	};
	const agree = (day = TODAY) => shop.agree(everyone, day);
	/** Two different presses at the same moment: which of them went through; the other is told why in words. */
	const race = async (one: () => Promise<unknown>, other: () => Promise<unknown>) => {
		const ended = await raceAtOnce(
			2,
			async (index: number): Promise<void> => void (await (index ? other() : one())),
		);
		for (const result of ended)
			if (!result.ok)
				expect((result.error as { response?: unknown }).response, String(result.error)).toBeDefined();
		return ended.map((result) => result.ok);
	};

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		vi.useFakeTimers({ toFake: ['Date'] });
		shop = new TwoAccounts(app);
		await shop.setUp('2026-04-01', TODAY);
	}, 240_000);
	beforeEach(() => shop.today(TODAY));
	afterAll(async () => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		await shutDown(app);
	});

	it('is off until an Administrator turns it on: no agreement, no set-off, and the page says so', async () => {
		const biz = await business({}, null);
		await shop.bill(biz, 1_000, '2026-11-02');
		await shop.order('off', biz, 1_050);
		expect(await shop.businesses.setOffOpen()).toBe(false);
		const agreement = {
			mode: 'agreement',
			reference: 'Letter 1',
			signedOn: '2026-04-01',
			validUntil: null,
			mediaId: 'med_1',
		} as const;
		expect(await refusal(shop.businesses.setSetOff(biz, agreement, ACTOR.id))).toBe('setoff_switched_off');
		const numbers = await IssuedNumberModel.countDocuments({});
		expect(await refusal(shop.record(biz, 500))).toBe('setoff_switched_off');
		expect(await IssuedNumberModel.countDocuments({})).toBe(numbers);
		await shop.switches({ business_set_off: true });
		expect(await shop.businesses.setOffOpen()).toBe(true);
		// The switch alone allows nothing: the business needs its written agreement, or the set-off one of its own.
		expect(await refusal(shop.record(biz, 500))).toBe('setoff_notAllowed');
		expect((await shop.businesses.setSetOff(biz, agreement, ACTOR.id)).setOff.mode).toBe('agreement');
		await agree();
	});

	it('settles a bill and an invoice of the same amount, with one number everywhere', async () => {
		const biz = await business();
		const bill = await shop.bill(biz, 1_000, '2026-11-02');
		await shop.order('equal', biz, 1_180);
		const before = await shop.trial(TODAY);
		expect(await agree()).toMatchObject({ [biz]: { owesUs: 1_180, weOwe: 1_180 } });

		const row = await shop.record(biz, 1_180);
		expect(await agree()).toMatchObject({ [biz]: { owesUs: 0, weOwe: 0 } });
		const after = await shop.trial(TODAY);
		expect((after['debtors_control'] ?? 0) - (before['debtors_control'] ?? 0)).toBe(-rs(1_180));
		expect((after['creditors_control'] ?? 0) - (before['creditors_control'] ?? 0)).toBe(rs(1_180));

		const voucher = await service(app, LedgerService).voucherByKey(`businessSetOff:${row.documentId}`);
		expect(voucher).toMatchObject({ number: row.documentNumber, date: TODAY, source: { type: 'businessSetOff' } });
		expect(voucher?.lines.map((line) => line.narration)).toEqual(['Nila Traders 2', 'Nila Traders 2']);
		expect((await shop.billNow(bill.id)).businessSetOffs).toEqual([
			{ setOffId: row.documentId, number: row.documentNumber, date: TODAY, amountINR: 1_180 },
		]);
		const [paid] = await payments.listByOrder('equal');
		expect(paid).toMatchObject({
			method: 'setOff',
			amountINR: 1_180,
			reference: row.documentNumber,
			receiptNumber: null,
			receivedOn: TODAY,
		});
		expect(await shop.orderNow('equal')).toMatchObject({ paymentStatus: 'paid', balance: { dueINR: 0 } });
		expect(await refusal(shop.record(biz, 1))).toBe('setoff_nothingToSetOff');
	});

	it('takes the smaller side at most, the oldest papers first, and the rest with a second set-off', async () => {
		const biz = await business();
		const late = await shop.bill(biz, 2_000, '2026-11-05');
		const early = await shop.bill(biz, 1_000, '2026-10-05');
		await shop.order('older', biz, 1_000);
		await shop.order('newer', biz, 1_500);
		expect(await shop.setOffs.choices(biz, undefined)).toMatchObject({
			on: TODAY,
			owesUsINR: 2_500,
			weOweINR: 3_540,
			mostINR: 2_500,
			bills: [{ id: early.id, leftINR: 1_180, leftBeforeGstINR: 1_000 }, { id: late.id }],
			orders: [{ orderId: 'older', leftINR: 1_000 }, { orderId: 'newer' }],
			leftOut: [],
		});
		expect(await refusal(shop.record(biz, 2_500.01))).toBe('setoff_moreThanSmallerBalance');
		const first = await shop.record(biz, 1_200.5);
		expect([await shop.left(early.id), await shop.left(late.id)]).toEqual([0, 2_339.5]);
		expect([await shop.due('older'), await shop.due('newer')]).toEqual([0, 1_299.5]);
		await agree();
		const second = await shop.record(biz, 1_299.5);
		expect(await agree()).toMatchObject({ [biz]: { owesUs: 0, weOwe: 1_040 } });
		// The first is undone, the second stands: each paper keeps exactly its own.
		const [undone] = await shop.undo(biz, first);
		expect(undone).toMatchObject({ kind: 'reversal', amountINR: 1_200.5, reversalOf: first.id });
		expect([await shop.left(early.id), await shop.left(late.id)]).toEqual([1_180, 1_060.5]);
		expect([await shop.due('older'), await shop.due('newer')]).toEqual([1_000, 200.5]);
		expect(await agree()).toMatchObject({ [biz]: { owesUs: 1_200.5, weOwe: 2_240.5 } });
		await shop.undo(biz, second);
		expect(await agree()).toMatchObject({ [biz]: { owesUs: 2_500, weOwe: 3_540 } });
		expect(await refusal(shop.undo(biz, second))).toBe('setoff_already_reversed');
	});

	it('settles exactly the papers a person picked, and refuses picks that do not fit', async () => {
		const biz = await business();
		const one = await shop.bill(biz, 1_000, '2026-11-01');
		const two = await shop.bill(biz, 1_000, '2026-11-02');
		await shop.order('pickone', biz, 500);
		await shop.order('picktwo', biz, 700);
		const bill = (id: string, amountINR: number) => ({ kind: 'expenseBill', id, amountINR });
		const order = (orderId: string, amountINR: number) => ({ orderId, amountINR });
		const refused = (over: Record<string, unknown>) => refusal(shop.record(biz, 600, over));
		expect(await refused({ bills: [bill(two.id, 500)] })).toBe('setoff_papersDiffer');
		expect(await refused({ bills: [bill(two.id, 300), bill(two.id, 300)] })).toBe('setoff_paperTwice');
		expect(await refused({ orders: [order('pickone', 600)] })).toBe('setoff_moreThanLeft');
		expect(await refused({ orders: [order('equal', 600)] })).toBe('setoff_paperUnknown');
		await agree();
		await shop.record(biz, 600, {
			bills: [bill(two.id, 600)],
			orders: [order('picktwo', 100), order('pickone', 500)],
		});
		expect([await shop.left(one.id), await shop.left(two.id)]).toEqual([1_180, 580]);
		expect([await shop.due('pickone'), await shop.due('picktwo')]).toEqual([0, 600]);
		await agree();
	});

	it('records one paisa', async () => {
		const biz = await business();
		const bill = await shop.bill(biz, 1_000, '2026-11-02');
		await shop.order('paisa', biz, 500);
		await shop.record(biz, 0.01);
		expect([await shop.left(bill.id), await shop.due('paisa')]).toEqual([1_179.99, 499.99]);
		await agree();
	});

	it('sets off only what is invoiced, less an advance and money lying on the account', async () => {
		const biz = await business();
		await shop.bill(biz, 1_000, '2026-11-02');
		await shop.order('held', biz, 800, false);
		// An order not invoiced holds the credit limit; in the books nobody owes anything yet.
		expect(await refusal(shop.record(biz, 100))).toBe('setoff_nothingToSetOff');
		await shop.agree(everyone, TODAY, 800);
		await shop.invoice('held');
		await agree();
		await shop.record(biz, 100);
		// They pay more than they owe: the rest lies on their account and is theirs, so there is nothing to set off.
		shop.minute();
		await service(app, BusinessReceiptsService).record(biz, receipt(1_000), ACTOR);
		await agree();
		expect(await refusal(shop.record(biz, 100))).toBe('setoff_nothingToSetOff');
	});

	it('is dated its own day: papers of a later day are left out, and never after today or in a shut month', async () => {
		const biz = await business();
		const early = await shop.bill(biz, 1_000, '2026-06-05');
		const later = await shop.bill(biz, 1_000, '2026-11-15');
		shop.today('2026-06-10');
		await shop.order('june', biz, 900);
		shop.today(TODAY);
		const choices = await shop.setOffs.choices(biz, '2026-06-20');
		expect(choices.bills.map((bill) => bill.id)).toEqual([early.id]);
		expect(choices.leftOut).toEqual([{ id: later.id, number: later.number, why: 'after_day' }]);
		expect(
			await refusal(
				shop.record(biz, 100, {
					on: '2026-06-20',
					bills: [{ kind: 'expenseBill', id: later.id, amountINR: 100 }],
				}),
			),
		).toBe('setoff_paper_after_day');
		expect(await refusal(shop.record(biz, 100, { on: '2026-11-21' }))).toBe('setoff_on_after_today');
		const row = await shop.record(biz, 300, { on: '2026-06-20' });
		expect(await agree()).toMatchObject({ [biz]: { owesUs: 600, weOwe: 2_060 } });
		await agree('2026-11-20');
		// Before its own day it cannot be undone; on a later day it is, and June keeps what June held.
		expect(await refusal(shop.undo(biz, row, '2026-06-19'))).toBe('date_before_event');
		expect(await refusal(shop.undo(biz, row, '2026-11-21'))).toBe('date_after_today');
		const books = service(app, LedgerService);
		const months = { months: ['2026-06'], parts: [...BookPart.options], reason: 'June is done' };
		await books.lockPeriods(PeriodLockWrite.parse({ ...months, state: 'locked' }), owner);
		expect(await refusal(shop.record(biz, 100, { on: '2026-06-21' }))).toContain('period_locked');
		expect(await refusal(shop.undo(biz, row, '2026-06-25'))).toBe('date_month_locked');
		const june = await shop.trial('2026-06-31');
		await shop.undo(biz, row, '2026-11-20');
		expect(await shop.trial('2026-06-31')).toEqual(june);
		expect(await agree()).toMatchObject({ [biz]: { owesUs: 900, weOwe: 2_360 } });
	});

	it('is covered by the agreement on its own day, or by one signed for it alone', async () => {
		const biz = await business({}, { signedOn: '2026-11-05', validUntil: '2026-11-12' });
		await shop.bill(biz, 1_000, '2026-10-20');
		shop.today('2026-10-25');
		await shop.order('covered', biz, 1_000);
		shop.today(TODAY);
		expect(await refusal(shop.record(biz, 100, { on: '2026-11-04' }))).toBe('setoff_agreementNotYetSigned');
		expect(await refusal(shop.record(biz, 100))).toBe('setoff_agreementExpired');
		await shop.record(biz, 100, { on: '2026-11-12' });
		const oneOff = (signedOn: string) => ({
			basis: { kind: 'oneOff', reference: 'Letter 2', signedOn, mediaId: 'med_2' },
		});
		expect(await refusal(shop.record(biz, 100, { on: '2026-11-15', ...oneOff('2026-11-16') }))).toBe(
			'setoff_agreementNotYetSigned',
		);
		const row = await shop.record(biz, 100, oneOff('2026-11-16'));
		expect(row.agreement).toEqual({ reference: 'Letter 2', signedOn: '2026-11-16', mediaId: 'med_2' });
		// The agreement is withdrawn: what stands stays, and can still be undone.
		await shop.businesses.setSetOff(biz, { mode: 'never' }, ACTOR.id);
		expect(await refusal(shop.record(biz, 100, { on: '2026-11-12' }))).toBe('setoff_notAllowed');
		await shop.undo(biz, row);
		expect(await agree()).toMatchObject({ [biz]: { owesUs: 900, weOwe: 1_080 } });
	});

	it('deducts TDS with it, counts it to the section’s limits, and gives it back on undo', async () => {
		const biz = await business({}, { signedOn: '2026-04-01' });
		const bill = await shop.bill(biz, 100_000, '2026-11-02');
		await shop.order('tds', biz, 90_000);
		const tds = { key: 'contractor_other_payment', baseINR: 50_000 };
		const row = await shop.record(biz, 50_000, { tds });
		const [deduction] = (await new MongoTdsRepository().deductions('2026-11-01', TODAY)).filter(
			(one) => one.supplierId === biz,
		);
		expect(deduction).toMatchObject({
			baseINR: 50_000,
			date: TODAY,
			source: { type: 'businessSetOff', id: row.documentId, number: row.documentNumber },
			reversed: false,
		});
		const tdsINR = deduction?.amountINR as number;
		expect(tdsINR).toBeGreaterThan(0);
		expect(row.setOff?.tdsINR).toBe(tdsINR);
		expect(await shop.left(bill.id)).toBe(118_000 - 50_000 - tdsINR);
		expect(await shop.due('tds')).toBe(40_000);
		expect((await shop.trial(TODAY))['tds_payable']).toBe(-rs(tdsINR));
		await agree();
		// Half of the bill had its TDS: neither the bill's payment nor the next set-off offers it on that half again.
		const offered = async () => [
			(await service(app, TdsService).quote({ ...tds, supplierId: biz, day: TODAY, paperId: bill.id }))
				.workedOnPaperINR,
			(await shop.setOffs.choices(biz, TODAY)).bills[0]?.leftBeforeGstINR,
		];
		expect(await offered()).toEqual([50_000, 50_000]);
		await shop.undo(biz, row);
		expect(await offered()).toEqual([undefined, 100_000]);
		expect((await shop.trial(TODAY))['tds_payable']).toBeUndefined();
		expect(
			(await new MongoTdsRepository().deductions('2026-11-01', TODAY)).find((d) => d.id === deduction?.id),
		).toMatchObject({ reversed: true });
		expect(await agree()).toMatchObject({ [biz]: { owesUs: 90_000, weOwe: 118_000 } });
	});

	it('settles their orders by the TDS they deducted too, keeps it for our 26AS, and gives it back on undo', async () => {
		const biz = await business({}, { signedOn: '2026-04-01' });
		const bill = await shop.bill(biz, 100_000, '2026-11-02');
		await shop.order('theirs', biz, 90_000);
		const theirs = async () =>
			(await new MongoTdsRepository().receivables('2026-10-01', '2026-12-31')).filter(
				(row) => row.businessId === biz,
			);
		const before = await shop.trial(TODAY);
		const moved = async (role: string) => ((await shop.trial(TODAY))[role] ?? 0) - (before[role] ?? 0);

		// They keep back ₹900 as TDS: ₹50,000 set off settles ₹50,900 of their order and ₹50,000 of our bill.
		const own = await shop.record(biz, 50_000, { tdsDeducted: { amountINR: 900, section: '194Q' } });
		expect([await shop.due('theirs'), await shop.left(bill.id)]).toEqual([39_100, 68_000]);
		expect(own).toMatchObject({
			amountINR: -50_900,
			setOff: { tdsINR: 0, tdsDeducted: { amountINR: 900, section: '194Q' }, orders: [{ amountINR: 50_900 }] },
		});
		expect(await Promise.all(['creditors_control', 'debtors_control', 'tds_receivable'].map(moved))).toEqual([
			rs(50_000),
			-rs(50_900),
			rs(900),
		]);
		expect(await theirs()).toEqual([
			expect.objectContaining({
				date: TODAY,
				section: '194Q',
				amountINR: 900,
				receiptId: own.documentId,
				receiptNumber: own.documentNumber,
				in26as: false,
				reversed: false,
			}),
		]);
		expect(await agree()).toMatchObject({ [biz]: { owesUs: 39_100, weOwe: 68_000 } });

		// TDS on both sides of one set-off: ₹36,000 with ₹400 kept back by them, and ₹700 by us, 2% of ₹35,000.
		const both = await shop.record(biz, 36_000, {
			tds: { key: 'contractor_other_payment', baseINR: 35_000 },
			tdsDeducted: { amountINR: 400, section: '194C' },
		});
		expect(both.setOff).toMatchObject({ tdsINR: 700, tdsDeducted: { amountINR: 400 } });
		expect([await shop.due('theirs'), await shop.left(bill.id)]).toEqual([2_700, 31_300]);
		expect(
			await Promise.all(['creditors_control', 'debtors_control', 'tds_receivable', 'tds_payable'].map(moved)),
		).toEqual([rs(86_700), -rs(87_300), rs(1_300), -rs(700)]);
		await agree();

		// What they owe is the most the set-off and their TDS come to together.
		const last = (amountINR: number, tdsINR: number) =>
			shop.record(biz, amountINR, { tdsDeducted: { amountINR: tdsINR, section: '194C' } });
		expect(await refusal(last(2_600, 101))).toBe('setoff_moreThanSmallerBalance');
		// Picked by hand, their orders come to the set-off and the TDS.
		const picked = (amountINR: number) => ({
			tdsDeducted: { amountINR: 100, section: '194C' },
			orders: [{ orderId: 'theirs', amountINR }],
		});
		expect(await refusal(shop.record(biz, 2_600, picked(2_600)))).toBe('setoff_papersDiffer');
		const rest = await shop.record(biz, 2_600, picked(2_700));
		expect(await shop.due('theirs')).toBe(0);
		await agree();

		// One undo gives all of it back, on both sides, and the deduction leaves the list as undone.
		for (const row of [rest, both, own]) {
			await shop.undo(biz, row);
			await agree();
		}
		expect([await shop.due('theirs'), await shop.left(bill.id)]).toEqual([90_000, 118_000]);
		expect(await Promise.all(['tds_receivable', 'tds_payable'].map(moved))).toEqual([0, 0]);
		expect((await theirs()).map((row) => row.reversed)).toEqual([true, true, true]);
	});

	it('keeps the TDS they deducted once, however often the set-off is pressed', async () => {
		const biz = await business();
		await shop.bill(biz, 1_000, '2026-11-02');
		await shop.order('theirs-once', biz, 1_180);
		const sent = { tdsDeducted: { amountINR: 20, section: '194C' }, requestKey: key() };
		const pressed = await raceAtOnce(3, () => shop.record(biz, 1_000, sent));
		expect(pressed.map((each) => each.ok)).toEqual([true, true, true]);
		await shop.record(biz, 1_000, sent);
		expect(await refusal(shop.record(biz, 1_000, { ...sent, tdsDeducted: null }))).toBe('setoff_already_recorded');
		expect(await shop.due('theirs-once')).toBe(160);
		const rows = await new MongoTdsRepository().receivables(TODAY, TODAY);
		expect(rows.filter((row) => row.businessId === biz)).toHaveLength(1);
		await agree();
	});

	it('pays a bill under reverse charge: its tax counts from the set-off’s day, and as before once undone', async () => {
		const biz = await business({ kind: 'unregistered', gstin: null });
		const bill = await shop.bill(biz, 30_000, '2026-09-01', {
			line: {
				expenseLedgerId: await rent(),
				what: 'Godown rent',
				gstRatePct: 0,
				reverseCharge: { ruleKey: 'shop_rent' },
			},
		});
		shop.today('2026-10-02');
		await shop.order('rcm', biz, 10_000);
		shop.today(TODAY);
		const invoices = new MongoSelfInvoiceRepository();
		const taxOn = async () => (await invoices.get(bill.selfInvoiceId as string))?.taxOn;
		const own = await taxOn();
		// The installed rule puts the tax in the self-invoice's own month until the CA answers: nothing moves it.
		await shop.undo(biz, await shop.record(biz, 10_000, { on: '2026-11-03' }));
		expect(await taxOn()).toBe(own);
		const templates = service(app, AccountsTemplatesService);
		const rules = await templates.ruleSetEntries(GST_RETURNS_SET);
		vi.spyOn(templates, 'ruleSetEntries').mockResolvedValue(
			rules.map((entry) => (entry.key === 'rcm_tax_period' ? { ...entry, code: 'earliest' } : entry)),
		);
		const row = await shop.record(biz, 10_000, { on: '2026-11-03' });
		expect(await taxOn()).toBe('2026-11-03');
		await agree();
		await shop.undo(biz, row);
		expect(await taxOn()).toBe(own);
		vi.mocked(templates.ruleSetEntries).mockRestore();
		await agree();
	});

	it('refuses to cancel a bill it settles, in its own words, until it is undone', async () => {
		const biz = await business();
		const bill = await shop.bill(biz, 1_000, '2026-11-02');
		await shop.order('cancel', biz, 500);
		const row = await shop.record(biz, 500);
		const cancel = () => service(app, ExpenseBillsService).cancel(bill.id, 'Entered twice', owner);
		expect(await refusal(cancel())).toBe('expense_bill_set_off');
		await shop.undo(biz, row);
		await cancel();
		expect(await agree()).toMatchObject({ [biz]: { owesUs: 500, weOwe: 0 } });
	});

	it('refuses a business abroad, and one that is not there', async () => {
		const biz = await business({
			kind: 'unregistered',
			gstin: null,
			pan: null,
			stateCode: '96',
			abroad: { countryCode: 'BD', currency: 'USD' },
			registeredAddress: { line: '5 Gulshan Avenue', city: 'Dhaka', pin: '' },
		});
		expect(await refusal(shop.record(biz, 100))).toBe('setoff_abroad');
		expect(await refusal(shop.record('sup_nobody', 100))).not.toBe('setoff_abroad');
		expect(await refusal(shop.undo(biz, { documentId: 'jv_setoff_none' } as LedgerEntry))).toBe('setoff_missing');
	});

	it('is recorded once however often it is pressed, and undone once', async () => {
		const biz = await business();
		await shop.bill(biz, 1_000, '2026-11-02');
		await shop.order('press', biz, 1_000);
		shop.minute();
		const write = shop.write(400);
		const same = await raceAtOnce(3, () => shop.setOffs.record(biz, write, ACTOR));
		expect(same.every((result) => result.ok)).toBe(true);
		expect(await agree()).toMatchObject({ [biz]: { owesUs: 600, weOwe: 780 } });
		for (const over of [{ amountINR: 500 }, { on: '2026-11-19' }, { orders: [{ orderId: 'press', amountINR: 1 }] }])
			expect(await refusal(shop.setOffs.record(biz, { ...write, ...over } as never, ACTOR))).toBe(
				'setoff_already_recorded',
			);
		// Two people, each with room on their own: one is recorded, the other told what is left.
		const both = await raceAtOnce(2, () => shop.setOffs.record(biz, shop.write(600), ACTOR));
		expect(both.filter((result) => result.ok)).toHaveLength(1);
		expect(both.map(code).filter(Boolean)).toEqual(['setoff_nothingToSetOff']);
		expect(await agree()).toMatchObject({ [biz]: { owesUs: 0, weOwe: 180 } });
		const [row] = await shop.setOffs.record(biz, write, ACTOR);
		const undone = await raceAtOnce(3, () =>
			shop.setOffs.undo(biz, (row as LedgerEntry).documentId, { reason: 'Pressed twice', on: null }, ACTOR),
		);
		expect(undone.filter((result) => result.ok)).toHaveLength(1);
		expect(await agree()).toMatchObject({ [biz]: { owesUs: 400, weOwe: 580 } });
	});

	it('never settles a paper twice when a payment, a receipt or a cancel comes at the same moment', async () => {
		const biz = await business();
		const bill = await shop.bill(biz, 1_000, '2026-11-02');
		await shop.order('racing', biz, 1_180);
		shop.minute();
		const write = shop.write(1_180);
		const settled = await race(
			() => shop.setOffs.record(biz, write, ACTOR),
			() => shop.payBill(bill.id, 1_180, TODAY),
		);
		expect(settled.filter(Boolean)).toHaveLength(1);
		await agree();
		expect(await shop.left(bill.id)).toBe(0);

		await shop.bill(biz, 1_000, '2026-11-02');
		if (settled[0]) await shop.order('racing2', biz, 1_180);
		const money = await race(
			() => shop.setOffs.record(biz, shop.write(1_180), ACTOR),
			() => service(app, BusinessReceiptsService).record(biz, receipt(1_180), ACTOR),
		);
		// A receipt is always taken (money came in); what it does not settle lies on the account.
		expect(money[1]).toBe(true);
		await agree();

		const other = await business();
		const twice = await shop.bill(other, 1_000, '2026-11-02');
		await shop.order('racing3', other, 3_000);
		const cancelled = await race(
			() => shop.setOffs.record(other, shop.write(100), ACTOR),
			() => service(app, ExpenseBillsService).cancel(twice.id, 'Entered twice', owner),
		);
		expect(cancelled.filter(Boolean)).toHaveLength(1);
		await agree();
	});

	it('leaves nothing behind when it stops half way', async () => {
		const biz = await business();
		const bill = await shop.bill(biz, 1_000, '2026-11-02');
		await shop.order('crash', biz, 1_000);
		const before = await agree();
		const numbers = await IssuedNumberModel.countDocuments({});
		const stop = vi.spyOn(service(app, SetOffOrders), 'settle').mockRejectedValue(new Error('the server stopped'));
		const write = shop.write(1_000);
		await expect(shop.setOffs.record(biz, write, ACTOR)).rejects.toThrow('the server stopped');
		stop.mockRestore();
		expect(await agree()).toEqual(before);
		expect(await IssuedNumberModel.countDocuments({})).toBe(numbers);
		expect((await shop.billNow(bill.id)).businessSetOffs ?? []).toEqual([]);
		const [row] = (await shop.setOffs.record(biz, write, ACTOR)) as [LedgerEntry];
		const half = vi.spyOn(service(app, SetOffBills), 'undo').mockRejectedValue(new Error('the server stopped'));
		await expect(shop.undo(biz, row)).rejects.toThrow('the server stopped');
		half.mockRestore();
		expect(await agree()).toMatchObject({ [biz]: { owesUs: 0, weOwe: 180 } });
		await shop.undo(biz, row);
		expect(await agree()).toEqual(before);
	});

	it('stands and can be undone with the switch off, when nothing new can be recorded', async () => {
		const biz = await business();
		await shop.bill(biz, 1_000, '2026-11-02');
		await shop.order('standing', biz, 1_000);
		const row = await shop.record(biz, 300);
		await shop.switches({ business_set_off: false });
		expect(await agree()).toMatchObject({ [biz]: { owesUs: 700, weOwe: 880 } });
		expect(await refusal(shop.record(biz, 100))).toBe('setoff_switched_off');
		await shop.undo(biz, row);
		expect(await agree()).toMatchObject({ [biz]: { owesUs: 1_000, weOwe: 1_180 } });
		await shop.businesses.setSetOff(biz, { mode: 'never' }, ACTOR.id);
		await shop.switches({ business_set_off: true });
	});

	const receipt = (amountINR: number) =>
		BusinessReceiptWrite.parse({
			amountINR,
			method: 'bankTransfer',
			reference: `UTR ${key().slice(0, 6)}`,
			receivedOn: TODAY,
		});
	const rent = async () =>
		(await service(app, LedgerService).chart()).ledgers.find((ledger) => ledger.name === 'Rent')?.id as string;
});
