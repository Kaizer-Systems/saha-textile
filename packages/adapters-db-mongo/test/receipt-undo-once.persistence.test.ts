import type { LedgerEntry, OrderPayment, TdsReceivable } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { expectOneWinner } from '../../../scripts/test-support/race.mjs';
import { connectMongo, disconnectMongo } from '../src/connection';
import { TaxInvoiceModel } from '../src/models/ledger.model';
import { TdsReceivableModel } from '../src/models/cash.model';
import { LedgerEntryModel, PaymentModel } from '../src/models/orders-build.model';
import { MongoTaxInvoiceRepository } from '../src/repositories/ledger.repository';
import { MongoLedgerRepository, MongoOrderPaymentRepository } from '../src/repositories/orders-build.repository';
import { MongoTdsRepository } from '../src/repositories/tds.repository';
import { MongoTransactionManager } from '../src/transaction-manager';

import { hasMongoEnv, insertRaw, runPrefix } from './mongo-test-env';

/**
 * "Cheque bounced" and "Receipt entered wrongly", exactly once with two people or two copies of the API at the same
 * moment (audit A-31):
 *  - a payment is taken back by one guarded write: of two at once, one; one a refund has claimed from, never;
 *  - a receipt's shares are found by its number, oldest first;
 *  - the row a receipt taken back leaves on the customer's account has an id of its own, so it is written once;
 *  - an order's invoices on credit are read by the reminder round again.
 * On a test database only:
 *   node scripts/secrets/test-login.mjs run saha_textile_s10_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/receipt-undo-once.persistence.test.ts
 */
describe.skipIf(!hasMongoEnv())('a receipt taken back, exactly once (integration, rs0)', () => {
	const scope = runPrefix('s10b_receipt');
	const transactions = new MongoTransactionManager();
	const payments = new MongoOrderPaymentRepository();
	const at = '2026-12-24T06:00:00.000Z';
	const receiptNumber = `${scope}RC`;
	const payment = (id: string, orderId: string, amountINR: number, recordedAt = at): OrderPayment => ({
		id: `${scope}${id}`,
		orderId: `${scope}${orderId}`,
		method: 'onAccount',
		state: 'received',
		amountINR,
		currency: 'INR',
		amount: amountINR,
		reference: 'CHQ 000123',
		gateway: null,
		paypal: null,
		collector: null,
		collectedBy: null,
		receivedOn: '2026-12-10',
		receiptNumber,
		note: null,
		proofMediaId: null,
		recordedBy: null,
		recordedAt,
	});
	const mark = (index: number): NonNullable<OrderPayment['voided']> => ({
		why: 'bounced',
		on: '2026-12-17',
		reason: `funds insufficient (${index})`,
		at: `2026-12-24T06:00:0${index}.000Z`,
		by: `adm_${index}`,
		voucherId: null,
	});

	beforeAll(async () => {
		await connectMongo();
	});
	afterAll(async () => {
		await PaymentModel.deleteMany({ _id: { $regex: `^${scope}` } });
		await LedgerEntryModel.deleteMany({ _id: { $regex: `^led_${scope}` } });
		await TaxInvoiceModel.deleteMany({ _id: { $regex: `^${scope}` } });
		await TdsReceivableModel.deleteMany({ _id: { $regex: `^${scope}` } });
		await disconnectMongo();
	});

	it('a receipt’s shares are found by its number, oldest first, and each is taken back once', async () => {
		await payments.save(payment('second', 'order_b', 4_000, '2026-12-24T06:00:02.000Z'));
		await payments.save(payment('first', 'order_a', 6_000, '2026-12-24T06:00:01.000Z'));
		const shares = await payments.listByReceiptNumber(receiptNumber);
		expect(shares.map((share) => [share.orderId, share.amountINR])).toEqual([
			[`${scope}order_a`, 6_000],
			[`${scope}order_b`, 4_000],
		]);
		// Two people press at the same moment: one takes the payment back, the other changes nothing.
		const { winner } = await expectOneWinner(2, (index: number) =>
			transactions.withTransaction(async (context) =>
				(await payments.voidPayment(`${scope}first`, mark(index), context)) ? index + 1 : 0,
			),
		);
		const first = (await payments.findById(`${scope}first`)) as OrderPayment;
		expect([first.state, first.voided]).toEqual(['void', mark((winner.value as number) - 1)]);
		// The other share still counts until its own turn; a third press on the first changes nothing.
		expect((await payments.findById(`${scope}second`))?.state).toBe('received');
		expect(
			await transactions.withTransaction((context) => payments.voidPayment(`${scope}first`, mark(9), context)),
		).toBe(false);
		expect((await payments.findById(`${scope}first`))?.voided).toEqual(first.voided);
	});

	it('a payment a refund has claimed from is never taken back', async () => {
		// A payment of another receipt: never found under this receipt's number.
		await payments.save({ ...payment('claimed', 'order_c', 2_500), receiptNumber: `${scope}RC-OTHER` });
		expect((await payments.listByReceiptNumber(receiptNumber)).map((share) => share.id)).toEqual([
			`${scope}first`,
			`${scope}second`,
		]);
		expect(
			await transactions.withTransaction((context) => payments.claimRefund(`${scope}claimed`, 100, context)),
		).toBe(true);
		expect(
			await transactions.withTransaction((context) => payments.voidPayment(`${scope}claimed`, mark(1), context)),
		).toBe(false);
		expect((await payments.findById(`${scope}claimed`))?.state).toBe('received');
	});

	it('the row a bounced receipt leaves on the account is written once, by its own id', async () => {
		const accounts = new MongoLedgerRepository();
		const row = (index: number): LedgerEntry => ({
			id: `led_${scope}receipt_bounced`,
			businessId: `${scope}business`,
			side: 'receivable',
			kind: 'receiptBounced',
			amountINR: 10_000,
			documentType: 'receipt',
			documentId: `${scope}receipt`,
			documentNumber: receiptNumber,
			dueOn: null,
			note: `Returned on 2026-12-17 (${index})`,
			reversalOf: null,
			agreement: null,
			at: `2026-12-24T06:00:0${index}.000Z`,
			by: `adm_${index}`,
		});
		await expectOneWinner(2, (index: number) =>
			transactions.withTransaction((context) => accounts.append(row(index), context)),
		);
		const rows = await accounts.forDocument(`${scope}receipt`);
		expect(rows.map((entry) => [entry.kind, entry.amountINR])).toEqual([['receiptBounced', 10_000]]);
	});

	it('only the TDS rows of the receipt taken back are marked reversed', async () => {
		const tds = new MongoTdsRepository();
		const row = (id: string, receiptId: string): TdsReceivable => ({
			id: `${scope}${id}`,
			date: '2026-12-10',
			businessId: `${scope}business`,
			partyName: 'A buyer',
			section: '194Q',
			amountINR: 100,
			receiptId: `${scope}${receiptId}`,
			receiptNumber,
			in26as: false,
			in26asOn: null,
			reversed: false,
			createdAt: at,
			createdBy: null,
		});
		await tds.insertReceivable(row('tds_a', 'receipt'));
		await tds.insertReceivable(row('tds_b', 'another_receipt'));
		await transactions.withTransaction((context) => tds.reverseReceivables(`${scope}receipt`, context));
		const mine = (await tds.receivables('2026-12-10', '2026-12-10')).filter((r) => r.id.startsWith(scope));
		expect(mine.map((r) => [r.id, r.reversed]).sort()).toEqual([
			[`${scope}tds_a`, true],
			[`${scope}tds_b`, false],
		]);
	});

	it('an order’s invoices on credit lose their "nothing left due" mark, and no other order’s do', async () => {
		const invoices = new MongoTaxInvoiceRepository();
		const invoice = (id: string, orderId: string) =>
			insertRaw(TaxInvoiceModel, {
				_id: `${scope}${id}`,
				orderId: `${scope}${orderId}`,
				// One invoice per number under a GSTIN: each test invoice has its own.
				gstin: '19AAAAA0000A1Z5',
				number: `${scope}${id}`,
				status: 'issued',
				credit: { days: 30, dueOn: '2026-12-01', settledOn: '2026-12-12' },
			});
		await invoice('inv_a', 'order_a');
		await invoice('inv_z', 'order_z');
		await transactions.withTransaction((context) => invoices.reopenCredit(`${scope}order_a`, context));
		const credit = async (id: string) =>
			(await TaxInvoiceModel.findById(`${scope}${id}`).lean<{ credit: Record<string, unknown> }>().exec())
				?.credit;
		expect(await credit('inv_a')).toEqual({ days: 30, dueOn: '2026-12-01' });
		expect(await credit('inv_z')).toEqual({ days: 30, dueOn: '2026-12-01', settledOn: '2026-12-12' });
	});
});
