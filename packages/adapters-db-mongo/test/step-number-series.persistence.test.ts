import { DEFAULT_DOCUMENT_NUMBERING, type SeriesFormat } from '@saha-textile/contracts';
import mongoose from 'mongoose';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { COLLECTION_NAMES } from '../src/collection-names';
import { listNumberSeriesThatRepeat } from '../src/migrations/number-series-that-repeat';
import { keepPurchaseNumberSeries } from '../src/migrations/purchase-number-series';
import { givePurchaseReturnsTheirOwnSeries, withGainedFields } from '../src/migrations/purchase-return-note-series';
import { refundVouchersPerEvent } from '../src/migrations/refund-voucher-per-event';
import { countVouchersPerRegistration } from '../src/migrations/vouchers-per-registration';
import { GstRegistrationModel } from '../src/models/company.model';
import { LocationModel, OrderModel, SiteSettingModel } from '../src/models/index';
import { IssuedNumberModel } from '../src/models/issued-number.model';
import { PaymentModel } from '../src/models/orders-build.model';
import {
	DocumentFormatModel,
	InventorySettingsModel,
	PurchaseReturnModel,
	SequenceModel,
	ShopDetailsModel,
} from '../src/models/purchasing.model';
import { REFUND_VOUCHER_OLD_PAYMENT_INDEX, RefundVoucherModel } from '../src/models/returns.model';
import { PaymentVoucherModel, SelfInvoiceModel } from '../src/models/self-invoices.model';

import { hasMongoEnv } from './mongo-test-env';
import { allStored, type Doc, dropOwnDatabase, everything, ownDatabase, put, stored } from './own-database';

/** Release steps 0037, 0038, 0048, 0049 and 0053: number series, their formats and counters, and the refund cap. */
const at = '2026-11-05T06:30:00.000Z';
const DEFAULT = DEFAULT_DOCUMENT_NUMBERING;
const settings = (over: Doc = {}) => put(SiteSettingModel, { _id: 'orders.numbering', value: { ...DEFAULT, ...over } });
const unreadable = () => put(SiteSettingModel, { _id: 'orders.numbering', value: { order: 'ST' } });
const series = (over: Record<string, Partial<SeriesFormat>>) => ({
	series: {
		...DEFAULT.series,
		...Object.fromEntries(
			Object.entries(over).map(([type, change]) => [type, { ...DEFAULT.series[type as 'journal'], ...change }]),
		),
	},
});
const saved = async () => (await stored(SiteSettingModel, 'orders.numbering'))?.value as typeof DEFAULT;
const refusal = Object.assign(new Error('not authorized'), { code: 13 });

describe.skipIf(!hasMongoEnv())('number series and their formats (integration, rs0)', () => {
	ownDatabase('number_series');
	afterEach(() => vi.restoreAllMocks());

	describe('step 0053: series that start again with no year in the number', () => {
		it('says so when no format was saved, when it cannot be read, and when every series carries its year', async () => {
			expect(await listNumberSeriesThatRepeat()).toBe(
				'no number formats were ever saved: every series carries its year',
			);
			await unreadable();
			expect(await listNumberSeriesThatRepeat()).toBe(
				'the saved numbering settings cannot be read; nothing listed',
			);
			await SiteSettingModel.collection.deleteMany({});
			await settings();
			expect(await listNumberSeriesThatRepeat()).toBe(
				'no series starts again each year without the year in its number',
			);
		});

		it('names the ones that would repeat, and those that issued already for the owner', async () => {
			const bare = { includeFinancialYear: false };
			// One that never starts again repeats nothing.
			const changed = series({ journal: bare, payslip: bare, expenseBill: { ...bare, reset: 'never' } });
			await settings(changed);
			expect(await listNumberSeriesThatRepeat()).toBe(
				'journal, payslip would repeat each year but issued nothing yet: add the year in Settings › Document numbering',
			);
			await put(IssuedNumberModel, { _id: 'j1', series: 'journal' }, { _id: 'j2', series: 'journal' });
			await SiteSettingModel.collection.deleteMany({});
			await settings({ ...changed, lockedTypes: ['payslip'] });
			const before = await everything();
			expect(await listNumberSeriesThatRepeat()).toBe(
				"FOR THE OWNER: these series start again each year with no year in the number and have already issued, so next year's first number would repeat and be refused: journal (JV, 2 issued); payslip (PS, 0 issued). Nothing was changed",
			);
			expect(await everything()).toEqual(before);
		});
	});

	describe('step 0038: purchase papers keep the format they issued with', () => {
		const nothing = 'no other purchase series had issued; no unused series needed six digits';

		it('saves the agreed formats on a new database and changes nothing more', async () => {
			expect(await keepPurchaseNumberSeries()).toBe(nothing);
			expect(await saved()).toEqual(DEFAULT);
			expect(await keepPurchaseNumberSeries()).toBe(nothing);
			expect(await saved()).toEqual(DEFAULT);
		});

		it('leaves settings it cannot read as they are', async () => {
			await unreadable();
			expect(await keepPurchaseNumberSeries()).toBe(
				'the saved numbering settings cannot be read; nothing changed',
			);
			expect(await saved()).toEqual({ order: 'ST' });
		});

		it('keeps and locks the format of a paper that issued, gives unused ones six digits, leaves a chosen one', async () => {
			// As the first settings had them: PE in five digits, PO in four, SC in three.
			await settings(
				series({
					purchaseEntry: { digits: 5 },
					purchaseOrder: { digits: 4 },
					stockCount: { digits: 3, separator: '-' },
				}),
			);
			await put(InventorySettingsModel, {
				_id: 'inventory',
				numberFormats: { purchaseEntry: 'BILL-{seq5}', openingStock: 'OS {seq}' },
			});
			await put(SequenceModel, { _id: 'PE:2026-27', seq: 9 }, { _id: 'OS:2026-27', seq: 1 });
			expect(await keepPurchaseNumberSeries()).toBe(
				'kept the issued format of purchaseEntry, openingStock and locked it; purchaseOrder now count in six digits; the old format of openingStock could not be read; its series is kept',
			);
			const first = await saved();
			expect(first.series.purchaseEntry).toEqual({
				prefix: 'BILL',
				separator: '-',
				includeFinancialYear: false,
				digits: 5,
				reset: 'fy',
			});
			expect(first.series.openingStock).toEqual(DEFAULT.series.openingStock);
			expect(first.series.purchaseOrder).toEqual(DEFAULT.series.purchaseOrder);
			// Its separator was chosen by a person.
			expect(first.series.stockCount).toEqual({ ...DEFAULT.series.stockCount, digits: 3, separator: '-' });
			expect(first.lockedTypes).toEqual(['purchaseEntry', 'openingStock']);
			// Another paper of the settings is not touched.
			expect(first.series.journal).toEqual(DEFAULT.series.journal);

			expect(await keepPurchaseNumberSeries()).toBe(
				`purchaseEntry, openingStock locked already, left alone; ${nothing}`,
			);
			expect(await saved()).toEqual(first);
		});

		it('takes the format of the time for a paper that issued with no format saved', async () => {
			await settings(series({ purchaseOrder: { digits: 4 }, stockCount: { digits: 3 } }));
			await put(SequenceModel, { _id: 'PO:2026-27', seq: 2 });
			expect(await keepPurchaseNumberSeries()).toBe(
				'kept the issued format of purchaseOrder and locked it; stockCount now count in six digits',
			);
			expect((await saved()).series.purchaseOrder).toEqual({ ...DEFAULT.series.purchaseOrder, digits: 6 });
		});
	});

	describe('step 0048: purchase returns get their own paper and series', () => {
		const six = 'the PR series now counts in six digits';
		const left = 'the PR series already counts in six digits, or follows a format someone chose';
		const said = (returns: string, formats: string, digits: string) =>
			`${returns} marked as issued on the Debit note paper; ${formats} given the supplier's bill and the tax columns; ${digits}`;
		const format = (id: string, blocks: unknown, doc = 'purchaseReturnNote') =>
			put(DocumentFormatModel, { _id: id, doc, blocks });

		it('changes nothing on a new database', async () => {
			await dropOwnDatabase();
			expect(await givePurchaseReturnsTheirOwnSeries()).toBe(
				said('0 sent returns', '0 Purchase return note formats', left),
			);
		});

		it('adds the gained fields in the order of the paper, after which the shop’s own stay', () => {
			expect(withGainedFields(['a', 'b', 'c', 'd'], ['c', 'mine', 'a'], ['b'])).toEqual(['a', 'b', 'c', 'mine']);
			expect(withGainedFields(['a', 'b'], ['b', 'a'], ['a', 'b'])).toBeNull();
		});

		it('marks each sent return as issued on the Debit note paper, and widens the formats once', async () => {
			await put(
				PurchaseReturnModel,
				{ _id: 'pr1', number: 'DN/26-27/000001' },
				{ _id: 'pr2', number: null },
				{ _id: 'pr3', number: 'PR/26-27/0001', paper: 'purchaseReturnNote' },
			);
			await format('f1', [
				{ id: 'b1', type: 'facts', fields: ['date', 'returnNo', 'myField'] },
				{ id: 'b2', type: 'table', fields: ['index', 'item', 'qty', 'rate', 'amount'] },
				{ id: 'b3', type: 'note', fields: ['reason'] },
			]);
			// One block only, with nothing on it.
			await format('f2', [{ id: 'b1', type: 'facts', fields: [] }]);
			// Gained already; without blocks; another paper's format.
			const whole = [
				{ id: 'b1', type: 'facts', fields: ['billNo', 'billDate'] },
				{ id: 'b2', type: 'table', fields: ['hsn', 'taxable', 'gstRate', 'tax'] },
			];
			await format('f3', whole);
			await format('f4', undefined);
			await format('f5', [{ id: 'b1', type: 'facts', fields: ['date'] }], 'debitNote');
			await settings(series({ purchaseReturnNote: { digits: 4 } }));

			expect(await givePurchaseReturnsTheirOwnSeries()).toBe(
				said('1 sent return', '2 Purchase return note formats', six),
			);
			expect((await allStored(PurchaseReturnModel)).map((doc) => [doc._id, doc.paper])).toEqual([
				['pr1', 'debitNote'],
				['pr2', undefined],
				['pr3', 'purchaseReturnNote'],
			]);
			const blocks = async (id: string) => (await stored(DocumentFormatModel, id))?.blocks;
			expect(await blocks('f1')).toEqual([
				{ id: 'b1', type: 'facts', fields: ['returnNo', 'date', 'billNo', 'billDate', 'myField'] },
				{
					id: 'b2',
					type: 'table',
					fields: ['index', 'item', 'hsn', 'qty', 'rate', 'taxable', 'gstRate', 'tax', 'amount'],
				},
				{ id: 'b3', type: 'note', fields: ['reason'] },
			]);
			expect(await blocks('f2')).toEqual([{ id: 'b1', type: 'facts', fields: ['billNo', 'billDate'] }]);
			expect(await blocks('f3')).toEqual(whole);
			expect(await blocks('f5')).toEqual([{ id: 'b1', type: 'facts', fields: ['date'] }]);
			expect((await saved()).series.purchaseReturnNote).toEqual(DEFAULT.series.purchaseReturnNote);

			const before = await everything();
			expect(await givePurchaseReturnsTheirOwnSeries()).toBe(
				said('0 sent returns', '0 Purchase return note formats', left),
			);
			expect(await everything()).toEqual(before);
		});

		it('leaves a block with no list of fields, and one a person changed since it was read', async () => {
			await format('f1', [{ id: 'b1', type: 'facts' }]);
			await format('f2', [{ id: 'b1', type: 'facts', fields: ['date'] }]);
			const read = DocumentFormatModel.find.bind(DocumentFormatModel);
			vi.spyOn(DocumentFormatModel, 'find').mockImplementationOnce(((filter: never) => ({
				lean: () => ({
					exec: async () => {
						const rows = await read(filter).sort({ _id: 1 }).lean().exec();
						await DocumentFormatModel.collection.updateOne({ _id: 'f2' } as never, {
							$set: { 'blocks.0.fields': ['returnNo'] },
						});
						return rows;
					},
				}),
			})) as never);
			expect(await givePurchaseReturnsTheirOwnSeries()).toBe(
				said('0 sent returns', '0 Purchase return note formats', left),
			);
			expect((await stored(DocumentFormatModel, 'f2'))?.blocks).toEqual([
				{ id: 'b1', type: 'facts', fields: ['returnNo'] },
			]);
			expect((await stored(DocumentFormatModel, 'f1'))?.blocks).toEqual([{ id: 'b1', type: 'facts' }]);
		});

		it('leaves the PR series that issued, is locked, or is given a number in the same moment', async () => {
			const four = series({ purchaseReturnNote: { digits: 4 } });
			const digits = async () => (await saved()).series.purchaseReturnNote.digits;
			await settings({ ...four, lockedTypes: ['purchaseReturnNote'] });
			expect(await givePurchaseReturnsTheirOwnSeries()).toContain(left);
			expect(await digits()).toBe(4);

			await SiteSettingModel.collection.deleteMany({});
			await settings(four);
			await put(SequenceModel, { _id: 'doc:purchaseReturnNote:2026-27', seq: 1 });
			expect(await givePurchaseReturnsTheirOwnSeries()).toContain(left);
			expect(await digits()).toBe(4);

			await SequenceModel.collection.deleteMany({});
			// The first PR number is given between the look at the counters and the write.
			vi.spyOn(SequenceModel, 'exists').mockReturnValueOnce({
				exec: async () => {
					await SiteSettingModel.collection.updateOne({ _id: 'orders.numbering' } as never, {
						$set: { 'value.lockedTypes': ['purchaseReturnNote'] },
					});
					return null;
				},
			} as never);
			expect(await givePurchaseReturnsTheirOwnSeries()).toContain(left);
			expect(await digits()).toBe(4);
		});

		it('says when the settings cannot be read', async () => {
			await unreadable();
			expect(await givePurchaseReturnsTheirOwnSeries()).toContain(
				'the saved numbering settings cannot be read; the PR series is left',
			);
			expect(await saved()).toEqual({ order: 'ST' });
		});
	});

	describe('step 0037: a refund voucher per event, and a cap on what each payment gives back', () => {
		const payment = (id: string, amountINR: number, over: Doc = {}) =>
			put(PaymentModel, { _id: id, amountINR, state: 'received', ...over });
		const voucher = (id: string, paymentId: string, amountINR: number, over: Doc = {}) =>
			put(RefundVoucherModel, { _id: id, number: `RF/${id}`, paymentId, amountINR, ...over });
		const caps = async () =>
			Object.fromEntries((await allStored(PaymentModel)).map((doc) => [doc._id, doc.refundClaimedPaise]));

		it('builds the key on a new database', async () => {
			await dropOwnDatabase();
			expect(await refundVouchersPerEvent()).toBe(
				'no old index to drop; 0 refund vouchers given an event key; 0 payments given a refund cap',
			);
			const built = (await RefundVoucherModel.collection.indexes()).find(
				(i) => i.name === 'paymentId_1_eventKey_1',
			);
			expect(built?.unique).toBe(true);
		});

		it('drops the one-voucher rule, keys the older vouchers and caps each payment at what was given back', async () => {
			await RefundVoucherModel.collection.createIndex(
				{ paymentId: 1 },
				{ unique: true, name: REFUND_VOUCHER_OLD_PAYMENT_INDEX },
			);
			// 400.25 refunded with a charge of 10 kept back.
			await payment('p1', 1_000);
			await voucher('v1', 'p1', 400.25, { chargeINR: 10 });
			// Vouchers above the payment: never above what came in.
			await payment('p2', 100.5);
			await voucher('v2', 'p2', 150, { eventKey: 'cancel' });
			// Refunded whole, in part, and above what came in, with no voucher.
			await payment('p3', 250.1, { state: 'refunded' });
			await payment('p4', 200, { state: 'partRefunded', refundedINR: 45.55 });
			await payment('p5', 100, { refundedINR: 500 });
			// A voucher for 10 of the 60 it gave back; a voucher for part of one refunded whole.
			await payment('p6', 300, { refundedINR: 60 });
			await voucher('v6', 'p6', 10);
			await payment('p7', 80, { state: 'refunded' });
			await voucher('v7', 'p7', 30);
			// Capped already, and nothing given back.
			await payment('p8', 90, { refundClaimedPaise: 700 });
			await payment('p9', 90);

			expect(await refundVouchersPerEvent()).toBe(
				'the one-voucher-per-payment index dropped; 3 refund vouchers given an event key; 7 payments given a refund cap',
			);
			expect(await caps()).toEqual({
				p1: 41_025,
				p2: 10_050,
				p3: 25_010,
				p4: 4_555,
				p5: 10_000,
				p6: 6_000,
				p7: 8_000,
				p8: 700,
				p9: undefined,
			});
			expect((await allStored(RefundVoucherModel)).map((doc) => doc.eventKey)).toEqual([
				'legacy:v1',
				'cancel',
				'legacy:v6',
				'legacy:v7',
			]);
			const before = await everything();
			expect(await refundVouchersPerEvent()).toBe(
				'no old index to drop; 0 refund vouchers given an event key; 0 payments given a refund cap',
			);
			expect(await everything()).toEqual(before);
			// A payment may have a second event now, and never the same one twice.
			await voucher('v8', 'p1', 5, { eventKey: 'line' });
			await expect(voucher('v9', 'p1', 5, { eventKey: 'line' })).rejects.toMatchObject({ code: 11000 });
		});

		it('counts one voucher and one payment in the singular, and stops when the server refuses', async () => {
			await payment('p1', 10);
			await voucher('v1', 'p1', 1);
			expect(await refundVouchersPerEvent()).toContain(
				'1 refund voucher given an event key; 1 payment given a refund cap',
			);
			await RefundVoucherModel.collection.createIndex(
				{ paymentId: 1 },
				{ name: REFUND_VOUCHER_OLD_PAYMENT_INDEX },
			);
			const drop = vi.spyOn(RefundVoucherModel.collection, 'dropIndex').mockRejectedValueOnce(refusal);
			await expect(refundVouchersPerEvent()).rejects.toThrow('not authorized');
			// A connection that is lost says no code.
			drop.mockRejectedValueOnce(new Error('connection closed'));
			await expect(refundVouchersPerEvent()).rejects.toThrow('connection closed');
		});
	});

	describe('step 0049: vouchers counted by GST registration', () => {
		const [WB, MH] = ['19DBYPS6736R1ZZ', '27AAKFR1234M1ZY'];
		const registration = (id: string, gstin: string) => ({
			_id: id,
			gstin,
			stateCode: gstin.slice(0, 2),
			terms: [{ from: '2020-04-01', kind: 'regular', scheme: 'monthly' }],
			createdAt: at,
			updatedAt: at,
		});
		const place = (id: string, stateCode: string, gstRegistrationId: string | null = null) => ({
			_id: id,
			name: `Place ${id}`,
			shortCode: id.slice(-3).toUpperCase(),
			stateCode,
			gstRegistrationId,
			createdAt: at,
			updatedAt: at,
		});
		const places = async () => {
			await put(ShopDetailsModel, { _id: 'shop', gstin: WB });
			await put(GstRegistrationModel, registration('reg_wb', WB), registration('reg_mh', MH));
			await put(LocationModel, place('loc_wbk', '19'), place('loc_pun', '27', 'reg_mh'));
		};
		const registrationOf = async (model: typeof RefundVoucherModel) =>
			Object.fromEntries((await allStored(model)).map((doc) => [doc._id, doc.gstRegistrationId]));

		it('gives each voucher the registration of the place its paper was made at', async () => {
			await places();
			await put(OrderModel, { _id: 'o_mh', shipsFromLocationId: 'loc_pun' });
			await put(
				RefundVoucherModel,
				{ _id: 'rf1', number: '1', paymentId: 'p1', orderId: 'o_mh' },
				{ _id: 'rf2', number: '2', paymentId: 'p2', orderId: 'o_mh' },
				{ _id: 'rf3', number: '3', paymentId: 'p3' },
				{ _id: 'rf4', number: '4', paymentId: 'p4', orderId: 'o_mh', gstRegistrationId: 'as issued' },
			);
			await mongoose.connection
				.collection(COLLECTION_NAMES.PurchaseInvoice)
				.insertMany([{ _id: 'pe_mh', locationId: 'loc_pun' }, { _id: 'pe_none' }] as never[]);
			await put(
				SelfInvoiceModel,
				{ _id: 'si_wb', number: 'SI/1', status: 'issued', locationId: 'loc_wbk', gstRegistrationId: 'reg_wb' },
				{ _id: 'si_draft', number: null, status: 'draft', locationId: 'loc_wbk', gstRegistrationId: 'reg_mh' },
			);
			const against = (kind: string, id: string) => ({ against: { kind, id } });
			await put(
				PaymentVoucherModel,
				{ _id: 'pv1', number: '1', locationId: 'loc_pun', ...against('expenseBill', 'e') },
				{ _id: 'pv2', number: '2', locationId: null, ...against('purchaseEntry', 'pe_mh') },
				{ _id: 'pv3', number: '3', ...against('purchaseEntry', 'pe_none') },
				// The self-invoice's own registration, not the one of the place it was paid at.
				{ _id: 'pv4', number: '4', locationId: 'loc_pun', ...against('selfInvoice', 'si_wb') },
				{ _id: 'pv5', number: '5', locationId: 'loc_pun', ...against('selfInvoice', 'gone') },
				{ _id: 'pv6', number: '6' },
			);
			expect(await countVouchersPerRegistration()).toBe(
				'3 refund vouchers and 6 payment vouchers given the GST registration they were issued under; ' +
					'one number per registration on refund vouchers, payment vouchers and self-invoices (0 old indexes dropped); ' +
					"0 registration counters raised to the company's; every issued self-invoice is under its location’s registration",
			);
			expect(await registrationOf(RefundVoucherModel)).toEqual({
				rf1: 'reg_mh',
				rf2: 'reg_mh',
				rf3: 'reg_wb',
				rf4: 'as issued',
			});
			expect(await registrationOf(PaymentVoucherModel)).toEqual({
				pv1: 'reg_mh',
				pv2: 'reg_mh',
				pv3: 'reg_wb',
				pv4: 'reg_wb',
				pv5: 'reg_mh',
				pv6: 'reg_wb',
			});
			// The entry's place goes on the voucher that had none, and each is a payment voucher by its paper.
			expect((await stored(PaymentVoucherModel, 'pv2'))?.locationId).toBe('loc_pun');
			expect((await stored(PaymentVoucherModel, 'pv3'))?.locationId).toBeUndefined();
			expect((await allStored(PaymentVoucherModel)).map((doc) => doc.paper)).toEqual(
				Array.from({ length: 6 }, () => 'paymentVoucher'),
			);
			const before = await everything();
			await countVouchersPerRegistration();
			expect(await everything()).toEqual(before);
		});

		it('names issued self-invoices of another registration, series whose prefix is taken, and settings it cannot read', async () => {
			await places();
			await settings(series({ taxInvoice: { prefix: 'MR' }, creditNote: { prefix: 'SP' } }));
			// The company counted nothing in this year: no counter to raise.
			await put(SequenceModel, { _id: 'doc:receipt:2026-27', seq: 0 }, { _id: 'doc:receipt:2025-26', seq: 8 });
			await put(SelfInvoiceModel, {
				_id: 'si01',
				number: 'SI/01',
				status: 'issued',
				locationId: 'loc_pun',
				gstRegistrationId: null,
			});
			const one = await countVouchersPerRegistration();
			expect(one).toContain(
				'1 issued self-invoice under a registration other than their location’s'.replace('’', "'") +
					', for a person to look at: SI/01',
			);
			expect(one).toContain(
				'the new series moneyReceipt and supplierPayment clash with a prefix already chosen: change it in Settings › Document numbering before its first number',
			);
			expect(one).toContain("2 registration counters raised to the company's");
			expect((await allStored(SequenceModel)).map((doc) => [doc._id, doc.seq])).toEqual([
				['doc:receipt:2025-26', 8],
				['doc:receipt:2026-27', 0],
				['doc:receipt@reg_mh:2025-26', 8],
				['doc:receipt@reg_wb:2025-26', 8],
			]);
			for (let n = 2; n <= 21; n += 1)
				await put(SelfInvoiceModel, {
					_id: `si${String(n).padStart(2, '0')}`,
					number: `SI/${String(n).padStart(2, '0')}`,
					status: 'issued',
					locationId: 'loc_wbk',
					gstRegistrationId: 'reg_mh',
				});
			await SiteSettingModel.collection.deleteMany({});
			await unreadable();
			const many = await countVouchersPerRegistration();
			expect(many).toContain('21 issued self-invoices under a registration');
			expect(many).toContain('SI/20, …; the saved numbering settings cannot be read');
		});

		it('counts no old index another runner dropped first, and stops when the server refuses', async () => {
			const drop = RefundVoucherModel.collection.dropIndex.bind(RefundVoucherModel.collection);
			await RefundVoucherModel.collection.createIndex({ number: 1 }, { unique: true });
			await PaymentVoucherModel.collection.createIndex({ number: 1 }, { unique: true });
			const spy = vi.spyOn(RefundVoucherModel.collection, 'dropIndex').mockImplementationOnce(async (name) => {
				await drop(name);
				throw Object.assign(new Error('index not found with name [number_1]'), { code: 27 });
			});
			expect(await countVouchersPerRegistration()).toContain('(1 old index dropped)');
			expect(spy).toHaveBeenCalledWith('number_1');
			await RefundVoucherModel.collection.createIndex({ number: 1 }, { unique: true });
			spy.mockRejectedValueOnce(refusal);
			await expect(countVouchersPerRegistration()).rejects.toThrow('not authorized');
			spy.mockRejectedValueOnce(new Error('connection closed'));
			await expect(countVouchersPerRegistration()).rejects.toThrow('connection closed');
		});
	});
});
