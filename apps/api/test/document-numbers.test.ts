import { counterId } from '@saha-textile/adapters-db-mongo';
import {
	DEFAULT_DOCUMENT_NUMBERING,
	type DocumentNumberingSettings,
	type NumberSeriesKey,
} from '@saha-textile/contracts';
import { LAW_YEARS, NumberAlreadyIssuedError, NumberingSettingsUnreadableError } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { DocumentNumbersService } from '../src/orders-setup/document-numbers.service';

const AT = new Date('2026-11-20T06:00:00.000Z');
const CONTEXT = { session: 'in-test' };
/** A company with no GST registration, and an order with no tax invoice. */
const PLACES = { registrationIdAt: async () => null, home: async () => null };
const NO_INVOICES = { listForOrder: async () => [] };

function service(settings: Partial<DocumentNumberingSettings> = {}, booksStartMonth = 4, count = 7) {
	const counters: string[] = [];
	const facts: unknown[] = [];
	const lock = vi.fn(async () => undefined);
	const svc = new DocumentNumbersService(
		{ get: async () => ({ ...structuredClone(DEFAULT_DOCUMENT_NUMBERING), ...settings }), lock } as never,
		{
			issue: async (key: NumberSeriesKey, print: (count: number) => string, fact: unknown) => {
				counters.push(counterId(key));
				facts.push(fact);
				return { ...key, count, number: print(count) };
			},
		} as never,
		{ ruleSetEntries: async () => LAW_YEARS.entries },
		{ getProfile: async () => ({ financialYearStartMonth: booksStartMonth }) as never },
		PLACES,
		NO_INVOICES,
	);
	return { svc, counters, facts, lock };
}

describe('document numbers', () => {
	it('numbers a GST document for its registration in GST’s year, a purchases document on its first counter', async () => {
		const { svc, counters, lock } = service();
		expect(await svc.issue('taxInvoice', { date: AT, gstRegistrationId: 'gst_wb' }, CONTEXT)).toBe(
			'TI/26-27/000007',
		);
		expect(await svc.issue('purchaseEntry', { date: AT }, CONTEXT)).toBe('PE/26-27/000007');
		expect(counters).toEqual(['doc:taxInvoice@gst_wb:2026-27', 'PE:2026-27']);
		expect(lock).toHaveBeenCalledWith('taxInvoice', CONTEXT);
	});

	it('takes the year from the document’s own date in India time, never from today', async () => {
		const { svc, counters, facts } = service();
		// 31 March 2026, 20:00 UTC is already 1 April in India: the new GST year.
		await svc.issue('creditNote', { date: new Date('2026-03-31T20:00:00.000Z'), gstRegistrationId: null }, CONTEXT);
		// A day given as a day is taken as it stands.
		await svc.issue(
			'expenseBill',
			{ date: '2026-03-31', holder: { kind: 'expenseBill', id: 'eb_1' }, by: 'adm_1' },
			CONTEXT,
		);
		expect(counters).toEqual(['doc:creditNote:2026-27', 'doc:expenseBill:2025-26']);
		expect(facts[0]).toMatchObject({ day: '2026-04-01', holder: null, by: null });
		expect(facts[1]).toMatchObject({ day: '2026-03-31', holder: { kind: 'expenseBill', id: 'eb_1' }, by: 'adm_1' });
	});

	it('tells the register which GSTR-1 lists a paper entered after its own month’s was closed', async () => {
		const { svc, facts } = service();
		const on = { date: '2026-11-28', gstRegistrationId: 'gst_wb' };
		await svc.issue('taxInvoice', { ...on, reportedIn: '2026-12' }, CONTEXT);
		await svc.issue('taxInvoice', on, CONTEXT);
		expect(facts).toMatchObject([
			{ day: '2026-11-28', reportedIn: '2026-12' },
			{ day: '2026-11-28', reportedIn: undefined },
		]);
	});

	it('dates a receipt on the day it is issued, whatever day its money came (N7)', async () => {
		vi.useFakeTimers({ now: new Date('2026-04-02T06:00:00.000Z'), toFake: ['Date'] });
		try {
			const { svc, counters, facts } = service();
			await svc.issue('receipt', { date: '2026-03-30', gstRegistrationId: null }, CONTEXT);
			expect(counters).toEqual(['doc:receipt:2026-27']);
			expect(facts[0]).toMatchObject({ day: '2026-04-02' });
		} finally {
			vi.useRealTimers();
		}
	});

	it('numbers a GST paper in GST’s year and a books paper in the company’s own year (books from January)', async () => {
		const { svc, counters } = service({}, 1);
		expect(await svc.issue('creditNote', { date: '2026-02-10', gstRegistrationId: 'gst_wb' }, CONTEXT)).toBe(
			'CN/25-26/000007',
		);
		// A year that starts in January has a one-part name, printed as two digits.
		expect(await svc.issue('journal', { date: '2026-02-10' }, CONTEXT)).toBe('JV/26/000007');
		expect(counters).toEqual(['doc:creditNote@gst_wb:2025-26', 'doc:journal:2026']);
	});

	it('counts a registration series for the company only when the company has no GST registration', async () => {
		const { svc, counters } = service();
		await svc.issue('deliveryChallan', { date: AT, gstRegistrationId: null }, CONTEXT);
		expect(counters).toEqual(['DC:2026-27']);
	});

	it('counts for ever in a series that never restarts, and locks a type only once', async () => {
		const base = structuredClone(DEFAULT_DOCUMENT_NUMBERING);
		const { svc, counters, lock } = service({
			series: { ...base.series, journal: { ...base.series.journal, reset: 'never' } },
			lockedTypes: ['journal'],
		});
		await svc.issue('journal', { date: AT }, CONTEXT);
		expect(counters).toEqual(['doc:journal:all']);
		expect(lock).not.toHaveBeenCalled();
	});

	it('refuses a GST paper dated before any GST year, a full series, a repeat and unreadable settings', async () => {
		await expect(
			service().svc.issue('taxInvoice', { date: '2017-06-30', gstRegistrationId: 'gst_wb' }, CONTEXT),
		).rejects.toMatchObject({ response: { issues: [{ code: 'number_year_unknown' }] } });
		// Six digits hold 999999: the next count would print a longer number.
		await expect(
			service({}, 4, 1_000_000).svc.issue('receipt', { date: AT, gstRegistrationId: null }, CONTEXT),
		).rejects.toMatchObject({
			response: { issues: [{ code: 'series_full' }] },
		});
		const numbering = { get: async () => structuredClone(DEFAULT_DOCUMENT_NUMBERING), lock: async () => undefined };
		const years = { ruleSetEntries: async () => LAW_YEARS.entries };
		const company = { getProfile: async () => null };
		const repeat = new DocumentNumbersService(
			numbering as never,
			{
				issue: async (key: NumberSeriesKey) => {
					throw new NumberAlreadyIssuedError(key, 'RC/26-27/000007');
				},
			} as never,
			years,
			company,
			PLACES,
			NO_INVOICES,
		);
		await expect(repeat.issue('receipt', { date: AT, gstRegistrationId: null }, CONTEXT)).rejects.toMatchObject({
			response: { issues: [{ code: 'number_already_issued', params: { number: 'RC/26-27/000007' } }] },
		});
		const failing = new DocumentNumbersService(
			numbering as never,
			{ issue: async () => Promise.reject(new Error('database down')) } as never,
			years,
			company,
			PLACES,
			NO_INVOICES,
		);
		await expect(failing.issue('receipt', { date: AT, gstRegistrationId: null }, CONTEXT)).rejects.toThrow(
			'database down',
		);
		const unreadable = (error: Error) =>
			new DocumentNumbersService(
				{ get: async () => Promise.reject(error) } as never,
				{} as never,
				years,
				company,
				PLACES,
				NO_INVOICES,
			);
		await expect(
			unreadable(new NumberingSettingsUnreadableError('bad')).issue(
				'receipt',
				{ date: AT, gstRegistrationId: null },
				CONTEXT,
			),
		).rejects.toMatchObject({ response: { issues: [{ code: 'numbering_settings_unreadable' }] } });
		await expect(unreadable(new Error('database down')).childNumber('parcel', 'ST-1', 1)).rejects.toThrow(
			'database down',
		);
	});

	it('makes order numbers in each format: year-month, random groups, by year, or running', async () => {
		expect(
			await service({
				order: { kind: 'yearMonthRandom', prefix: 'ST', separator: '-', randomDigits: 6 },
			}).svc.orderNumber(CONTEXT, AT),
		).toMatch(/^ST-2611-\d{6}$/);
		expect(
			await service({
				order: { kind: 'randomGroups', prefix: 'ST', separator: '-', groups: [5, 5] },
			}).svc.orderNumber(CONTEXT, AT),
		).toMatch(/^ST-\d{5}-\d{5}$/);
		const byYear = service({ order: { kind: 'financialYearSequence', prefix: 'SO', separator: '/', digits: 5 } });
		expect(await byYear.svc.orderNumber(CONTEXT, AT)).toBe('SO/26-27/00007');
		expect(byYear.counters).toEqual(['doc:order:2026-27']);
		const running = service({ order: { kind: 'runningNumber', prefix: 'SO', start: 1, digits: 5 } });
		expect(await running.svc.orderNumber(CONTEXT, AT)).toBe('SO00007');
		expect(running.counters).toEqual(['doc:order:all']);
	});

	it('numbers an order keyed later by the month and the year of its own day', async () => {
		const APRIL = new Date('2027-04-01T05:00:00Z');
		expect(
			await service({
				order: { kind: 'yearMonthRandom', prefix: 'ST', separator: '-', randomDigits: 6 },
			}).svc.orderNumber(CONTEXT, APRIL, '2027-03-31'),
		).toMatch(/^ST-2703-\d{6}$/);
		const byYear = service({ order: { kind: 'financialYearSequence', prefix: 'SO', separator: '/', digits: 5 } });
		expect(await byYear.svc.orderNumber(CONTEXT, APRIL, '2027-03-31')).toBe('SO/26-27/00007');
		expect(await byYear.svc.orderNumber(CONTEXT, APRIL)).toBe('SO/27-28/00007');
	});

	it('numbers an order’s parcels, returns and payment requests', async () => {
		expect(await service().svc.childNumber('parcel', 'ST-2611-482190', 2)).toBe('ST-2611-482190/P2');
		expect(await service().svc.childNumber('paymentRequest', 'ST-48213-90761', 2)).toBe('ST-48213-90761/Q2');
	});
});
