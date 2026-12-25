import { DEFAULT_DOCUMENT_NUMBERING, type OrderNumberFormat } from '@saha-textile/contracts';
import mongoose from 'mongoose';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { COLLECTION_NAMES } from '../src/collection-names';
import {
	fillIssuedNumbers,
	fillRegisterOfIssuedNumbers,
	registrationOfPlaces,
} from '../src/migrations/issued-numbers-fill';
import { GstRegistrationModel } from '../src/models/company.model';
import { LocationModel, OrderModel, SiteSettingModel } from '../src/models/index';
import { IssuedNumberModel } from '../src/models/issued-number.model';
import { ShopDetailsModel } from '../src/models/purchasing.model';

import { hasMongoEnv } from './mongo-test-env';
import { allStored, type Doc, dropOwnDatabase, ownDatabase, put } from './own-database';

/**
 * Release step 0039: every number already printed on a saved document goes in the register of issued numbers, under the
 * registration, year and count it was issued with, held by the document that has it. The documents are never changed.
 */
const at = '2026-11-05T06:30:00.000Z';
const GSTIN = { wb: '19DBYPS6736R1ZZ', mh: '27AAKFR1234M1ZY' };

/** Rows straight in a collection by its name: most of these papers are read by field, whatever their contract. */
const row = (name: keyof typeof COLLECTION_NAMES, ...docs: Doc[]) =>
	mongoose.connection.collection(COLLECTION_NAMES[name]).insertMany(docs as never[]);
const numbering = (over: Doc = {}) =>
	put(SiteSettingModel, { _id: 'orders.numbering', value: { ...DEFAULT_DOCUMENT_NUMBERING, ...over } });
const registration = (id: string, gstin: string) => ({
	_id: id,
	gstin,
	stateCode: gstin.slice(0, 2),
	terms: [{ from: '2020-04-01', kind: 'regular', scheme: 'monthly' }],
	createdAt: at,
	updatedAt: at,
});
const place = (id: string, stateCode: string, over: Doc = {}) => ({
	_id: id,
	name: `Place ${id}`,
	shortCode: id.slice(-3).toUpperCase(),
	stateCode,
	createdAt: at,
	updatedAt: at,
	...over,
});
const places = async () => {
	await put(ShopDetailsModel, { _id: 'shop', gstin: GSTIN.wb });
	await put(GstRegistrationModel, registration('reg_wb', GSTIN.wb), registration('reg_mh', GSTIN.mh));
	await put(
		LocationModel,
		place('loc_wbk', '19'),
		place('loc_pun', '27', { gstRegistrationId: 'reg_mh' }),
		place('loc_del', '07'),
	);
};
/** The register: number → `[series, scope, year, count, holder, issued by, issued at]`. */
const register = async () =>
	Object.fromEntries(
		(await allStored(IssuedNumberModel)).map((line) => {
			const holder = line.holder as { kind: string; id: string } | null;
			return [
				line.number,
				[
					line.series,
					line.scope,
					line.year,
					line.count,
					holder && `${holder.kind} ${holder.id}`,
					line.issuedBy,
					line.issuedAt,
				],
			];
		}),
	);

describe.skipIf(!hasMongoEnv())('step 0039: the register of issued numbers (integration, rs0)', () => {
	ownDatabase('issued_numbers');
	afterEach(() => vi.restoreAllMocks());
	const nothing =
		'0 numbers written to the register; 0 already there; 0 not a series number, passed over; no number found twice';

	it('writes nothing on a new database, with settings that cannot be read, or with no papers', async () => {
		await dropOwnDatabase();
		expect(await fillRegisterOfIssuedNumbers()).toBe(nothing);
		await row('ExpenseBill', { _id: 'eb', number: 'EB/26-27/000001', createdAt: at });
		await put(SiteSettingModel, { _id: 'orders.numbering', value: { order: { kind: 'unknown' } } });
		expect(await fillRegisterOfIssuedNumbers()).toBe(nothing);
		await SiteSettingModel.collection.deleteMany({});
		await mongoose.connection.collection(COLLECTION_NAMES.ExpenseBill).deleteMany({});
		await numbering();
		expect(await fillRegisterOfIssuedNumbers()).toBe(nothing);
	});

	it('names the registration of a place: its own, the home one in the home state, and the home one otherwise', async () => {
		expect((await registrationOfPlaces())('loc_wbk')).toBeNull();
		await put(ShopDetailsModel, { _id: 'shop', gstin: GSTIN.wb });
		// The shop's GSTIN has no registration record yet.
		expect((await registrationOfPlaces())('loc_wbk')).toBeNull();
		await ShopDetailsModel.collection.deleteMany({});
		await places();
		const of = await registrationOfPlaces();
		expect(['loc_wbk', 'loc_pun', 'loc_del', 'gone', null].map(of)).toEqual([
			'reg_wb',
			'reg_mh',
			'reg_wb',
			'reg_wb',
			'reg_wb',
		]);
	});

	it('takes the number of every paper, with its registration, year, count, holder, person and moment', async () => {
		await places();
		await numbering({
			series: {
				...DEFAULT_DOCUMENT_NUMBERING.series,
				stockAdjustment: {
					prefix: 'SA',
					separator: '-',
					includeFinancialYear: false,
					digits: 4,
					reset: 'never',
				},
			},
		});
		await row(
			'TaxInvoice',
			{
				_id: 't1',
				number: 'TI/26-27/000007',
				gstRegistrationId: 'reg_wb',
				date: '2026-11-05',
				issuedBy: 'staff_1',
			},
			// No year printed: the GST year of its day, in January the one that began in April before.
			{ _id: 't2', number: 'TI-5', gstRegistrationId: 'reg_wb', date: '2027-01-10' },
			// No GST year on that day; no day at all; a number of no series; a draft.
			{ _id: 't3', number: 'TI-6', date: '2016-05-05' },
			{ _id: 't4', number: 'TI/26-27/000008' },
			{ _id: 't5', number: 'OLD INVOICE 9', date: '2026-11-05' },
			{ _id: 't6', number: 'ZZ/26-27/000001', date: '2026-11-05' },
			{ _id: 't7', number: null, date: '2026-11-05' },
		);
		await row('CreditNote', { _id: 'c1', number: 'CN-26-27-3', issuedAt: at, postedBy: 'staff_2' });
		await row('StockAdjustment', { _id: 'sa1', number: 'SA-12', createdAt: at });
		await row(
			'JournalVoucher',
			{ _id: 'j1', number: 'JV/26-27/000001', firstVersionId: null, postedAt: at },
			// A changed entry keeps its number: the first version holds it.
			{ _id: 'j2_v2', number: 'JV/26-27/000002', firstVersionId: 'j2', postedAt: at },
		);
		await row(
			'StockTransfer',
			{
				_id: 'tr1',
				number: 'TR/26-27/000001',
				challanNumber: 'DC/26-27/000001',
				branchInvoice: { number: 'TI/26-27/000009', fromGstin: GSTIN.mh },
				fromLocationId: 'loc_pun',
				sentAt: at,
			},
			{
				_id: 'tr2',
				number: 'TR/26-27/000002',
				branchInvoice: { number: 'TI/26-27/000010', fromGstin: 'someone else' },
				fromLocationId: 'loc_wbk',
				sentAt: at,
			},
			// Between two places of one registration: a challan's number alone, and no branch invoice.
			{ _id: 'tr3', number: 'TR/26-27/000003', branchInvoice: null, fromLocationId: 'loc_wbk', sentAt: at },
		);
		await row(
			'PurchaseReturn',
			{
				_id: 'pr1',
				number: 'DN/26-27/000001',
				challanNumber: 'DC/26-27/000002',
				locationId: 'loc_wbk',
				sentAt: at,
			},
			{ _id: 'pr2', number: null, challanNumber: 'DC/26-27/000003', locationId: 'loc_pun', sentAt: at },
		);
		await row('Shipment', {
			_id: 's1',
			createdAt: at,
			challans: [
				{ id: 'ch1', number: 'DC/26-27/000004', date: '2026-11-07', invoiceId: 't1' },
				{ id: 'ch2', number: null },
				{ number: 'DC/26-27/000005', invoiceId: 'gone' },
			],
		});
		await row(
			'Payment',
			{ _id: 'p1', receiptNumber: 'RC/26-27/000001', method: 'upi', recordedAt: at, recordedBy: 'staff_3' },
			// The document number an on-account payment shows is not a receipt of its own.
			{ _id: 'p2', receiptNumber: 'RC/26-27/000099', method: 'onAccount', recordedAt: at },
		);
		await row(
			'LedgerEntry',
			{ _id: 'l1', kind: 'receipt', documentNumber: 'RC/26-27/000002', at, by: 'staff_4' },
			{ _id: 'l2', kind: 'invoice', documentNumber: 'TI/26-27/000007', at },
		);
		await row('PaymentDispute', {
			_id: 'pd1',
			recoveries: [{ receiptNumber: null }, { receiptNumber: 'MR/26-27/000001', at, by: 'staff_5' }],
		});
		await row(
			'PayrollRun',
			{
				_id: 'run_11',
				paidOn: '2026-11-30',
				createdAt: at,
				rows: [
					{ payslipNo: 'PS/26-27/000001', employeeId: 'e1' },
					{ payslipNo: null, employeeId: 'e2' },
					{ payslipNo: 'PS/26-27/000002' },
				],
			},
			{ _id: 'run_12', paidOn: null, createdAt: at, rows: [{ payslipNo: 'PS/26-27/000003', employeeId: 'e1' }] },
		);

		// Four are not a series number: t3, t4, t5 and t6.
		expect(await fillIssuedNumbers()).toEqual({ written: 23, alreadyThere: 0, notSeriesNumbers: 4, twice: [] });
		const year = '2026-27';
		const midnight = (day: string) => `${day}T00:00:00.000Z`;
		expect(await register()).toEqual({
			'TI/26-27/000007': ['taxInvoice', 'reg_wb', year, 7, 'taxInvoice t1', 'staff_1', midnight('2026-11-05')],
			'TI-5': ['taxInvoice', 'reg_wb', year, 5, 'taxInvoice t2', null, midnight('2027-01-10')],
			'CN-26-27-3': ['creditNote', 'company', year, 3, 'creditNote c1', 'staff_2', at],
			'SA-12': ['stockAdjustment', 'company', 'all', 12, 'stockAdjustment sa1', null, at],
			'JV/26-27/000001': ['journal', 'company', year, 1, 'journal j1', null, at],
			'JV/26-27/000002': ['journal', 'company', year, 2, 'journal j2', null, at],
			'TR/26-27/000001': ['stockTransfer', 'company', year, 1, 'transfer tr1', null, at],
			'DC/26-27/000001': ['deliveryChallan', 'reg_mh', year, 1, 'transfer tr1', null, at],
			'TI/26-27/000009': ['taxInvoice', 'reg_mh', year, 9, 'transfer tr1', null, at],
			'TR/26-27/000002': ['stockTransfer', 'company', year, 2, 'transfer tr2', null, at],
			'TI/26-27/000010': ['taxInvoice', 'company', year, 10, 'transfer tr2', null, at],
			'TR/26-27/000003': ['stockTransfer', 'company', year, 3, 'transfer tr3', null, at],
			'DN/26-27/000001': ['debitNote', 'reg_wb', year, 1, 'purchaseReturn pr1', null, at],
			'DC/26-27/000002': ['deliveryChallan', 'reg_wb', year, 2, 'purchaseReturn pr1', null, at],
			'DC/26-27/000003': ['deliveryChallan', 'reg_mh', year, 3, 'purchaseReturn pr2', null, at],
			'DC/26-27/000004': [
				'deliveryChallan',
				'reg_wb',
				year,
				4,
				'parcelChallan ch1',
				null,
				midnight('2026-11-07'),
			],
			'DC/26-27/000005': ['deliveryChallan', 'company', year, 5, 'parcelChallan s1', null, at],
			'RC/26-27/000001': ['receipt', 'company', year, 1, 'payment p1', 'staff_3', at],
			'RC/26-27/000002': ['receipt', 'company', year, 2, 'businessReceipt l1', 'staff_4', at],
			'MR/26-27/000001': ['moneyReceipt', 'company', year, 1, 'disputeRecovery pd1:2', 'staff_5', at],
			'PS/26-27/000001': ['payslip', 'company', year, 1, 'payslip run_11:e1', null, midnight('2026-11-30')],
			'PS/26-27/000002': [
				'payslip',
				'company',
				year,
				2,
				'payslip run_11:PS/26-27/000002',
				null,
				midnight('2026-11-30'),
			],
			'PS/26-27/000003': ['payslip', 'company', year, 3, 'payslip run_12:e1', null, at],
		});
		// Every line says it was found on a saved document, on no day of its own.
		expect(await IssuedNumberModel.countDocuments({ source: 'found', day: null })).toBe(
			await IssuedNumberModel.countDocuments({}),
		);
	});

	it('writes one line alone, and none the second time', async () => {
		await numbering();
		await row('ExpenseBill', { _id: 'eb', number: 'EB/26-27/000001', createdAt: at });
		expect(await fillRegisterOfIssuedNumbers()).toBe(
			'1 number written to the register; 0 already there; 0 not a series number, passed over; no number found twice',
		);
		const before = await register();
		expect(await fillRegisterOfIssuedNumbers()).toBe(
			'0 numbers written to the register; 1 already there; 0 not a series number, passed over; no number found twice',
		);
		expect(await register()).toEqual(before);
	});

	it('reports a number two papers hold, or two prints of one count, and changes neither', async () => {
		await numbering();
		await places();
		await row(
			'ExpenseBill',
			{ _id: 'eb1', number: 'EB/26-27/000001', createdAt: at },
			{ _id: 'eb2', number: 'EB/26-27/000001', createdAt: at },
			{ _id: 'eb3', number: 'EB-26-27-1', createdAt: at },
		);
		await row(
			'TaxInvoice',
			{ _id: 't1', number: 'TI/26-27/000001', gstRegistrationId: 'reg_wb', date: '2026-11-05' },
			{ _id: 't2', number: 'TI/26-27/000001', gstRegistrationId: 'reg_wb', date: '2026-11-05' },
		);
		// A line the register holds for nobody: the same number is that line, another print of its count is a clash.
		const nobody = {
			series: 'purchaseOrder',
			scope: 'company',
			year: '2026-27',
			count: 4,
			day: null,
			holder: null,
		};
		await put(IssuedNumberModel, {
			_id: 'purchaseOrder|company|PO/26-27/000004',
			...nobody,
			number: 'PO/26-27/000004',
			issuedBy: null,
			issuedAt: at,
			source: 'issued',
		});
		await row(
			'PurchaseOrder',
			{ _id: 'po1', number: 'PO/26-27/000004', createdAt: at },
			{ _id: 'po2', number: 'PO-26-27-4', createdAt: at },
		);
		expect(await fillRegisterOfIssuedNumbers()).toBe(
			'2 numbers written to the register; 1 already there; 0 not a series number, passed over; FOUND TWICE, nothing changed: ' +
				'TI/26-27/000001 under reg_wb (taxInvoice t1, taxInvoice t2); PO-26-27-4 (purchaseOrder po2); ' +
				'EB/26-27/000001 (expenseBill eb1, expenseBill eb2); EB-26-27-1 (expenseBill eb1, expenseBill eb3)',
		);
		expect((await register())['PO/26-27/000004']).toEqual([
			'purchaseOrder',
			'company',
			'2026-27',
			4,
			null,
			null,
			at,
		]);
	});

	it('names twenty numbers found twice and counts the rest', async () => {
		await numbering();
		for (let n = 1; n <= 21; n += 1)
			await row(
				'ExpenseClaim',
				{ _id: `a${n}`, number: `EC/26-27/${n}`, createdAt: at },
				{ _id: `b${n}`, number: `EC/26-27/${n}`, createdAt: at },
			);
		const said = await fillRegisterOfIssuedNumbers();
		expect(said).toMatch(
			/^21 numbers written to the register; 0 already there; .*FOUND TWICE, nothing changed: EC/,
		);
		expect(said).toContain('EC/26-27/20 (expenseClaim a20, expenseClaim b20); and 1 more');
	});

	it('stops when the register refuses a line for another reason', async () => {
		await numbering();
		await row('ExpenseBill', { _id: 'eb', number: 'EB/26-27/000001', createdAt: at });
		vi.spyOn(IssuedNumberModel, 'updateOne').mockReturnValueOnce({
			exec: () => Promise.reject(Object.assign(new Error('not authorized'), { code: 13 })),
		} as never);
		await expect(fillIssuedNumbers()).rejects.toThrow('not authorized');
	});

	describe('order numbers', () => {
		const orders = (order: OrderNumberFormat) =>
			Promise.all([
				numbering({ order }),
				put(
					OrderModel,
					{ _id: 'o1', orderNumber: 'ST/26-27/000003', placedAt: '2026-11-05T06:30:00.000Z' },
					{ _id: 'o2', orderNumber: 'ST/000009', createdAt: '2027-02-01T06:30:00.000Z' },
					{ _id: 'o3', orderNumber: 'ST1001', placedAt: at },
					{ _id: 'o4', orderNumber: 'ST1000', placedAt: at },
					{ _id: 'o5', orderNumber: 'XX/26-27/000004', placedAt: at },
					{ _id: 'o6', orderNumber: null, placedAt: at },
					{ _id: 'o7', orderNumber: 'ST/26-27/000005' },
				),
			]);

		it('takes the ones of a yearly sequence', async () => {
			await orders({ kind: 'financialYearSequence', prefix: 'ST', separator: '/', digits: 6 });
			expect(await fillIssuedNumbers()).toEqual({ written: 2, alreadyThere: 0, notSeriesNumbers: 5, twice: [] });
			expect(await register()).toEqual({
				'ST/26-27/000003': ['order', 'company', '2026-27', 3, 'order o1', null, at],
				'ST/000009': ['order', 'company', '2026-27', 9, 'order o2', null, '2027-02-01T06:30:00.000Z'],
			});
		});

		it('takes the ones of a running number, counted from the first one', async () => {
			await orders({ kind: 'runningNumber', prefix: 'ST', start: 1001, digits: 4 });
			expect(await fillIssuedNumbers()).toEqual({ written: 1, alreadyThere: 0, notSeriesNumbers: 6, twice: [] });
			expect(await register()).toEqual({ ST1001: ['order', 'company', 'all', 1, 'order o3', null, at] });
		});

		it('leaves random order numbers out: they are no series', async () => {
			await orders({ kind: 'yearMonthRandom', prefix: 'ST', separator: '-', randomDigits: 6 });
			expect(await fillIssuedNumbers()).toEqual({ written: 0, alreadyThere: 0, notSeriesNumbers: 0, twice: [] });
		});
	});
});
