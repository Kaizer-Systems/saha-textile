import { ConflictException } from '@nestjs/common';
import {
	DEFAULT_DOCUMENT_NUMBERING,
	type DocumentNumberingSettings,
	type IssuedNumber,
	type NumberSeries,
	type NumberSeriesKey,
} from '@saha-textile/contracts';
import { COMPANY_NUMBER_SCOPE, DuplicateOrderKeyError, LAW_YEARS } from '@saha-textile/core-domain';
import { describe, expect, it } from 'vitest';

import { codedRefusal } from '../src/common/coded-refusal';
import { DocumentNumbersService, isOrderNumberClash } from '../src/orders-setup/document-numbers.service';

/** What the numbers service answers from the register of issued numbers (numbering review, 23 Dec 2026). */

const CONTEXT = { session: 'in-test' };
const line = (over: Partial<IssuedNumber> = {}): IssuedNumber => ({
	series: 'taxInvoice',
	scope: 'gst_wb',
	year: '2026-27',
	count: 5,
	number: 'TI/26-27/000005',
	day: '2026-12-20',
	holder: null,
	issuedBy: null,
	issuedAt: '2026-12-20T06:00:00.000Z',
	source: 'issued',
	...over,
});

function setup(
	over: {
		issued?: IssuedNumber[];
		/** The last number another system issued, by year. */
		openings?: Record<string, number>;
		settings?: Partial<DocumentNumberingSettings>;
		home?: { id: string } | null;
	} = {},
) {
	const register = [...(over.issued ?? [])];
	const kept: IssuedNumber[] = [];
	const skipped: NumberSeriesKey[] = [];
	const service = new DocumentNumbersService(
		{
			get: async () => ({ ...structuredClone(DEFAULT_DOCUMENT_NUMBERING), ...over.settings }),
			lock: async () => undefined,
		} as never,
		{
			issue: async (key: NumberSeriesKey, print: (count: number) => string) => ({
				...key,
				count: 7,
				number: print(7),
			}),
			findIssued: async (series: readonly NumberSeries[], number: string) =>
				register.filter((row) => series.includes(row.series) && row.number === number),
			stands: async (keys: readonly NumberSeriesKey[]) =>
				keys.map((key) => {
					const lastNumber = over.openings?.[key.year];
					return { ...key, opening: lastNumber ? { ...key, lastNumber } : null };
				}),
			keepFound: async (row: IssuedNumber) => (kept.push(row), true),
			skip: async (key: NumberSeriesKey) => void skipped.push(key),
		} as never,
		{ ruleSetEntries: async () => LAW_YEARS.entries },
		{ getProfile: async () => null },
		{
			registrationIdAt: async (locationId: string) => `gst_of_${locationId}`,
			home: async () => (over.home === undefined ? { id: 'gst_wb' } : over.home),
		} as never,
		{ listForOrder: async () => [] },
	);
	return { service, kept, skipped };
}

describe('the number before one in its series', () => {
	const before = (number: string, issued: IssuedNumber[], openings?: Record<string, number>) =>
		setup({ issued, openings }).service.previousInSeries('taxInvoice', number);

	it('is read from the same registration and year', async () => {
		const fourth = line({ count: 4, number: 'TI/26-27/000004' });
		expect(await before('TI/26-27/000005', [line(), fourth])).toBe('TI/26-27/000004');
		// Counting past its digits: the number before 100 keeps its zeros.
		const hundred = line({ count: 100, number: 'TI/26-27/000100' });
		expect(await before('TI/26-27/000100', [hundred, line({ count: 99, number: 'TI/26-27/000099' })])).toBe(
			'TI/26-27/000099',
		);
	});

	it('is a gap when only another registration, year or count printed it, or nobody did', async () => {
		const printed = { count: 4, number: 'TI/26-27/000004' };
		for (const other of [
			line({ ...printed, scope: 'gst_tr' }),
			line({ ...printed, year: '2025-26' }),
			line({ ...printed, count: 3 }),
		])
			expect(await before('TI/26-27/000005', [line(), other])).toBe(false);
		expect(await before('TI/26-27/000005', [line()])).toBe(false);
		expect(await before('TI/26-27/000005', [line()], { '2026-27': 3 })).toBe(false);
	});

	it('is none for the first of a year, the first after another system’s last, and a number not in the register', async () => {
		expect(await before('TI/26-27/000001', [line({ count: 1, number: 'TI/26-27/000001' })])).toBe('');
		expect(await before('TI/26-27/000005', [line()], { '2026-27': 4 })).toBe('');
		expect(await before('TI/26-27/000009', [line()])).toBe('');
	});
});

describe('the registration and the paper a receipt’s number stands for (N4)', () => {
	const receipt = line({
		series: 'receipt',
		scope: 'gst_tr',
		number: 'RC/26-27/000003',
		holder: { kind: 'payment', id: 'pay_1' },
	});
	const registration = (
		number: string | null,
		{ paymentId = 'pay_1', locationId = 'loc_mad' as string | null, issued = [receipt] } = {},
	) => setup({ issued }).service.refundRegistration({ number, paymentId }, locationId);

	it('refunds a receipt voucher under the registration that issued it', async () => {
		expect(await registration('RC/26-27/000003')).toBe('gst_tr');
	});

	it('goes by the order’s place for a receipt with no registration of its own, else the home registration', async () => {
		// No number, another payment's line, and one the company counted before vouchers were counted by registration.
		expect(await registration(null)).toBe('gst_of_loc_mad');
		expect(await registration('RC/26-27/000003', { paymentId: 'pay_2' })).toBe('gst_of_loc_mad');
		const company = [{ ...receipt, scope: COMPANY_NUMBER_SCOPE }];
		expect(await registration('RC/26-27/000003', { issued: company })).toBe('gst_of_loc_mad');
		expect(await registration(null, { locationId: null })).toBe('gst_wb');
		expect(await setup({ home: null }).service.registrationAt(undefined)).toBeNull();
	});

	it('numbers money for a paper that names its registration under that one, not its place’s', async () => {
		const { service } = setup();
		const on = { date: '2026-12-20', locationId: 'loc_mad', holder: { kind: 'payment', id: 'pay_1' }, by: null };
		const order = { money: 'order' as const, orderId: 'ord_1' };
		await expect(service.issueMoney(order, { ...on, gstRegistrationId: 'gst_tr' }, CONTEXT)).resolves.toMatchObject(
			{ paper: 'receipt', gstRegistrationId: 'gst_tr' },
		);
		await expect(service.issueMoney(order, on, CONTEXT)).resolves.toMatchObject({
			gstRegistrationId: 'gst_of_loc_mad',
		});
	});

	it('names the paper a printed number was issued on', async () => {
		const { service } = setup({ issued: [receipt] });
		expect(await service.paperOf('RC/26-27/000003', ['receipt', 'refundVoucher'])).toBe('receipt');
		expect(await service.paperOf('RC/26-27/000003', ['refundVoucher'])).toBeNull();
	});
});

describe('a number a paper keeps (a journal voucher’s later version)', () => {
	const holder = { kind: 'journal', id: 'jv_2' };

	it('gets its line in the year it prints, or in its paper’s own year when it prints none', async () => {
		const { service, kept } = setup();
		await service.keepIssued('journal', 'JV/25-26/000012', { date: '2026-02-10', holder, by: 'adm_1' }, CONTEXT);
		// 31 March, 20:00 UTC is already 1 April in India.
		await service.keepIssued('journal', 'JV/000013', { date: new Date('2026-03-31T20:00:00.000Z') }, CONTEXT);
		await service.keepIssued(
			'receipt',
			'RC/26-27/000014',
			{ date: '2026-12-20T06:00:00.000Z', gstRegistrationId: 'gst_wb' },
			CONTEXT,
		);
		await service.keepIssued(
			'receipt',
			'RC/26-27/000015',
			{ date: '2026-12-20', gstRegistrationId: null },
			CONTEXT,
		);
		expect(kept).toEqual([
			{
				series: 'journal',
				scope: COMPANY_NUMBER_SCOPE,
				year: '2025-26',
				count: 12,
				number: 'JV/25-26/000012',
				day: null,
				holder,
				issuedBy: 'adm_1',
				issuedAt: expect.any(String),
				source: 'found',
			},
			expect.objectContaining({ year: '2026-27', count: 13, holder: null, issuedBy: null }),
			expect.objectContaining({ series: 'receipt', scope: 'gst_wb', count: 14 }),
			expect.objectContaining({ series: 'receipt', scope: COMPANY_NUMBER_SCOPE, count: 15 }),
		]);
	});

	it('is left alone when it is no number of this series, or no GST year is in force on its day', async () => {
		const { service, kept } = setup();
		await service.keepIssued('journal', 'typed by hand', { date: '2026-02-10' }, CONTEXT);
		await service.keepIssued('journal', 'PV/25-26/000012', { date: '2026-02-10' }, CONTEXT);
		await service.keepIssued('receipt', 'RC/000012', { date: '2017-06-30', gstRegistrationId: null }, CONTEXT);
		expect(kept).toEqual([]);
	});
});

describe('an order number already given (B-24)', () => {
	it('is told apart from every other failed save', () => {
		const refused = (code: string, series: string) =>
			new ConflictException(codedRefusal(code, 'Taken', 'number', { number: 'ST00007', series }));
		expect(isOrderNumberClash(new DuplicateOrderKeyError('orderNumber'))).toBe(true);
		expect(isOrderNumberClash(refused('number_already_issued', 'order'))).toBe(true);
		expect(isOrderNumberClash(new DuplicateOrderKeyError('idempotencyKey'))).toBe(false);
		expect(isOrderNumberClash(refused('number_already_issued', 'taxInvoice'))).toBe(false);
		expect(isOrderNumberClash(refused('series_full', 'order'))).toBe(false);
		expect(isOrderNumberClash(new ConflictException('order_changed'))).toBe(false);
		expect(isOrderNumberClash(new Error('database down'))).toBe(false);
	});

	it('moves a counting format past it, and leaves a random one alone', async () => {
		const at = new Date('2026-12-20T06:00:00.000Z');
		const counting = setup({
			settings: { order: { kind: 'financialYearSequence', prefix: 'SO', separator: '/', digits: 5 } },
		});
		await counting.service.skipOrderNumber(at);
		expect(counting.skipped).toEqual([{ series: 'order', scope: COMPANY_NUMBER_SCOPE, year: '2026-27' }]);
		const random = setup();
		await random.service.skipOrderNumber(at);
		expect(random.skipped).toEqual([]);
	});
});
