import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { addPaymentVoucherTdsFields } from '../src/migrations/payment-voucher-tds-fields';
import { DocumentFormatModel } from '../src/models/index';
import { hasMongoEnv, runPrefix } from './mongo-test-env';

/** Migration 0017 (brief 26 revision 6, C4) against the real replica set, on this run's formats only. */
describe.runIf(hasMongoEnv())('payment voucher formats gain the TDS rows (rs0)', () => {
	const P = runPrefix('pvtds');
	const blocks = (payment: string[]) => [
		{ id: 'facts', type: 'facts', fields: ['voucherNo', 'date', 'against'] },
		{ id: 'payment', type: 'payment', fields: payment },
		{ id: 'footer', type: 'footer', fields: ['pageNumber'] },
	];
	const format = (key: string, doc: string, payment: string[]) =>
		DocumentFormatModel.create({ _id: `${P}${key}`, doc, name: `${P}${key}`, blocks: blocks(payment) });
	const fieldsOf = async (key: string) =>
		((await DocumentFormatModel.findById(`${P}${key}`).lean().exec())?.blocks as { fields: string[] }[]).map(
			(block) => block.fields,
		);

	beforeAll(async () => {
		await connectMongo();
	});

	afterAll(async () => {
		await DocumentFormatModel.deleteMany({ _id: new RegExp(`^${P}`) }).exec();
		await disconnectMongo();
	});

	it('puts Bill amount and TDS deducted above the amount paid, once, in payment vouchers only', async () => {
		await format('standard', 'paymentVoucher', ['amount', 'method', 'reference', 'rcmTax']);
		await format('done', 'paymentVoucher', ['billAmount', 'tdsDeducted', 'amount']);
		await format('receipt', 'receipt', ['amount', 'method']);
		expect(await addPaymentVoucherTdsFields()).toMatch(/^added the TDS rows to \d+ payment voucher formats?$/);
		expect(await fieldsOf('standard')).toEqual([
			['voucherNo', 'date', 'against'],
			['billAmount', 'tdsDeducted', 'amount', 'method', 'reference', 'rcmTax'],
			['pageNumber'],
		]);
		expect((await fieldsOf('done'))[1]).toEqual(['billAmount', 'tdsDeducted', 'amount']);
		expect((await fieldsOf('receipt'))[1]).toEqual(['amount', 'method']);
		await format('copy', 'paymentVoucher', ['method', 'amount']);
		expect(await addPaymentVoucherTdsFields()).toBe('added the TDS rows to 1 payment voucher format');
		expect((await fieldsOf('copy'))[1]).toEqual(['billAmount', 'tdsDeducted', 'method', 'amount']);
		expect(await addPaymentVoucherTdsFields()).toBe('added the TDS rows to 0 payment voucher formats');
		expect((await fieldsOf('standard'))[1]).toHaveLength(6);
	});
});
