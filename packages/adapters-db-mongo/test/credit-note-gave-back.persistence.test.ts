import { CreditNote } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { keepWhatCreditNoteRefundsGaveBack } from '../src/migrations/credit-note-gave-back';
import { JournalVoucherModel, LedgerModel } from '../src/models/ledger.model';
import { OrderModel } from '../src/models/order.model';
import { PaymentModel } from '../src/models/orders-build.model';
import { CreditNoteModel } from '../src/models/returns.model';
import { refundMoneyFaults } from '../src/release/refund-money-check';

import { hasMongoEnv, insertRaw, runPrefix } from './mongo-test-env';

/**
 * Release step 0115 (review R1-01, R1-06): a refund settled before its amount was kept takes it from its own entries;
 * two runs at once write it once, a second run changes nothing, and a refund its documents do not prove is named.
 * On a test database only.
 */
describe.skipIf(!hasMongoEnv())('what older credit note refunds gave back (integration, rs0)', () => {
	const scope = runPrefix('s37_back');
	const at = '2026-12-20T06:00:00.000Z';
	let debtors = '';

	const voucher = (id: string, fromCustomersPaise: number) =>
		insertRaw(JournalVoucherModel, {
			_id: `${scope}${id}`,
			number: `${scope}${id}`,
			kind: 'document',
			date: '2026-12-20',
			narration: 'Refund',
			lines: [
				{ ledgerId: debtors, locationId: `${scope}loc`, debitPaise: fromCustomersPaise, creditPaise: 0 },
				{ ledgerId: `${scope}bank`, locationId: `${scope}loc`, debitPaise: 0, creditPaise: fromCustomersPaise },
			],
			source: { type: 'creditNoteRefund', id: `${scope}${id}`, number: null },
			totalPaise: fromCustomersPaise,
			createdAt: at,
		});

	const note = async (id: string, orderId: string, refund: Record<string, unknown>) => {
		const { id: _id, ...doc } = CreditNote.parse({
			id: `${scope}${id}`,
			number: `${scope}${id}`,
			status: 'issued',
			kind: 'goods_returned',
			date: '2026-12-20',
			invoiceId: `${scope}inv_${orderId}`,
			invoiceNumber: 'TI/26-27/000001',
			invoiceDate: '2026-12-18',
			gstRegistrationId: `${scope}reg`,
			gstin: `${scope}19AAAAA0000A1Z5`,
			locationId: `${scope}loc`,
			orderId: `${scope}${orderId}`,
			orderNumber: `${scope}${orderId}`,
			buyer: { name: 'A buyer', stateCode: '19' },
			placeOfSupply: '19',
			interState: false,
			reason: 'Returned',
			refundTo: 'original_payment',
			lines: [
				{
					lineId: 'a',
					sku: 'V1',
					title: 'Red Katan',
					hsn: '5007',
					quantity: 1,
					unitPriceINR: 4_680,
					ratePercent: 5,
					taxableINR: 4_457.14,
					cgstINR: 111.43,
					sgstINR: 111.43,
					totalINR: 4_680,
				},
			],
			taxableINR: 4_457.14,
			cgstINR: 111.43,
			sgstINR: 111.43,
			igstINR: 0,
			roundOffINR: 0,
			totalINR: 4_680,
			deadline: '2027-11-30',
			issuedAt: at,
			createdAt: at,
			refund: {
				...refund,
				...(typeof refund.voucherId === 'string' ? { voucherId: `${scope}${refund.voucherId}` } : {}),
			},
		});
		await insertRaw(CreditNoteModel, { _id, ...doc });
	};
	const refundOf = async (id: string) =>
		(await CreditNoteModel.findById(`${scope}${id}`).lean<{ refund: CreditNote['refund'] }>().exec())?.refund;

	const payment = (id: string, orderId: string, amountINR: number, patch: Record<string, unknown> = {}) =>
		insertRaw(PaymentModel, {
			_id: `${scope}${id}`,
			orderId: `${scope}${orderId}`,
			method: 'bankTransfer',
			state: 'received',
			amountINR,
			currency: 'INR',
			amount: amountINR,
			receivedOn: '2026-12-18',
			recordedAt: at,
			...patch,
		});

	const order = (id: string, businessId: string | null) =>
		insertRaw(OrderModel, {
			_id: `${scope}${id}`,
			orderNumber: `${scope}${id}`,
			status: 'delivered',
			currency: 'INR',
			subtotalINR: 9_360,
			subtotalPaid: 9_360,
			totalINR: 9_360,
			totalPaid: 9_360,
			channel: 'admin',
			coupons: [],
			statusTimeline: [{ status: 'delivered', at }],
			history: [],
			userId: null,
			revision: 1,
			attention: [],
			buyer: { kind: businessId ? 'business' : 'guest', name: 'A buyer', businessId },
			lines: [],
			createdAt: new Date(at),
			updatedAt: new Date(at),
		});

	beforeAll(async () => {
		await connectMongo();
		const known = await LedgerModel.findOne({ systemKey: 'debtors_control' }).lean<{ _id: string }>().exec();
		debtors = known?._id ?? `${scope}debtors`;
		if (!known)
			await insertRaw(LedgerModel, {
				_id: debtors,
				systemKey: 'debtors_control',
				name: 'Customers (Debtors)',
				groupId: `${scope}group`,
				nature: 'asset',
				active: true,
				createdAt: at,
				updatedAt: at,
			});
		// Refunded by bank transfer: the order still owed ₹2,000, so ₹2,680 of the ₹4,680 went back.
		await voucher('v1', 268_000);
		await note('CN1', 'o1', { status: 'paid', method: 'bank_transfer', voucherId: 'v1', reference: 'UTR1' });
		// The same, with an entry that is not in the books.
		await note('CN2', 'o2', { status: 'paid', method: 'upi', voucherId: 'gone', reference: 'UPI1' });
		// Kept on a business account whose order nobody paid on, and one for a buyer with no account of ours.
		await order('o3', `${scope}biz`);
		await note('CN3', 'o3', { status: 'kept' });
		await order('o4', null);
		await note('CN4', 'o4', { status: 'kept' });
		// Still due: nothing to say.
		await note('CN5', 'o5', { status: 'due' });
		// The order of CN1: paid ₹7,360 of ₹9,360.
		await order('o1', null);
		await payment('p1', 'o1', 7_360);
	});
	afterAll(async () => {
		const mine = { _id: { $regex: `^${scope}` } };
		await CreditNoteModel.deleteMany(mine).exec();
		await JournalVoucherModel.deleteMany(mine).exec();
		await OrderModel.deleteMany(mine).exec();
		await PaymentModel.deleteMany(mine).exec();
		await LedgerModel.deleteMany(mine).exec();
		await disconnectMongo();
	});

	it('takes each amount from the refund’s own entries, once, and names what they do not prove', async () => {
		const [one, two] = await Promise.all([
			keepWhatCreditNoteRefundsGaveBack(),
			keepWhatCreditNoteRefundsGaveBack(),
		]);
		expect((await refundOf('CN1'))?.gaveBack).toEqual([{ way: 'bank_transfer', amountINR: 2_680 }]);
		expect((await refundOf('CN3'))?.gaveBack).toEqual([]);
		for (const id of ['CN2', 'CN4', 'CN5']) expect(await refundOf(id)).not.toHaveProperty('gaveBack');
		for (const said of [one, two]) {
			expect(said).toContain(`do not prove the amount`);
			expect(said).toContain(`${scope}CN2 of order ${scope}o2 (₹4680.00)`);
			expect(said).not.toContain(`${scope}CN4`);
		}
		const again = await keepWhatCreditNoteRefundsGaveBack();
		expect(again).toContain('no settled credit note refund needed its amount');
	});

	it('counts what a note gave back, never its total, when refunds are compared with payments', async () => {
		// By its total the order would read ₹4,680 back; a second note’s refund of ₹4,680 makes ₹7,360 of ₹7,360.
		await voucher('v6', 468_000);
		await note('CN6', 'o1', {
			status: 'paid',
			method: 'bank_transfer',
			voucherId: 'v6',
			reference: 'UTR6',
			gaveBack: [{ way: 'bank_transfer', amountINR: 4_680 }],
		});
		const mine = (await refundMoneyFaults()).filter((row) => row.orderId === `${scope}o1`);
		expect(mine).toEqual([]);
	});
});
