import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { BankAccountWrite, type OrderPayment, SettlementImportWrite } from '@saha-textile/contracts';
import type { AuditLogRepository, OrderPaymentRepository } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { BanksService } from '../src/banks/banks.service';
import { SettlementsService } from '../src/banks/settlements.service';
import { AUDIT_LOG_REPOSITORY, ORDER_PAYMENT_REPOSITORY } from '../src/infra/tokens';
import { BooksPostingService } from '../src/ledger/books-posting';
import { LedgerService } from '../src/ledger/ledger.service';
import { bootOn, type Books, canRun, owner, refusal, rs, service, shutDown } from './accuracy/boot';
import { oneStore } from './accuracy/one-store';

/**
 * Payout files on the real books, imported by two people at the same moment: one payout, one voucher, the bank
 * debited once, whatever name each of them gave the provider (review R2-11). Two payouts that pay one order payment, and
 * the undo of a payout, at the same moment (audit C-13, NB-04). A row that matches no payment waits in Suspense, and is
 * cleared once when its payment is recorded (audit A-11).
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_payouts_once_test -- pnpm --filter @saha-textile/api exec vitest run test/payouts-once-replica-set.test.ts
 */
const DATABASE = 'saha_textile_payouts_once_test';
const DAY = '2026-05-20';
const BANK = 'HDFC current account';

describe.skipIf(!canRun())('a payout file imported twice', () => {
	let app: NestFastifyApplication;
	let books: Books;
	let storeId = '';
	let bankOf: (shortName: string) => string;

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		({ books, storeId } = await oneStore(app, '2026-04-01'));
		const banks = service(app, BanksService);
		await banks.add(
			BankAccountWrite.parse({
				kind: 'current',
				ifsc: 'SBIN0000002',
				bankName: 'State Bank of India',
				holder: 'Saha Textile',
				number: '30200087654321',
				shortName: 'SBI current account',
				locationId: storeId,
				locationIds: [storeId],
			}),
			owner,
		);
		const { items } = await banks.list(owner);
		bankOf = (shortName) => items.find((row) => row.shortName === shortName)?.id as string;
	}, 180_000);
	afterAll(async () => shutDown(app));

	const file = (payoutReference: string, over: Record<string, unknown> = {}) =>
		SettlementImportWrite.parse({
			kind: 'gateway',
			provider: 'CCAvenue',
			bankAccountId: bankOf(BANK),
			rows: [
				{
					payoutReference,
					date: DAY,
					reference: `T-${payoutReference}`,
					grossPaise: rs(1_000),
					chargesPaise: rs(20),
					gstPaise: rs(3.6),
				},
			],
			...over,
		});
	const inBank = async (name = BANK) => (await books.trial('2026-05-31'))[name] ?? 0;

	it('books one payout for two presses under two names, and none for a third or for another bank', async () => {
		const settlements = service(app, SettlementsService);
		const before = await inBank();
		const names = ['CCAvenue', 'CC Avenue', 'ccavenue'];
		const runs = await raceAtOnce(3, (index: number) =>
			settlements.import(file('UTR1001', { provider: names[index] }), owner),
		);
		const answers = runs.map((run) => {
			if (!run.ok) throw run.error;
			return run.value;
		});
		expect(answers.flatMap((answer) => answer.saved.map((payout) => [payout.provider, payout.gateway]))).toEqual([
			['CCAvenue', 'ccavenue'],
		]);
		expect(answers.flatMap((answer) => answer.skipped)).toEqual(['UTR1001', 'UTR1001']);
		expect((await inBank()) - before).toBe(rs(976.4));
		// Again later, its reference typed another way, by its row in Payment methods, and into another bank account.
		for (const over of [
			{ provider: 'CC-Avenue' },
			{ provider: 'x-y', methodRowId: 'pm_gateway_ccavenue' },
			{ bankAccountId: bankOf('SBI current account') },
		]) {
			const answer = await settlements.import(file(' utr 1001', over), owner);
			expect([answer.saved, answer.skipped]).toEqual([[], ['utr 1001']]);
		}
		expect([(await inBank()) - before, await inBank('SBI current account')]).toEqual([rs(976.4), 0]);
		// Another gateway's payout of that number, into the other bank account, is another payout.
		const other = await settlements.import(
			file('UTR1001', { provider: 'PayPal', bankAccountId: bankOf('SBI current account') }),
			owner,
		);
		expect(other.saved.map((payout) => payout.gateway)).toEqual(['paypal']);
		expect(await inBank('SBI current account')).toBe(rs(976.4));
	});

	/** One received gateway payment of ₹1,000, found by the gateway's own id. */
	const paid = async (id: string) => {
		const payment: Partial<OrderPayment> = {
			id,
			orderId: `ord_${id}`,
			method: 'gateway',
			state: 'received',
			amountINR: 1_000,
			currency: 'INR',
			amount: 1_000,
			reference: id,
			gateway: { id: 'ccavenue', attemptId: `att_${id}`, reference: `tr_${id}`, requestId: null },
			receivedOn: DAY,
			recordedBy: null,
			recordedAt: `${DAY}T06:00:00.000Z`,
		};
		await app
			.get<OrderPaymentRepository>(ORDER_PAYMENT_REPOSITORY, { strict: false })
			.save(payment as OrderPayment);
	};
	const paying = (payoutReference: string, id: string, acceptedPayouts: string[] = []) => {
		const { rows } = file(payoutReference);
		return file(payoutReference, { rows: rows.map((row) => ({ ...row, reference: `tr_${id}` })), acceptedPayouts });
	};

	it('books one of two payouts that pay the same payment at once, and the other only when it is chosen', async () => {
		const settlements = service(app, SettlementsService);
		await paid('pay_twice');
		const before = await inBank();
		const runs = await raceAtOnce(3, (index: number) =>
			settlements.import(paying(`UTR200${index}`, 'pay_twice'), owner),
		);
		const answers = runs.map((run) => {
			if (!run.ok) throw run.error;
			return run.value;
		});
		expect(answers.map((answer) => answer.saved.length + answer.paidBefore.length)).toEqual([1, 1, 1]);
		const left = answers.flatMap((answer) => answer.paidBefore);
		expect([left.length, (await inBank()) - before]).toEqual([2, rs(976.4)]);
		// Shown in words, and booked once the person has chosen it from what was shown.
		const again = left[0] as string;
		const shown = (await settlements.preview(paying(again, 'pay_twice'))).payouts[0];
		expect(shown?.rows[0]?.beyond).toMatchObject({ amount: 1_000, paid: 1_000, left: 0, pays: 1_000 });
		const chosen = await settlements.import(paying(again, 'pay_twice', [shown?.accept as string]), owner);
		expect([chosen.saved.length, (await inBank()) - before]).toEqual([1, rs(1_952.8)]);
	});

	it('keeps to one of them while the books do not post too, when the two share no voucher number', async () => {
		const settlements = service(app, SettlementsService);
		const posts = vi.spyOn(service(app, BooksPostingService), 'willPost').mockResolvedValue(false);
		try {
			// Several rounds: two imports only sometimes meet between the read and the write.
			for (const round of [1, 2, 3, 4, 5]) {
				await paid(`pay_quiet_${round}`);
				const runs = await raceAtOnce(4, (index: number) =>
					settlements.import(paying(`UTR25${round}${index}`, `pay_quiet_${round}`), owner),
				);
				const saved = runs.map((run) => {
					if (!run.ok) throw run.error;
					return run.value.saved.length;
				});
				expect([...saved].sort()).toEqual([0, 0, 0, 1]);
			}
		} finally {
			posts.mockRestore();
		}
	});

	it('undoes a payout once however often it is pressed, and takes its file again', async () => {
		const settlements = service(app, SettlementsService);
		await paid('pay_wrong');
		const before = await inBank();
		const { saved } = await settlements.import(paying('UTR3001', 'pay_wrong'), owner);
		const id = saved[0]?.id as string;
		// Its day is in a locked month: nothing changes, and it still stands.
		await service(app, LedgerService).lockPeriods(
			{ months: ['2026-06'], parts: ['bank'], state: 'locked', reason: 'the month is done' },
			owner,
		);
		const undo = { on: '2026-06-02', reason: 'the wrong file' };
		expect(await refusal(settlements.undo(id, undo, owner))).toBe('voucher_problem:period_locked');
		expect([(await settlements.get(id)).undone ?? null, (await inBank()) - before]).toEqual([null, rs(976.4)]);

		const runs = await raceAtOnce(3, () => settlements.undo(id, { ...undo, on: '2026-05-25' }, owner));
		const marks = runs.map((run) => {
			if (!run.ok) throw run.error;
			return run.value.undone?.voucherId;
		});
		expect(new Set(marks).size).toBe(1);
		expect([typeof marks[0], (await inBank()) - before]).toEqual(['string', 0]);
		// The same file again, with nothing to ask: the payment is waiting for a payout.
		const again = await settlements.import(paying('UTR3001', 'pay_wrong'), owner);
		expect([again.saved.length, again.skipped, again.paidBefore]).toEqual([1, [], []]);
		expect((await inBank()) - before).toBe(rs(976.4));
	});

	/** A-11: what waits in Suspense, and what the gateway's money waits in. */
	const day = '2026-05-31';
	const waitingNow = async () => -((await books.trial(day))['Payouts not matched'] ?? 0);
	const all = async () => books.trial('2027-03-31');
	const NOW = new Date(`${DAY}T10:00:00.000Z`);

	it('clears a row out of Suspense once when its payment is recorded, whoever looks at the same moment (A-11)', async () => {
		const settlements = service(app, SettlementsService);
		const [waitedBefore, before] = [await waitingNow(), await all()];
		const { saved } = await settlements.import(paying('UTR4001', 'pay_late'), owner);
		const id = saved[0]?.id as string;
		expect([saved[0]?.waitingPaise, (await waitingNow()) - waitedBefore]).toEqual([rs(1_000), rs(1_000)]);
		// Nobody has recorded the payment yet: the row goes on waiting.
		expect((await settlements.matchWaiting(NOW)).cleared).toBe(0);
		await paid('pay_late');

		// Stopped between its writes: neither the entry nor the row is kept.
		const log = app.get<AuditLogRepository>(AUDIT_LOG_REPOSITORY, { strict: false });
		const append = vi.spyOn(log, 'append').mockRejectedValue(new Error('stopped'));
		try {
			const stopped = await settlements.matchWaiting(NOW);
			expect([stopped.cleared, stopped.refused.some((row) => row.why === 'stopped')]).toEqual([0, true]);
		} finally {
			append.mockRestore();
		}
		expect([(await waitingNow()) - waitedBefore, (await settlements.get(id)).waitingPaise]).toEqual([
			rs(1_000),
			rs(1_000),
		]);

		const runs = await raceAtOnce(3, () => settlements.matchWaiting(NOW));
		expect(runs.reduce((sum, run) => sum + (run.ok ? run.value.cleared : 0), 0)).toBe(1);
		const payout = await settlements.get(id);
		expect([payout.matched, payout.waitingPaise, payout.rows[0]?.paymentId]).toEqual([1, 0, 'pay_late']);
		expect((await waitingNow()) - waitedBefore).toBe(0);
		// Undone later, both entries go back: every ledger stands as before the file came in.
		await settlements.undo(id, { on: '2026-05-25', reason: 'the wrong file' }, owner);
		expect(await all()).toEqual(before);
	});

	it('leaves nothing behind when a payout is undone while its row is cleared (A-11)', async () => {
		const settlements = service(app, SettlementsService);
		for (const round of [1, 2, 3]) {
			const before = await all();
			const { saved } = await settlements.import(paying(`UTR41${round}`, `pay_beside_${round}`), owner);
			await paid(`pay_beside_${round}`);
			const runs = await raceAtOnce(2, (index: number): Promise<unknown> =>
				index
					? settlements.matchWaiting(NOW)
					: settlements.undo(saved[0]?.id as string, { on: '2026-05-25', reason: 'the wrong file' }, owner),
			);
			expect(runs[0]?.ok).toBe(true);
			expect(await all()).toEqual(before);
		}
	});
});
