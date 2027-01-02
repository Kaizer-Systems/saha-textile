import type { NumberSeries, NumberSeriesKey } from '@saha-textile/contracts';
import { COMPANY_NUMBER_SCOPE } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { isDuplicateKeyError, raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { connectMongo, disconnectMongo } from '../src/connection';
import {
	SERIES_MOVED_TO_REGISTRATIONS,
	countVouchersPerRegistration,
	seedRegistrationCounters,
} from '../src/migrations/vouchers-per-registration';
import { GstRegistrationModel } from '../src/models/company.model';
import { IssuedNumberModel } from '../src/models/issued-number.model';
import { SequenceModel } from '../src/models/purchasing.model';
import { REFUND_VOUCHER_OLD_NUMBER_INDEX, RefundVoucherModel } from '../src/models/returns.model';
import { OLD_NUMBER_INDEX, PaymentVoucherModel, SelfInvoiceModel } from '../src/models/self-invoices.model';
import { MongoNumberAllocator, counterId } from '../src/repositories/purchasing.repository';
import { MongoTransactionManager } from '../src/transaction-manager';

import { hasMongoEnv, insertRaw, runPrefix } from './mongo-test-env';

/**
 * Vouchers counted by GST registration, and the papers split from them (numbering review, 23 Dec 2026, N3 and N4):
 *  - two writers on each new or moved series get n and n+1, with one register line each;
 *  - release step 0049 gives earlier vouchers their registration, swaps "one number in the company" for "one number
 *    per registration", and raises each registration's counter to the company's; run twice it changes nothing more;
 *  - after it, each registration's next voucher is above every number the company counted, and a second
 *    registration's voucher with the same number as the first's is not refused.
 * Everything is counted in a year and under registrations of this run's own, on a test database:
 *   node scripts/secrets/test-login.mjs run saha_textile_s3b_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/vouchers-per-registration.persistence.test.ts
 */
describe.skipIf(!hasMongoEnv())('vouchers per GST registration (integration, rs0)', () => {
	const scope = runPrefix('n4');
	const [regA, regB] = [`${scope}regA`, `${scope}regB`];
	/** A year no other run counts in. */
	const year = String(3000 + Math.floor(Math.random() * 6000));
	const transactions = new MongoTransactionManager();
	const facts = { day: '2026-11-20', holder: null, by: 'adm_test', at: '2026-11-20T06:00:00.000Z' };
	const key = (series: NumberSeries, of: string, in_ = year): NumberSeriesKey => ({ series, scope: of, year: in_ });
	const print = (of: NumberSeriesKey) => (count: number) => `${of.series}/${of.year}/${count}`;
	/** One document saved by one copy of the API: its own allocator, its own transaction. */
	const post = (of: NumberSeriesKey) =>
		transactions.withTransaction((context) => new MongoNumberAllocator().issue(of, print(of), facts, context));
	const counter = async (of: NumberSeriesKey) => (await SequenceModel.findById(counterId(of)).lean().exec())?.seq;
	const indexNames = async (model: { collection: { indexes(): Promise<Array<{ name?: string }>> } }) =>
		(await model.collection.indexes()).map((index) => index.name);

	beforeAll(async () => {
		await connectMongo();
		await IssuedNumberModel.syncIndexes();
	});
	afterAll(async () => {
		await SequenceModel.deleteMany({ _id: { $regex: `(@${scope}|:${year}$)` } });
		await IssuedNumberModel.deleteMany({ $or: [{ scope: { $regex: `^${scope}` } }, { year }] });
		await GstRegistrationModel.deleteMany({ _id: { $in: [regA, regB] } });
		for (const model of [RefundVoucherModel, PaymentVoucherModel, SelfInvoiceModel])
			await model.deleteMany({ _id: { $regex: `^${scope}` } });
		await disconnectMongo();
	});

	it('gives two writers on each new or moved series n and n+1, with one register line each', async () => {
		// The three series the company counts (PR, MR, SP) and the four each registration counts for itself now.
		const series: Array<[NumberSeries, string]> = [
			['purchaseReturnNote', `${scope}company`],
			['moneyReceipt', `${scope}company`],
			['supplierPayment', `${scope}company`],
			...SERIES_MOVED_TO_REGISTRATIONS.map((moved): [NumberSeries, string] => [moved, `${scope}own`]),
		];
		for (const [name, of] of series) {
			const one = key(name, of, '2026-27');
			const two = await raceAtOnce(2, () => post(one));
			expect(two.every((result) => result.ok)).toBe(true);
			expect(two.map((result) => (result.ok ? result.value.count : 0)).sort()).toEqual([1, 2]);
			const lines = await IssuedNumberModel.find({ series: name, scope: of }).sort({ count: 1 }).lean().exec();
			expect(lines.map((line) => line.number)).toEqual([`${name}/2026-27/1`, `${name}/2026-27/2`]);
		}
	});

	it('raises each registration’s counter to the company’s, once, and the next voucher of each is above it', async () => {
		// The company counted 41 receipts in the year; its refund voucher counter fell behind its papers (3, with number
		// 57 in the register); payment vouchers were counted in a year with no counter left; self-invoices not at all.
		await SequenceModel.create({ _id: counterId(key('receipt', COMPANY_NUMBER_SCOPE)), seq: 41 });
		await SequenceModel.create({ _id: counterId(key('refundVoucher', COMPANY_NUMBER_SCOPE)), seq: 3 });
		const found = { ...facts, issuedBy: null, issuedAt: facts.at, source: 'found' };
		const company = (series: NumberSeries, count: number) => {
			const line = {
				...key(series, COMPANY_NUMBER_SCOPE),
				count,
				number: `${series}/${year}/${count}`,
				...found,
			};
			return insertRaw(IssuedNumberModel, { _id: `${series}|company|${line.number}`, ...line });
		};
		await company('refundVoucher', 57);
		await company('paymentVoucher', 12);

		const raised = await seedRegistrationCounters([regA, regB]);
		expect(raised).toBeGreaterThanOrEqual(6);
		for (const registration of [regA, regB]) {
			expect(await counter(key('receipt', registration))).toBe(41);
			expect(await counter(key('refundVoucher', registration))).toBe(57);
			expect(await counter(key('paymentVoucher', registration))).toBe(12);
			expect(await counter(key('selfInvoice', registration))).toBeUndefined();
		}
		// Run again, and at the same moment by two copies: nothing more to raise, nothing lowered.
		expect(await seedRegistrationCounters([regA, regB])).toBe(0);
		const twice = await raceAtOnce(2, () => seedRegistrationCounters([regA, regB]));
		expect(twice.map((result) => (result.ok ? result.value : -1))).toEqual([0, 0]);

		// Each registration carries on above every number the company counted that year.
		expect((await post(key('receipt', regA))).count).toBe(42);
		expect((await post(key('refundVoucher', regA))).count).toBe(58);
		// A second registration's first voucher prints the same number as the first's and is not refused.
		const second = await post(key('receipt', regB));
		expect(second).toMatchObject({ count: 42, number: `receipt/${year}/42`, scope: regB });
		// A registration that has moved on is never taken back by a later run.
		expect(await seedRegistrationCounters([regA, regB])).toBe(0);
		expect(await counter(key('receipt', regA))).toBe(42);
		// A self-invoice of a year the company never counted in starts at 1 for each registration.
		expect((await post(key('selfInvoice', regA))).count).toBe(1);
		expect((await post(key('selfInvoice', regB))).count).toBe(1);
	});

	it('release step 0049: earlier vouchers get their registration, the unique rule becomes one number per registration, twice over', async () => {
		// A database as it was: one number in the whole company on each store, and vouchers with no registration.
		for (const model of [RefundVoucherModel, PaymentVoucherModel])
			await model.collection.createIndex({ number: 1 }, { unique: true });
		await SelfInvoiceModel.collection.createIndex(
			{ number: 1 },
			{ unique: true, partialFilterExpression: { number: { $type: 'string' } } },
		);
		// Two registrations of this run's own (a GSTIN is unique among registrations), switched off: the oldest one in use
		// would be the home registration.
		await GstRegistrationModel.collection.insertMany([
			{ _id: regA as never, gstin: `${scope}A`, active: false },
			{ _id: regB as never, gstin: `${scope}B`, active: false },
		]);
		await insertRaw(RefundVoucherModel, {
			_id: `${scope}rf_old`,
			number: `${scope}RF/7`,
			paymentId: `${scope}pay_1`,
			eventKey: 'legacy:old',
			orderId: `${scope}ord_none`,
		});
		await insertRaw(PaymentVoucherModel, {
			_id: `${scope}pv_old`,
			number: `${scope}PV/9`,
			against: { kind: 'expenseBill', id: `${scope}eb_1`, number: 'EB/1' },
			locationId: null,
		});

		const first = await countVouchersPerRegistration();
		expect(first).toContain('1 refund voucher and 1 payment voucher given the GST registration');
		expect(first).toContain('3 old indexes dropped');
		const refund = await RefundVoucherModel.findById(`${scope}rf_old`).lean().exec();
		const payment = await PaymentVoucherModel.findById(`${scope}pv_old`).lean().exec();
		// No place and no home registration on this database: counted for the company, as issued.
		expect(refund).toMatchObject({ number: `${scope}RF/7`, gstRegistrationId: null });
		expect(payment).toMatchObject({ number: `${scope}PV/9`, gstRegistrationId: null, paper: 'paymentVoucher' });
		expect(await indexNames(RefundVoucherModel)).not.toContain(REFUND_VOUCHER_OLD_NUMBER_INDEX);
		expect(await indexNames(PaymentVoucherModel)).not.toContain(OLD_NUMBER_INDEX);
		expect(await indexNames(SelfInvoiceModel)).not.toContain(OLD_NUMBER_INDEX);
		for (const model of [RefundVoucherModel, PaymentVoucherModel, SelfInvoiceModel])
			expect(await indexNames(model)).toContain('gstRegistrationId_1_number_1');

		// Twice: nothing more to mark, to drop or to raise.
		const again = await countVouchersPerRegistration();
		expect(again).toContain('0 refund vouchers and 0 payment vouchers given the GST registration');
		expect(again).toContain('0 old indexes dropped');
		expect(again).toContain('0 registration counters raised');

		// One number per registration: two registrations each keep number 1; the same registration cannot keep it twice.
		const voucher = (id: string, gstRegistrationId: string) => ({
			_id: `${scope}${id}`,
			number: `${scope}PV/1`,
			gstRegistrationId,
		});
		await insertRaw(PaymentVoucherModel, voucher('pv_a', regA));
		await insertRaw(PaymentVoucherModel, voucher('pv_b', regB));
		const repeat = await insertRaw(PaymentVoucherModel, voucher('pv_a2', regA)).then(
			() => null,
			(error: unknown) => error,
		);
		expect(isDuplicateKeyError(repeat)).toBe(true);
		const refundOf = (id: string, gstRegistrationId: string) => ({
			...voucher(id, gstRegistrationId),
			paymentId: `${scope}${id}`,
			eventKey: 'cancel',
		});
		await insertRaw(RefundVoucherModel, refundOf('rf_a', regA));
		await insertRaw(RefundVoucherModel, refundOf('rf_b', regB));
		expect(
			isDuplicateKeyError(
				await insertRaw(RefundVoucherModel, refundOf('rf_a2', regA)).then(
					() => null,
					(error: unknown) => error,
				),
			),
		).toBe(true);
		const invoice = (id: string, gstRegistrationId: string, number: string | null) => ({
			_id: `${scope}${id}`,
			supplierId: 'sup_1',
			number,
			gstRegistrationId,
		});
		await insertRaw(SelfInvoiceModel, invoice('si_a', regA, `${scope}SI/1`));
		await insertRaw(SelfInvoiceModel, invoice('si_b', regB, `${scope}SI/1`));
		// Drafts have no number and never clash.
		await insertRaw(SelfInvoiceModel, invoice('si_d1', regA, null));
		await insertRaw(SelfInvoiceModel, invoice('si_d2', regA, null));
		expect(
			isDuplicateKeyError(
				await insertRaw(SelfInvoiceModel, invoice('si_a2', regA, `${scope}SI/1`)).then(
					() => null,
					(error: unknown) => error,
				),
			),
		).toBe(true);
	});
});
