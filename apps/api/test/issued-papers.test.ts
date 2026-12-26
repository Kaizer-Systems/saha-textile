import type { IssuedNumber } from '@saha-textile/contracts';
import { COMPANY_NUMBER_SCOPE } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { AssetSales } from '../src/gst/asset-sales';
import { IssuedPapers } from '../src/gst/issued-papers';
import { asset, SALE, sold, starterRules } from './api-books-assets';

/** GSTR-1 table 13's source: the register's lines of one GSTIN, each with what its paper says of itself today. */

const HOME = { id: 'gst_wb', stateCode: '19' };
const RULES = starterRules();
const line = (over: Partial<IssuedNumber> = {}): IssuedNumber =>
	({
		series: 'taxInvoice',
		scope: HOME.id,
		year: '2026-27',
		count: 1,
		number: 'TI/26-27/000001',
		day: '2026-11-05',
		holder: null,
		issuedAt: '2026-11-05T06:00:00.000Z',
		...over,
	}) as IssuedNumber;
const held = (kind: string, id = 'one', over: Partial<IssuedNumber> = {}) => line({ holder: { kind, id }, ...over });

interface Papers {
	/** What each store keeps under the id "one", by the kind of holder. */
	kept?: Record<string, object | null>;
	home?: object | null;
	noAssets?: boolean;
}
function papersOf(lines: IssuedNumber[], { kept = {}, home = HOME, noAssets = false }: Papers = {}) {
	const store = (kind: string) => ({
		get: vi.fn(async (id: string) => (id === 'one' ? (kept[kind] ?? null) : null)),
	});
	const invoices = store('taxInvoice');
	const creditNotes = store('creditNote');
	const issuedBetween = vi.fn(async (_query: { series: string[]; scopes: string[] }) => lines);
	const service = new IssuedPapers(
		{ issuedBetween } as never,
		{ ruleSetEntries: async (id: string) => RULES[id] ?? [] } as never,
		{ home: async () => home } as never,
		invoices as never,
		creditNotes as never,
		store('selfInvoice') as never,
		store('paymentVoucher') as never,
		store('refundVoucher') as never,
		store('transfer') as never,
		{ findById: store('purchaseReturn').get } as never,
		...(noAssets ? [] : [store('fixedAsset') as never]),
	);
	const read = async (known = { invoices: [], creditNotes: [] } as never) =>
		(await service.between(HOME, '2026-11-01', '2026-11-30', known)).issued.map((one) => one.cancelled);
	return { service, read, issuedBetween, invoices, creditNotes };
}

describe('whether a number’s paper was cancelled since', () => {
	it('asks the register for the series table 13 lists, under the GSTIN and the company', async () => {
		const { service, issuedBetween } = papersOf([line()]);
		const { issued, documentRows } = await service.between(HOME, '2026-11-01', '2026-11-30', {
			invoices: [],
			creditNotes: [],
		});
		expect(issued).toEqual([
			{
				series: 'taxInvoice',
				year: '2026-27',
				count: 1,
				number: 'TI/26-27/000001',
				day: '2026-11-05',
				cancelled: false,
			},
		]);
		expect(documentRows).toEqual(RULES['RS-GSTR1-DOCS']);
		const asked = issuedBetween.mock.calls[0]?.[0];
		expect(asked).toMatchObject({ scopes: [HOME.id, COMPANY_NUMBER_SCOPE] });
		expect(asked?.series).toEqual(expect.arrayContaining(['taxInvoice', 'creditNote', 'deliveryChallan']));
		expect(asked).not.toHaveProperty('months');
	});

	it('asks for a return’s papers by its months, so one entered late is in the return that lists it', async () => {
		const { service, issuedBetween } = papersOf([line({ day: '2026-11-28', reportedIn: '2026-12' })]);
		const known = { invoices: [], creditNotes: [] };
		const { issued } = await service.between(HOME, '2026-12-01', '2026-12-31', known, ['2026-12']);
		expect(issued).toMatchObject([{ number: 'TI/26-27/000001', day: '2026-11-28' }]);
		expect(issuedBetween.mock.calls[0]?.[0]).toMatchObject({ from: '2026-12-01', months: ['2026-12'] });
	});

	it.each([
		[
			'taxInvoice',
			{ status: 'cancelled', gstRegistrationId: HOME.id },
			{ status: 'issued', gstRegistrationId: HOME.id },
		],
		['creditNote', { status: 'cancelled', debitNoteId: null }, { status: 'cancelled', debitNoteId: 'dn_1' }],
		['selfInvoice', { status: 'cancelled' }, { status: 'issued' }],
		['paymentVoucher', { status: 'cancelled' }, { status: 'issued' }],
		['transfer', { status: 'cancelled' }, { status: 'sent' }],
		['purchaseReturn', { status: 'cancelled' }, { status: 'posted' }],
	])('reads a %s’s own record; one gone from its store stands', async (kind, cancelled, standing) => {
		expect(await papersOf([held(kind)], { kept: { [kind]: cancelled } }).read()).toEqual([true]);
		expect(await papersOf([held(kind)], { kept: { [kind]: standing } }).read()).toEqual([false]);
		expect(await papersOf([held(kind)]).read()).toEqual([false]);
	});

	it('takes an invoice or a credit note the return has read already without reading it again', async () => {
		const { read, invoices, creditNotes } = papersOf([
			held('taxInvoice', 'inv_1'),
			held('creditNote', 'cn_1', { series: 'creditNote' }),
		]);
		const known = {
			invoices: [{ id: 'inv_1', status: 'cancelled', gstRegistrationId: HOME.id }],
			creditNotes: [{ id: 'cn_1', status: 'cancelled', debitNoteId: null, gstRegistrationId: HOME.id }],
		};
		expect(await read(known as never)).toEqual([true, true]);
		expect(invoices.get).not.toHaveBeenCalled();
		expect(creditNotes.get).not.toHaveBeenCalled();
	});

	it('takes an asset’s invoice as cancelled once its sale was undone; papers that are never cancelled stand', async () => {
		const undone = asset('one');
		const number = SALE.invoiceNumber;
		expect(
			await papersOf([held('fixedAsset', 'one', { number })], { kept: { fixedAsset: undone } }).read(),
		).toEqual([true]);
		expect(
			await papersOf([held('fixedAsset', 'one', { number })], { kept: { fixedAsset: sold('one') } }).read(),
		).toEqual([false]);
		expect(await papersOf([held('fixedAsset')]).read()).toEqual([false]);
		expect(await papersOf([held('fixedAsset')], { noAssets: true }).read()).toEqual([false]);
		for (const kind of ['refundVoucher', 'debitNote', 'receiptVoucher'])
			expect(
				await papersOf([held(kind)], { kept: { refundVoucher: { gstRegistrationId: HOME.id } } }).read(),
			).toEqual([false]);
	});

	it('gives a paper counted for the company to the GSTIN its record keeps, else to the home one', async () => {
		const company = { scope: COMPANY_NUMBER_SCOPE, day: null, issuedAt: '2026-11-05T20:00:00.000Z' };
		const lines = [held('refundVoucher', 'one', company)];
		const kept = (gstRegistrationId: string | null) => ({ kept: { refundVoucher: { gstRegistrationId } } });
		expect(await papersOf(lines, kept(HOME.id)).read()).toHaveLength(1);
		expect(await papersOf(lines, kept('gst_other')).read()).toHaveLength(0);
		// Its record keeps none: the home registration's, or nobody's while there is none.
		expect(await papersOf(lines, kept(null)).read()).toHaveLength(1);
		expect(await papersOf(lines, { ...kept(null), home: null }).read()).toHaveLength(0);
		// A line without its day is of the day it was issued in India.
		const { service } = papersOf(lines);
		const { issued } = await service.between(HOME, '2026-11-01', '2026-11-30', { invoices: [], creditNotes: [] });
		expect(issued[0]?.day).toBe('2026-11-06');
	});
});

describe('the fixed assets a GSTIN sold, with their numbers checked against the register', () => {
	function salesOf(assets: ReturnType<typeof asset>[], register: Partial<IssuedNumber>[] = [], rules = RULES) {
		const findIssued = vi.fn(async (_series: string[], _number: string) => register.map((one) => line(one)));
		const service = new AssetSales(
			{ soldUnder: async () => assets } as never,
			{ findIssued } as never,
			{ get: async () => ({ series: { taxInvoice: { prefix: 'TI' }, creditNote: { prefix: 'CN' } } }) } as never,
			{ ruleSetEntries: async (id: string) => rules[id] ?? [] } as never,
		);
		return { service, findIssued };
	}
	const LAW = [...(RULES['RS-GST'] ?? []), ...(RULES['RS-YEARS'] ?? [])];

	it('finds a typed number another paper of the shop has, in the same GST year', async () => {
		const typed = { series: 'taxInvoice', number: ' as/9 ', day: '2026-11-20' } as const;
		const repeated = salesOf([], [{ scope: COMPANY_NUMBER_SCOPE, number: 'AS/9', day: null }]);
		expect(await repeated.service.numberProblem(HOME.id, typed)).toBe('asset_number_repeated');
		expect(repeated.findIssued).toHaveBeenCalledWith(['taxInvoice'], 'AS/9');
		// Another GSTIN's own line, or one of another year, is no other paper of this one.
		expect(
			await salesOf([], [{ scope: 'gst_other', number: 'AS/9' }]).service.numberProblem(HOME.id, typed),
		).toBeNull();
		expect(
			await salesOf([], [{ number: 'AS/9', day: '2025-11-20' }]).service.numberProblem(HOME.id, typed),
		).toBeNull();
		// With no GST year in the rules, one number is one paper in any year.
		expect(
			await salesOf([], [{ number: 'AS/9', day: '2025-11-20' }], {}).service.numberProblem(HOME.id, typed),
		).toBe('asset_number_repeated');
	});

	it('gives the month’s sales, a number the register gave the asset itself never being a repeat', async () => {
		const own = { number: SALE.invoiceNumber, holder: { kind: 'fixedAsset', id: 'a1' } };
		const month = (one: ReturnType<typeof salesOf>, law = LAW) =>
			one.service.between(HOME, '2026-11-01', '2026-11-30', law);
		const issued = await month(salesOf([sold('a1')], [own]));
		expect(issued.invoices.map((invoice) => [invoice.number, invoice.taxableINR])).toEqual([['AS/1', 50_000]]);
		expect(issued.problems).toEqual([]);
		// The register lists it already, so it is not a typed number of its own.
		expect(issued.papers).toEqual([]);
		const taken = await month(salesOf([sold('a1')], [{ ...own, holder: { kind: 'taxInvoice', id: 'inv_4' } }]));
		expect(taken.problems).toEqual([{ table: '13', problem: 'asset_number_repeated', document: 'AS/1 (FA-a1)' }]);
		expect((await month(salesOf([sold('a1')], [own]), [])).problems).toEqual([]);
	});
});
