import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { LedgerEntryModel, MongoTransactionManager } from '@saha-textile/adapters-db-mongo';
import {
	BankAccountWrite,
	BookPart,
	BusinessReceiptWrite,
	PeriodLockWrite,
	ReceiptBounced,
} from '@saha-textile/contracts';
import { rolesOf } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { AccountsTemplatesService } from '../src/accounts-templates/accounts-templates.service';
import { BusinessReceiptsService } from '../src/admin-orders/business-receipts.service';
import { ReceiptUndoService } from '../src/admin-orders/receipt-undo.service';
import { BanksService } from '../src/banks/banks.service';
import { DateRulesService } from '../src/date-rules/date-rules.service';
import { BooksCatchUpService } from '../src/ledger/books-catch-up';
import { BooksPostingService } from '../src/ledger/books-posting';
import { LedgerService } from '../src/ledger/ledger.service';
import { bootOn, canRun, key, OWNER_ID, owner, service, shutDown } from './accuracy/boot';
import { ACTOR, TwoAccounts } from './accuracy/two-accounts';
import { dayRefusal } from './day-checks';

/**
 * A business's receipt taken back, on the whole API and a real database, whether or not the books had taken it. Every
 * case is the same one, worked out by hand first:
 *
 * An invoice of ₹10,100 on 10 November is paid that day: ₹10,000 by cheque, and the customer deducts ₹100 of TDS. The
 * bank returns the cheque on 15 November and takes a charge, of which ₹500 is passed on.
 *
 * |                       | Customers                       | Bank | TDS receivable | Bank charges |
 * | --------------------- | ------------------------------- | ---- | -------------- | ------------ |
 * | bounced               | 10,100 − 100 + 500 = 10,500     | 0    | 100            | − 500        |
 * | entered wrongly       | 10,100                          | 0    | 0              | 0            |
 *
 * It comes to that when the receipt was in the books before, when it never was, and when the books were set up only
 * afterwards; the customer's account says the same as Customers; the trial balance comes to nothing after every step; and
 * "Post them" pressed again posts nothing.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_unposted_receipts_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/unposted-receipts-replica-set.test.ts
 */
const DATABASE = 'saha_textile_unposted_receipts_test';
const FAR = '2099-12-31';
/** The books start on 1 April 2026. */
const BEFORE_THE_BOOKS = '2026-03-28';
const BOUNCED = { customers: 10_500, bank: 0, tds: 100, charges: -500 };
const WRONGLY = { customers: 10_100, bank: 0, tds: 0, charges: 0 };

interface Case {
	businessId: string;
	receiptId: string;
	number: string;
}

describe.skipIf(!canRun())('a business’s receipt taken back', { timeout: 120_000 }, () => {
	let app: NestFastifyApplication;
	let shop: TwoAccounts;
	let chargesId = '';
	const cases: Record<string, Case> = {};
	const of = (name: string) => cases[name] as Case;
	const books = () => service(app, LedgerService);
	const catchUp = () => service(app, BooksCatchUpService);

	/** The invoice of ₹10,100, and its receipt of ₹10,000 with ₹100 of TDS, on the day it is. */
	const paid = async (name: string, over: Record<string, unknown> = {}, invoiced = true) => {
		const businessId = await shop.business({}, null);
		if (invoiced) await shop.order(name, businessId, 10_100);
		shop.minute();
		// One from before the books is on file since before their start was set: no new receipt is taken for such a day.
		if (over['receivedOn'] === BEFORE_THE_BOOKS)
			vi.spyOn(service(app, DateRulesService), 'check').mockResolvedValueOnce(null);
		const row = await service(app, BusinessReceiptsService).record(
			businessId,
			BusinessReceiptWrite.parse({
				amountINR: 10_000,
				method: 'cheque',
				reference: `Cheque ${key().slice(0, 6)}`,
				receivedOn: '2026-11-10',
				tdsDeducted: { amountINR: 100, section: '194Q' },
				...over,
			}),
			ACTOR,
		);
		cases[name] = { businessId, receiptId: row.documentId, number: row.documentNumber as string };
	};
	/** The same while the books take nothing, as when they are not set up yet. */
	const paidUnposted = async (name: string, over: Record<string, unknown> = {}, invoiced = true) => {
		const setUp = vi.spyOn(service(app, AccountsTemplatesService), 'booksSetUp').mockResolvedValue(false);
		await paid(name, over, invoiced);
		setUp.mockRestore();
	};
	const bounce = (name: string, over: Record<string, unknown> = {}) => {
		shop.minute();
		return service(app, ReceiptUndoService).receiptBounced(
			of(name).businessId,
			of(name).receiptId,
			ReceiptBounced.parse({
				returnedOn: '2026-11-15',
				reason: 'Funds insufficient',
				charge: { amountINR: 500, ledgerId: chargesId },
				...over,
			}),
			owner,
			ACTOR,
		);
	};
	const wrongly = (name: string) => {
		shop.minute();
		return service(app, ReceiptUndoService).receiptEnteredWrongly(
			of(name).businessId,
			of(name).receiptId,
			{ reason: 'Another customer’s cheque' },
			owner,
			ACTOR,
		);
	};
	const entries = (name: string) => books().vouchersOfSource('businessReceipt', of(name).receiptId);
	/** What the receipt's entries leave on each ledger up to a day, in rupees, beside its invoice of ₹10,100. */
	const stands = async (name: string, day = FAR, invoiceINR = 10_100) => {
		await shop.trial(FAR);
		const { ledgers } = await books().chart();
		const role = new Map(ledgers.map((ledger) => [ledger.id, ledger.id === chargesId ? 'charges' : ledger.id]));
		for (const ledger of ledgers) {
			if (rolesOf(ledger).includes('debtors_control')) role.set(ledger.id, 'customers');
			if (rolesOf(ledger).includes('tds_receivable')) role.set(ledger.id, 'tds');
		}
		role.set(shop.bankId, 'bank');
		const sums: Record<string, number> = { customers: invoiceINR * 100, bank: 0, tds: 0, charges: 0 };
		for (const voucher of await entries(name))
			if (voucher.date <= day)
				for (const line of voucher.lines) {
					const at = role.get(line.ledgerId) as string;
					sums[at] = (sums[at] ?? 0) + line.debitPaise - line.creditPaise;
				}
		return Object.fromEntries(Object.entries(sums).map(([at, paise]) => [at, paise / 100]));
	};
	/** The case as it must stand, and the customer's account and statement saying what Customers says. */
	const comesTo = async (name: string, figures: typeof BOUNCED) => {
		expect(await stands(name)).toEqual(figures);
		expect(await shop.businesses.receivableINR(of(name).businessId)).toBe(figures.customers);
		const query = { page: 1, pageSize: 200, side: 'receivable' } as const;
		expect((await shop.businesses.statement(of(name).businessId, query)).closingINR).toBe(figures.customers);
	};
	/** "Post them" and what a person does to the receipt, at the same moment: neither is refused. */
	const together = async (undo: () => Promise<unknown>) => {
		const results = await raceAtOnce<unknown>(2, (copy) => (copy ? undo() : catchUp().run(owner)));
		expect(results.filter((one) => !one.ok)).toEqual([]);
	};
	const november = (state: 'locked' | 'open') =>
		books().lockPeriods(
			PeriodLockWrite.parse({
				months: ['2026-11'],
				parts: [...BookPart.options],
				state,
				reason: 'November is done',
			}),
			owner,
		);
	const nothing = {
		receipts: 0,
		purchaseEntries: 0,
		supplierPayments: 0,
		purchaseReturns: 0,
		returnRefunds: 0,
		businessReceipts: 0,
		takenBackReceipts: 0,
		bouncedReceipts: 0,
	};

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		vi.useFakeTimers({ toFake: ['Date'] });
		shop = new TwoAccounts(app);
		// Everything of the shop is there but the books, which the accountant sets up later.
		vi.spyOn(books(), 'setUpBooks').mockResolvedValueOnce([] as never);
		await shop.setUp('2026-04-01', '2026-11-10');
		chargesId = (await books().chart()).ledgers.find((ledger) => ledger.name === 'Bank charges')?.id as string;
	}, 240_000);
	afterAll(async () => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		await shutDown(app);
	});

	it('before the books are set up nothing is posted, and the charge keeps its ledger and its days', async () => {
		for (const name of ['bouncedFirst', 'wronglyFirst', 'neverBounced', 'neverWrongly', 'stands']) await paid(name);
		// A cheque of the year before the books, with nothing invoiced yet.
		await paid('older', { receivedOn: BEFORE_THE_BOOKS }, false);
		shop.today('2026-11-15');
		await bounce('bouncedFirst');
		await wrongly('wronglyFirst');
		for (const name of Object.keys(cases)) expect(await entries(name)).toEqual([]);
		const rows = await LedgerEntryModel.find({ documentId: of('bouncedFirst').receiptId, kind: 'bounceCharge' })
			.lean()
			.exec();
		expect(rows).toMatchObject([
			{ charge: { ledgerId: chargesId, returnedOn: '2026-11-15', postOn: '2026-11-15' }, amountINR: 500 },
		]);
	});

	it('never posted, then taken back once the books are set up: the bounce books what it leaves by itself', async () => {
		await books().setUpBooks(OWNER_ID);
		await bounce('neverBounced');
		await comesTo('neverBounced', BOUNCED);
		await wrongly('neverWrongly');
		await comesTo('neverWrongly', WRONGLY);
		expect(await entries('neverWrongly')).toEqual([]);
		// The TDS from the receipt's own day, as a receipt in the books has it; the charge on the return day.
		expect(await stands('neverBounced', '2026-11-09')).toEqual({ ...WRONGLY });
		expect(await stands('neverBounced', '2026-11-10')).toEqual({ ...BOUNCED, customers: 10_000, charges: 0 });
		expect((await entries('neverBounced')).map((entry) => [entry.kind, entry.date, entry.narration])).toEqual([
			[
				'journal',
				'2026-11-10',
				`TDS deducted on receipt ${of('neverBounced').number}, kept after the cheque bounced`,
			],
			[
				'journal',
				'2026-11-15',
				`Bank's charge for the cheque returned on 2026-11-15, receipt ${of('neverBounced').number}, to recover`,
			],
		]);
	});

	it('the books set up afterwards: "Post them" books the standing receipt and what the bounce left, once', async () => {
		// A receipt taken back is not counted: of the bounced one, its TDS and its charge are.
		expect((await catchUp().summary(owner)).waiting).toEqual({
			...nothing,
			// The one that stands, and the one from before the books.
			businessReceipts: 2,
			bouncedReceipts: 2,
		});
		const before = [
			{
				kind: 'businessReceipts',
				number: of('older').number,
				date: '2026-03-28',
				reason: 'voucher_problem:before_books_start',
			},
		];
		expect(await catchUp().run(owner)).toEqual({
			posted: { ...nothing, businessReceipts: 1, bouncedReceipts: 2 },
			skipped: before,
		});
		await comesTo('bouncedFirst', BOUNCED);
		await comesTo('wronglyFirst', WRONGLY);
		await comesTo('stands', { customers: 0, bank: 10_000, tds: 100, charges: 0 });
		expect(await stands('bouncedFirst', '2026-11-10')).toEqual({ ...BOUNCED, customers: 10_000, charges: 0 });
		expect(await catchUp().run(owner)).toEqual({ posted: nothing, skipped: before });
		expect(await entries('bouncedFirst')).toHaveLength(2);
		expect(await entries('wronglyFirst')).toEqual([]);
	});

	it('posted before it was taken back: the same figures', async () => {
		await paid('postedBounced');
		await comesTo('postedBounced', { customers: 0, bank: 10_000, tds: 100, charges: 0 });
		await bounce('postedBounced');
		await comesTo('postedBounced', BOUNCED);
		expect(await stands('postedBounced', '2026-11-14')).toEqual({
			customers: 0,
			bank: 10_000,
			tds: 100,
			charges: 0,
		});
		await paid('postedWrongly');
		await wrongly('postedWrongly');
		await comesTo('postedWrongly', WRONGLY);
		expect((await catchUp().run(owner)).posted).toEqual(nothing);
		// Every account together, with every report that reads them.
		const ids = Object.values(cases)
			.filter((each) => each !== cases['older'])
			.map((each) => each.businessId);
		const total = await shop.trial(FAR);
		const owed = await Promise.all(ids.map((id) => shop.businesses.receivableINR(id)));
		expect(total['debtors_control']).toBe(owed.reduce((sum, inr) => sum + inr, 0) * 100);
	});

	it('without TDS and without a charge, never posted: nothing is booked at all', async () => {
		await paidUnposted('plain', { amountINR: 10_100, tdsDeducted: null });
		await bounce('plain', { charge: null });
		await comesTo('plain', WRONGLY);
		expect(await entries('plain')).toEqual([]);
		expect((await catchUp().summary(owner)).waiting).toEqual({ ...nothing, businessReceipts: 1 });
	});

	it.each(['race1', 'race2', 'race3'])('"Post them" and the bounce at the same moment (%s)', async (name) => {
		await paidUnposted(name);
		await together(() => bounce(name));
		await comesTo(name, BOUNCED);
		expect((await catchUp().run(owner)).posted).toEqual(nothing);
		await comesTo(name, BOUNCED);
	});

	it.each(['wrong1', 'wrong2', 'wrong3'])(
		'"Post them" and "entered wrongly" at the same moment (%s)',
		async (name) => {
			await paidUnposted(name);
			await together(() => wrongly(name));
			await comesTo(name, WRONGLY);
			expect((await catchUp().run(owner)).posted).toEqual(nothing);
			await comesTo(name, WRONGLY);
		},
	);

	it('taken back after "Post them" counted it: not posted', async () => {
		await paidUnposted('counted');
		// The count is read, and only then the receipt is taken back; the posting reads it again in the account's turn.
		const posting = service(app, BooksPostingService);
		const tx = service(app, BooksCatchUpService) as unknown as { tx: MongoTransactionManager };
		const run = tx.tx.withTransaction.bind(tx.tx);
		vi.spyOn(tx.tx, 'withTransaction').mockImplementationOnce(async (work) => {
			await wrongly('counted');
			return run(work);
		});
		const businessReceipt = vi.spyOn(posting, 'businessReceipt');
		expect((await catchUp().run(owner)).posted).toEqual(nothing);
		// The one from before the books is tried at every press, and refused.
		expect(businessReceipt.mock.calls.map(([receipt]) => receipt.id)).toEqual([of('older').receiptId]);
		businessReceipt.mockRestore();
		await comesTo('counted', WRONGLY);
	});

	it('pressed twice at once: each entry is booked once, and counted once', async () => {
		const setUp = vi.spyOn(service(app, AccountsTemplatesService), 'booksSetUp').mockResolvedValue(false);
		await paid('twice');
		await bounce('twice');
		await paid('twiceStands');
		setUp.mockRestore();
		const runs = await Promise.all([catchUp().run(owner), catchUp().run(owner)]);
		expect(runs.map((one) => one.posted.bouncedReceipts).reduce((a, b) => a + b)).toBe(2);
		expect(runs.map((one) => one.posted.businessReceipts).reduce((a, b) => a + b)).toBe(1);
		await comesTo('twice', BOUNCED);
		await comesTo('twiceStands', { customers: 0, bank: 10_000, tds: 100, charges: 0 });
		expect(await entries('twice')).toHaveLength(2);
	});

	it('posted with the money only, as an earlier version did: its TDS follows when it bounced, never when it was wrong', async () => {
		for (const name of ['legBounced', 'legWrongly']) {
			await paidUnposted(name);
			await new MongoTransactionManager().withTransaction((context) =>
				service(app, BooksPostingService).businessReceipt(
					{ id: of(name).receiptId, number: of(name).number, businessName: 'Nila Traders' },
					{ method: 'cheque', amountINR: 10_000, receivedOn: '2026-11-10', tdsDeducted: null },
					context,
					OWNER_ID,
				),
			);
		}
		await bounce('legBounced');
		await wrongly('legWrongly');
		expect(await catchUp().releaseReceiptTdsLegs()).toEqual({ posted: [of('legBounced').number], held: [] });
		await comesTo('legBounced', BOUNCED);
		await comesTo('legWrongly', WRONGLY);
		expect(await catchUp().releaseReceiptTdsLegs()).toEqual({ posted: [], held: [] });
	});

	it('a charge recorded before its ledger was kept is listed with why, and nothing of it is guessed', async () => {
		const setUp = vi.spyOn(service(app, AccountsTemplatesService), 'booksSetUp').mockResolvedValue(false);
		await paid('oldCharge');
		await bounce('oldCharge');
		setUp.mockRestore();
		await LedgerEntryModel.updateOne(
			{ documentId: of('oldCharge').receiptId, kind: 'bounceCharge' },
			{ $unset: { charge: 1 } },
		).exec();
		const { posted, skipped } = await catchUp().run(owner);
		expect(posted).toEqual({ ...nothing, bouncedReceipts: 1 });
		expect(skipped).toContainEqual({
			kind: 'bouncedReceipts',
			number: of('oldCharge').number,
			date: '2026-11-15',
			reason: 'bounce_charge_ledger_unknown',
		});
		expect(await stands('oldCharge')).toEqual({ ...BOUNCED, customers: 10_000, charges: 0 });
	});

	/**
	 * A cheque of 28 March, before the books start on 1 April. The opening balances hold ₹10,000 more in the bank, ₹100
	 * of TDS receivable and ₹10,100 paid by the customer, with nothing invoiced yet. Returned on 5 April, with ₹500 of the
	 * bank's charge passed on: Customers −10,100 + 10,000 + 500 = 400, and the bank gives the ₹10,000 back.
	 */
	const opening = { receivedOn: BEFORE_THE_BOOKS };
	const returned = { returnedOn: '2026-04-05' };
	const openingStands = async (name: string, figures: typeof BOUNCED) => {
		expect(await stands(name, FAR, -10_100)).toEqual(figures);
		expect(await shop.businesses.receivableINR(of(name).businessId)).toBe(figures.customers);
	};
	const beforeBooks = (name: string, kind = 'bouncedReceipts') => ({
		kind,
		number: of(name).number,
		date: '2026-03-28',
		reason: 'voucher_problem:before_books_start',
	});

	it('received before the books start, returned since: the return takes it out of the opening balances', async () => {
		await bounce('older', returned);
		await openingStands('older', { customers: 400, bank: -10_000, tds: 0, charges: -500 });
		expect(
			(await entries('older')).map((entry) => [entry.date, entry.idempotencyKey?.split(':').slice(2)]),
		).toEqual([
			['2026-04-05', ['bounced']],
			['2026-04-05', ['bounced', 'charge']],
		]);
		// Pressed again: what the first one did.
		expect(await bounce('older', returned)).toMatchObject({
			bookedOn: '2026-04-05',
			voucherId: (await entries('older'))[0]?.id,
		});
		// Its TDS stays where the opening balances have it, and "Post them" says so; nothing else of it is left to post.
		const { posted, skipped } = await catchUp().run(owner);
		expect(posted).toEqual(nothing);
		expect(skipped).toContainEqual(beforeBooks('older'));
		await openingStands('older', { customers: 400, bank: -10_000, tds: 0, charges: -500 });
	});

	it('its month locked since: the bounce books the TDS on the first open day, and "Post them" lists what it can’t', async () => {
		await paidUnposted('locked');
		const setUp = vi.spyOn(service(app, AccountsTemplatesService), 'booksSetUp').mockResolvedValue(false);
		await paid('lockedFirst');
		shop.today('2026-12-10');
		await bounce('lockedFirst', { returnedOn: '2026-12-10' });
		setUp.mockRestore();
		await november('locked');
		await bounce('locked', { returnedOn: '2026-12-10' });
		await comesTo('locked', BOUNCED);
		expect((await entries('locked')).map((entry) => [entry.date, entry.ownDate ?? null])).toEqual([
			['2026-12-01', '2026-11-10'],
			['2026-12-10', null],
		]);
		const { posted, skipped } = await catchUp().run(owner);
		expect(posted).toEqual({ ...nothing, bouncedReceipts: 1 });
		expect(skipped).toContainEqual({
			kind: 'bouncedReceipts',
			number: of('lockedFirst').number,
			date: '2026-11-10',
			reason: 'voucher_problem:period_locked',
		});
	});

	it('booked late, on 1 December: its cheque returned in November is measured from the day it came', async () => {
		const late = { receivedOn: '2026-11-20', bookOn: '2026-12-01' };
		for (const name of ['lateShut', 'lateOpened']) await paid(name, late);
		// The receipt came on the 20th, so it can't have been returned on the 19th.
		await expect(bounce('lateShut', { returnedOn: '2026-11-19' })).rejects.toMatchObject(
			dayRefusal('bounce_before_receipt'),
		);
		// November is shut: the first open day is offered, and taken when it is accepted.
		await expect(bounce('lateShut', { returnedOn: '2026-11-25' })).rejects.toMatchObject({
			response: { message: 'voucher_problem:period_locked', issues: [{ params: { bookOn: '2026-12-01' } }] },
		});
		await bounce('lateShut', { returnedOn: '2026-11-25', bookOn: '2026-12-01' });
		await comesTo('lateShut', BOUNCED);
		// November opened again: the receipt still stands on 1 December, so nothing of its return is dated before it.
		await november('open');
		await bounce('lateOpened', { returnedOn: '2026-11-25' });
		await comesTo('lateOpened', BOUNCED);
		for (const name of ['lateShut', 'lateOpened'])
			expect((await entries(name)).map((entry) => entry.date)).toEqual(Array(4).fill('2026-12-01'));
	});

	it('the same, bounced before the books were set up: "Post them" books its return, once', async () => {
		await catchUp().run(owner);
		const setUp = vi.spyOn(service(app, AccountsTemplatesService), 'booksSetUp').mockResolvedValue(false);
		await paid('olderFirst', opening, false);
		await bounce('olderFirst', returned);
		setUp.mockRestore();
		expect(await entries('olderFirst')).toEqual([]);
		const runs = await Promise.all([catchUp().run(owner), catchUp().run(owner)]);
		expect(runs.map((one) => one.posted.bouncedReceipts).reduce((a, b) => a + b)).toBe(2);
		await openingStands('olderFirst', { customers: 400, bank: -10_000, tds: 0, charges: -500 });
		expect((await catchUp().run(owner)).posted).toEqual(nothing);
	});

	it('received in the second bank, as its receipt was marked: it goes back out of that bank, bounced early or late', async () => {
		const second = await service(app, BanksService).add(
			BankAccountWrite.parse({
				kind: 'current',
				ifsc: 'SBIN0000001',
				bankName: 'State Bank of India',
				holder: 'Saha Textile',
				number: '33334444555',
				shortName: 'SBI 4555',
				locationIds: [shop.storeId],
			}),
			owner,
		);
		const setUp = vi.spyOn(service(app, AccountsTemplatesService), 'booksSetUp').mockResolvedValue(false);
		const marked = { ...opening, methodId: 'pm_cheque', instrumentId: second.id };
		await paid('secondBank', marked, false);
		await paid('secondBankLate', marked, false);
		await bounce('secondBankLate', { ...returned, charge: null });
		setUp.mockRestore();
		await bounce('secondBank', { ...returned, charge: null });
		await catchUp().run(owner);
		for (const name of ['secondBank', 'secondBankLate']) {
			const booked = await entries(name);
			expect(booked.map((entry) => entry.date)).toEqual(['2026-04-05']);
			const credited = booked[0]?.lines.filter((line) => line.creditPaise > 0);
			expect(credited).toMatchObject([{ ledgerId: second.ledgerId, creditPaise: 1_000_000 }]);
			expect(second.ledgerId).not.toBe(shop.bankId);
		}
	});

	it('returned before the books start too: the opening balances hold both, and nothing is booked', async () => {
		await paidUnposted('olderBoth', opening, false);
		await bounce('olderBoth', { returnedOn: '2026-03-30', charge: null });
		expect(await entries('olderBoth')).toEqual([]);
		const { posted, skipped } = await catchUp().run(owner);
		expect(posted).toEqual(nothing);
		expect(skipped.filter((row) => row.number === of('olderBoth').number)).toEqual([beforeBooks('olderBoth')]);
	});

	it('entered wrongly, from before the books start: nothing is booked, and the customer’s account has it back', async () => {
		await paidUnposted('olderWrong', opening, false);
		await wrongly('olderWrong');
		expect(await entries('olderWrong')).toEqual([]);
		expect(await shop.businesses.receivableINR(of('olderWrong').businessId)).toBe(0);
		expect((await catchUp().run(owner)).posted).toEqual(nothing);
	});
});
