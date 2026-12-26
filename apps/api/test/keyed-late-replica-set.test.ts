import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { AuditLogModel, getMongoose, JournalVoucherModel } from '@saha-textile/adapters-db-mongo';
import {
	FeeInvoiceWrite,
	JournalVoucherWrite,
	KeyedLateQuery,
	type KeyedLateRow,
	PaymentMethodFeesWrite,
	VoucherEdit,
} from '@saha-textile/contracts';
import { EVERY_PLACE, type PlaceReach } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
// Its module's file first, as the app loads it: the two files name each other.
import '../src/expense-bills/expense-bills';
import { FeeInvoicesService } from '../src/expense-bills/fee-invoices';
import { EditLogService } from '../src/ledger/edit-log';
import { KeyedLateService } from '../src/ledger/keyed-late';
import { LedgerService } from '../src/ledger/ledger.service';
import { PaymentMethodsService } from '../src/payment-methods/payment-methods.service';
import { bootOn, canRun, key, OWNER_ID, owner, principal, rs, service, shutDown } from './accuracy/boot';
import { TwoAccounts } from './accuracy/two-accounts';

/**
 * Accounts › Keyed late over real documents, on the whole API and a replica set: what is typed on 20 November 2026 with
 * the levels as they start (supplier bills 30 days, money and journals 7).
 *
 *   RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/keyed-late-replica-set.test.ts
 */
const DATABASE = 'saha_textile_keyed_late_test';
const TODAY = '2026-11-20';
const everywhere: PlaceReach = { see: EVERY_PLACE, act: EVERY_PLACE };
const elsewhere: PlaceReach = { see: { every: false, ids: ['loc_other'] }, act: { every: false, ids: [] } };

describe.skipIf(!canRun())('entries keyed late', { timeout: 90_000 }, () => {
	let app: NestFastifyApplication;
	let shop: TwoAccounts;
	let supplierId = '';
	const late = () => service(app, KeyedLateService);
	const ledger = () => service(app, LedgerService);
	const listed = async (over: Partial<KeyedLateQuery> = {}, reach = everywhere) =>
		(await late().list(KeyedLateQuery.parse({ from: TODAY, to: TODAY, chip: 'all', ...over }), reach)).items;
	const lineOf = async (number: string) =>
		(await listed()).filter((row) => row.number === number) as [KeyedLateRow, ...KeyedLateRow[]];
	/** A journal of ₹500, typed by hand for a day. */
	const journal = async (date: string, over: Record<string, unknown> = {}) => {
		const { ledgers } = await ledger().chart();
		const idOf = (name: string) => ledgers.find((row) => row.name === name)?.id ?? '';
		return JournalVoucherWrite.parse({
			kind: 'journal',
			date,
			narration: 'Rent set right',
			idempotencyKey: key(),
			lines: [
				{ ledgerId: idOf('Rent'), locationId: shop.storeId, debitPaise: rs(500) },
				{ ledgerId: idOf('Audit fees'), locationId: shop.storeId, creditPaise: rs(500) },
			],
			...over,
		});
	};
	const post = async (date: string) => ledger().postByHand(await journal(date), owner);
	const edited = async (id: string, date: string, narration: string, expectedVersion: number) =>
		ledger().edit(
			id,
			VoucherEdit.parse({ ...(await journal(date)), narration, reason: 'Put right', expectedVersion }),
			owner,
		);

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		vi.useFakeTimers({ toFake: ['Date'] });
		shop = new TwoAccounts(app);
		await shop.setUp('2026-04-01', TODAY);
		supplierId = await shop.business({}, null);
	}, 240_000);
	afterAll(async () => {
		vi.useRealTimers();
		await shutDown(app);
	});

	it('lists a bill and its payment once each, with whose they are, and not what was keyed within its level', async () => {
		// 41 days late, over the 30 of supplier bills; the other is 19 days late.
		const old = await shop.bill(supplierId, 1_000, '2026-10-10');
		await shop.bill(supplierId, 2_000, '2026-11-01');
		// 15 days late, over the 7 of money: the bill's ₹1,180 with its GST.
		await shop.payBill(old.id, 1_180, '2026-11-05');
		const rows = await listed();
		expect(rows.map(({ kind, what, daysLate, amountINR }) => [kind, what, daysLate, amountINR])).toEqual([
			['money', 'paymentVoucher', 15, 1_180],
			['supplierBills', 'expenseBill', 41, 1_180],
		]);
		const [bill] = await lineOf((await shop.billNow(old.id)).number ?? '');
		expect(bill).toMatchObject({
			documentId: old.id,
			party: old.supplierName,
			place: 'One store',
			happenedOn: '2026-10-10',
			booksOn: null,
			status: 'to_look_at',
		});
		expect(bill.voucherId).toBeTruthy();
		expect(await late().waiting(everywhere)).toEqual({ count: 2 });
		expect([await listed({}, elsewhere), await late().waiting(elsewhere)]).toEqual([[], { count: 0 }]);
	});

	it('takes an entry off the list to look at when it is reversed or put on another day, not when its words change', async () => {
		await post('2026-11-13');
		const [turned, moved, reworded] = [
			await post('2026-11-01'),
			await post('2026-11-02'),
			await post('2026-11-03'),
		];
		const states = async () =>
			Promise.all(
				[turned, moved, reworded].map(async ({ number }) => (await lineOf(number)).map((r) => r.status)),
			);
		expect(await states()).toEqual([['to_look_at'], ['to_look_at'], ['to_look_at']]);
		await ledger().reverseEntry(
			turned.id,
			{ date: TODAY, reason: 'Entered twice by mistake', idempotencyKey: key() },
			owner,
		);
		await edited(moved.id, '2026-11-19', 'Rent set right', 1);
		const words = await edited(reworded.id, '2026-11-03', 'Rent of the store set right', 1);
		expect(await states()).toEqual([['undone'], ['undone'], ['to_look_at']]);
		// The line opens the version that stands.
		expect((await lineOf(reworded.number))[0].voucherId).toBe(words.id);
		expect(await late().waiting(everywhere)).toEqual({ count: 3 });
	});

	it('is seen once, whoever presses and however often, and changes nothing in the books', async () => {
		const waiting = await listed({ chip: 'to_look_at' });
		expect(waiting).toHaveLength(3);
		const ids = (await listed()).map(({ id }) => id);
		const books = await JournalVoucherModel.find({}).sort({ _id: 1 }).lean();
		const accountant = principal('adm_meera', ['accounts.post']);
		expect(await late().seen({ ids }, elsewhere, accountant)).toEqual({ marked: 0 });
		const pressed = await raceAtOnce(2, (n) => late().seen({ ids }, everywhere, n ? accountant : owner));
		expect(pressed.map((one) => one.ok)).toEqual([true, true]);
		const marked = pressed.map((one) => (one as { value: { marked: number } }).value.marked);
		expect(marked.sort()).toEqual([0, 3]);
		expect(await late().seen({ ids }, everywhere, owner)).toEqual({ marked: 0 });
		const lines = await AuditLogModel.find({ action: 'accounts.keyed_late.seen' }).lean();
		expect(lines.map((line) => line.entityId).sort()).toEqual(waiting.map(({ id }) => id).sort());
		expect(new Set(lines.map((line) => line.actorUserId)).size).toBe(1);
		expect(['adm_meera', OWNER_ID]).toContain(lines[0]?.actorUserId);
		expect(await late().waiting(everywhere)).toEqual({ count: 0 });
		expect((await listed({ chip: 'seen' })).map(({ id }) => id).sort()).toEqual(waiting.map(({ id }) => id).sort());
		expect(await JournalVoucherModel.find({}).sort({ _id: 1 }).lean()).toEqual(books);
	});

	it('leaves no line for an entry that was not saved', async () => {
		const [before, vouchers] = [(await listed()).length, await JournalVoucherModel.countDocuments()];
		let fails = true;
		ledger().onPosted(async () => {
			if (fails) throw new Error('undone on purpose');
		});
		await expect(post('2026-11-01')).rejects.toThrow('undone on purpose');
		expect([(await listed()).length, await JournalVoucherModel.countDocuments()]).toEqual([before, vouchers]);
		fails = false;
		await post('2026-11-01');
		expect(await listed()).toHaveLength(before + 1);
	});

	it('lists a provider’s invoice once when the database runs its save again, and not one that was refused', async () => {
		const methods = service(app, PaymentMethodsService);
		const row = (await methods.rows()).find((one) => one.gateway === 'ccavenue');
		if (!row) throw new Error('no gateway row');
		await methods.setFees(
			row.id,
			PaymentMethodFeesWrite.parse({ feeInvoicesFrom: supplierId, chargesLedgerId: null, version: row.version }),
			null,
		);
		// Nothing is posted before its Match, so its own line in the log is what the list reads.
		const save = (number: string) =>
			service(app, FeeInvoicesService).create(
				FeeInvoiceWrite.parse({
					methodRowId: row.id,
					month: '2026-09',
					number,
					date: '2026-09-30',
					lines: [{ what: 'Charges', taxableINR: 100, gstINR: 18, how: 'keptFromPayouts' }],
				}),
				owner,
			);
		const log = service(app, EditLogService);
		const append = log.append.bind(log);
		const lostStep = new (getMongoose().mongo.MongoError)('the step was lost after its line was written');
		lostStep.addErrorLabel('TransientTransactionError');
		const spied = vi.spyOn(log, 'append').mockImplementationOnce(async (...line) => {
			await append(...line);
			throw lostStep;
		});
		const invoice = await save('CCA/9');
		expect(spied).toHaveBeenCalledTimes(2);
		spied.mockRestore();
		expect(await lineOf('CCA/9')).toMatchObject([{ documentId: invoice.id, daysLate: 51, amountINR: 118 }]);
		await expect(save('CCA/10')).rejects.toThrow('fee_invoice_month_taken');
		expect(await lineOf('CCA/10')).toEqual([]);
	});
});
