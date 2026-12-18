import type { GstReturnDraft, TaxInvoice } from '@saha-textile/contracts';
import { DUE_DATES, GST_LAW, HSN_RATES, LAW_YEARS } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { GstReturnsService } from '../src/gst/gst-returns.service';
import { sameReturnFigures } from '../src/gst/return-figures';

/**
 * Copy check 6 (brief "Refunds, fees and draft entries" §5, owner C1, 19 Dec 2026): a GST return draft holds its own
 * copy of the books' figures from the moment it was prepared. Approve works the return out from the books again and
 * refuses with `gst_return_figures_changed` (prepare it again) when they no longer match; nothing is saved then.
 */

const at = '2026-12-19T06:00:00.000Z';
const now = new Date(at);
const GSTIN = '19DBYPS6736R1ZZ';
const accountant = { userId: 'adm_acc', permissions: ['accounts.post'] } as never;
const ca = { userId: 'adm_ca', permissions: ['accounts.post', 'accounts.lock'] } as never;
const terms = (from: string, over: Record<string, unknown> = {}) => ({
	from,
	kind: 'regular',
	scheme: 'monthly',
	compositionRatePercent: null,
	lastYearTurnoverINR: 0,
	eInvoice: false,
	eInvoiceThirtyDays: false,
	annualReturn: true,
	reconciliationStatement: false,
	hsnDigits: 6,
	...over,
});
const REGISTRATIONS: Record<string, unknown> = {
	reg_wb: { id: 'reg_wb', gstin: GSTIN, stateCode: '19', legalName: 'K.R. Marketing', terms: [terms('2026-04-01')] },
	reg_q: { id: 'reg_q', gstin: GSTIN, stateCode: '19', terms: [terms('2026-04-01', { scheme: 'qrmp' })] },
};
const invoice = (id: string, number: string, taxableINR = 1000): TaxInvoice =>
	({
		id,
		number,
		date: '2026-11-10',
		gstRegistrationId: 'reg_wb',
		gstin: GSTIN,
		locationId: 'loc_bar',
		orderId: `ord_${id}`,
		orderNumber: `ST-${id}`,
		shipmentId: null,
		seller: { name: 'K.R. Marketing', gstin: GSTIN, address: '', stateCode: '19' },
		buyer: { name: 'Ananya Das', gstin: null, address: '', stateCode: '19' },
		placeOfSupply: '19',
		interState: false,
		lines: [
			{
				lineId: 'a',
				sku: 'S',
				title: 'Saree',
				hsn: '50071090',
				quantity: 1,
				unit: 'PCS',
				unitPriceINR: taxableINR * 1.05,
				ratePercent: 5,
				taxableINR,
				cgstINR: taxableINR * 0.025,
				sgstINR: taxableINR * 0.025,
				igstINR: 0,
				totalINR: taxableINR * 1.05,
			},
		],
		shippingINR: 0,
		taxableINR,
		cgstINR: taxableINR * 0.025,
		sgstINR: taxableINR * 0.025,
		igstINR: 0,
		roundOffINR: 0,
		totalINR: taxableINR * 1.05,
		ratesPendingCa: false,
		status: 'issued',
		cancellation: null,
		voucherId: null,
		createdBy: null,
		createdAt: at,
	}) as unknown as TaxInvoice;
const NO_BOOKS = {
	selfInvoices: [],
	twoBImported: true,
	itc2b: { igst: 0, cgst: 0, sgst: 0 },
	acceptedNotInBooks: 0,
	reversedInBooks: { igst: 0, cgst: 0, sgst: 0 },
	rule37: { igst: 0, cgst: 0, sgst: 0 },
	reclaimed: { igst: 0, cgst: 0, sgst: 0 },
};

function build(options: { filings?: unknown[] } = {}) {
	const store = new Map<string, GstReturnDraft>();
	const books = { invoices: [invoice('ti_1', 'TI/26-27/000001')], inputs: { ...NO_BOOKS } };
	const drafts = {
		get: async (id: string) => store.get(id) ?? null,
		find: async (registrationId: string, returnType: string, month: string) =>
			[...store.values()].find(
				(d) => d.gstRegistrationId === registrationId && d.returnType === returnType && d.month === month,
			) ?? null,
		listForRegistration: async (registrationId: string) =>
			[...store.values()].filter((d) => d.gstRegistrationId === registrationId),
		save: vi.fn(async (next: GstReturnDraft, expectedVersion: number | null) => {
			const saved = { ...next, version: expectedVersion === null ? 0 : expectedVersion + 1 };
			// Kept as the database would hand it back: plain data, keys in any order.
			store.set(next.id, JSON.parse(JSON.stringify(saved)) as GstReturnDraft);
			return saved;
		}),
	};
	const schemes = {
		work: vi.fn(async (_registration: unknown, write: { pmt06Method: string }, _existing?: unknown) => ({
			summary: [{ table: 'pmt06_cgst', records: 0, taxable: 0, tax: books.inputs.rule37.cgst }],
			problems: [],
			portal: { reason: write.pmt06Method === 'fixed_sum' ? 'FIXED_SUM' : 'SELF_ASSESSMENT' },
			setOff: null,
			inward6a: null,
			isdShares: null,
		})),
		quarterGstr1: vi.fn(),
		quarterGstr3b: vi.fn(),
	};
	const service = new GstReturnsService(
		drafts as never,
		{ list: async () => options.filings ?? [] } as never,
		{
			getRegistration: async (id: string) => REGISTRATIONS[id] ?? null,
			getProfile: async () => ({ booksStartOn: '2026-11-01' }),
		} as never,
		{ listForGstin: async () => books.invoices, get: async () => null } as never,
		{ listForGstin: async () => [] } as never,
		{ listForGstin: async () => [] } as never,
		{
			ruleSetEntries: async (code: string) =>
				code === 'RS-YEARS'
					? [...LAW_YEARS.entries]
					: code === 'RS-GST'
						? [...GST_LAW.entries]
						: code === 'RS-HSN-RATES'
							? [...HSN_RATES.entries]
							: [...DUE_DATES.entries],
		},
		{ findById: async () => null } as never,
		{ collect: async () => books.inputs } as never,
		schemes as never,
		{ branchInvoicesFrom: async () => [] } as never,
		{ forMonth: async () => undefined } as never,
	);
	return { service, store, books, drafts, schemes };
}
const prepare = (over: Record<string, unknown> = {}) =>
	({
		gstRegistrationId: 'reg_wb',
		returnType: 'GSTR-1',
		month: '2026-11',
		adjustments: [],
		pmt06Method: 'self_assessment',
		...over,
	}) as never;
const checkedDraft = async (h: ReturnType<typeof build>, over: Record<string, unknown> = {}) => {
	const prepared = await h.service.prepare(prepare(over), accountant, now);
	return h.service.step(prepared.id, { to: 'checked', version: prepared.version }, accountant, now);
};
const refusal = (code: string) => ({ response: { message: code } });

describe('approving a GST return compares the books with the prepared figures (copy check 6)', () => {
	it('approves a return whose books are as they were when it was prepared', async () => {
		const h = build();
		const checked = await checkedDraft(h);
		const approved = await h.service.step(checked.id, { to: 'approved', version: checked.version }, ca, now);
		expect(approved).toMatchObject({ status: 'approved', approvedBy: 'adm_ca' });
	});

	it('refuses once the books changed after Prepare, and keeps the draft as it was', async () => {
		const h = build();
		const checked = await checkedDraft(h);
		h.books.invoices = [...h.books.invoices, invoice('ti_2', 'TI/26-27/000002', 2000)];
		const saves = h.drafts.save.mock.calls.length;
		await expect(
			h.service.step(checked.id, { to: 'approved', version: checked.version }, ca, now),
		).rejects.toMatchObject(refusal('gst_return_figures_changed'));
		expect(h.drafts.save.mock.calls.length).toBe(saves);
		expect(h.store.get(checked.id)?.status).toBe('checked');
		// Prepared again from the books as they are now, it approves.
		const again = await checkedDraft(h);
		expect((await h.service.step(again.id, { to: 'approved', version: again.version }, ca, now)).status).toBe(
			'approved',
		);
	});

	it('works GSTR-3B out again with the accountant’s own changes, and sees the books move under it', async () => {
		const filed = { gstRegistrationId: 'reg_wb', returnType: 'GSTR-1', month: '2026-11', arn: 'AA19112612345' };
		const withCredit = { ...NO_BOOKS, itc2b: { igst: 0, cgst: 400, sgst: 400 } };
		const h = build({ filings: [filed] });
		h.books.inputs = withCredit;
		const adjustments = [{ table: '4B', igst: 0, cgst: 10, sgst: 10, reason: 'Credit taken back by hand' }];
		const checked = await checkedDraft(h, { returnType: 'GSTR-3B', adjustments });
		expect(checked.adjustments).toEqual(adjustments);
		const approved = await h.service.step(checked.id, { to: 'approved', version: checked.version }, ca, now);
		expect(approved.status).toBe('approved');
		const moved = build({ filings: [filed] });
		moved.books.inputs = withCredit;
		const draft = await checkedDraft(moved, { returnType: 'GSTR-3B', adjustments });
		moved.books.inputs = { ...withCredit, itc2b: { igst: 0, cgst: 500, sgst: 500 } };
		await expect(
			moved.service.step(draft.id, { to: 'approved', version: draft.version }, ca, now),
		).rejects.toMatchObject(refusal('gst_return_figures_changed'));
	});

	it('works PMT-06 out again the way it was prepared, by fixed sum or by self-assessment', async () => {
		for (const pmt06Method of ['fixed_sum', 'self_assessment']) {
			const h = build();
			const checked = await checkedDraft(h, { gstRegistrationId: 'reg_q', returnType: 'PMT-06', pmt06Method });
			await h.service.step(checked.id, { to: 'approved', version: checked.version }, ca, now);
			expect(h.schemes.work.mock.calls.at(-1)?.[1]).toMatchObject({ pmt06Method });
			expect(h.schemes.work.mock.calls.at(-1)?.[2]).toMatchObject({ id: checked.id });
		}
		const h = build();
		const checked = await checkedDraft(h, { gstRegistrationId: 'reg_q', returnType: 'PMT-06' });
		h.books.inputs = { ...NO_BOOKS, rule37: { igst: 0, cgst: 7, sgst: 7 } };
		await expect(
			h.service.step(checked.id, { to: 'approved', version: checked.version }, ca, now),
		).rejects.toMatchObject(refusal('gst_return_figures_changed'));
	});

	it('checks the figures last, after the cheaper refusals', async () => {
		const h = build();
		const prepared = await h.service.prepare(prepare(), accountant, now);
		h.books.invoices = [];
		await expect(
			h.service.step(prepared.id, { to: 'approved', version: prepared.version }, ca, now),
		).rejects.toMatchObject(refusal('gst_return_wrong_step'));
	});
});

describe('the same figures, however they were kept', () => {
	const figures = {
		summary: [{ table: 'b2cs', records: 1, taxable: 1000, tax: 50 }],
		problems: [],
		portal: {
			gstin: GSTIN,
			b2cs: [
				{ txval: 1000, camt: 25 },
				{ txval: 500, camt: 12.5 },
			],
			note: null,
		},
		setOff: null,
		isdShares: null,
	};

	it('reads key order, list order, empty values and float noise as the same', () => {
		const kept = {
			isdShares: undefined,
			setOff: null,
			portal: {
				b2cs: [
					{ camt: 12.5, txval: 500 },
					{ camt: 25.000000000001, txval: 1000 },
				],
				gstin: GSTIN,
			},
			problems: [],
			summary: [{ tax: 50, taxable: 1000, records: 1, table: 'b2cs' }],
		};
		expect(sameReturnFigures(figures, kept)).toBe(true);
	});

	it('compares as kept a value the draft’s schema can’t read', () => {
		const odd = { ...figures, summary: [{ table: 'b2cs', records: 1, taxable: 1000, tax: null }] };
		expect(sameReturnFigures(odd, JSON.parse(JSON.stringify(odd)))).toBe(true);
		expect(sameReturnFigures(odd, figures)).toBe(false);
	});

	it('reads any changed amount, row or table as different', () => {
		expect(sameReturnFigures(figures, { ...figures, summary: [{ ...figures.summary[0], tax: 51 }] })).toBe(false);
		expect(sameReturnFigures(figures, { ...figures, portal: { ...figures.portal, b2cs: [] } })).toBe(false);
		expect(
			sameReturnFigures(figures, {
				...figures,
				problems: [{ table: '12', problem: 'hsn_digits', document: 'x' }],
			}),
		).toBe(false);
	});
});
