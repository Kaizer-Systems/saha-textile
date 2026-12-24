import type { GstReturnDraft } from '@saha-textile/contracts';
import { DUE_DATES } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { GstReturnsService } from '../src/gst/gst-returns.service';

/**
 * Brief 26 B13: the credit the last approved or filed GSTR-3B before a month carried forward is used by that month's
 * set-off before cash (s.49), instead of the tax it covers being paid again in cash. Drafts still being worked on,
 * other returns, later months and drafts with no set-off are never read for it.
 */

const at = '2026-11-28T06:00:00.000Z';
const now = new Date(at);
const GSTIN = '19DBYPS6736R1ZZ';
const accountant = { userId: 'adm_acc', permissions: ['accounts.post'] } as never;
const heads = (cgst: number) => ({ igst: 0, cgst, sgst: cgst });

/** A 3B worked out earlier, with what its set-off carried into the next month. */
const draft = (
	id: string,
	month: string,
	status: GstReturnDraft['status'],
	carriedCgst: number | null,
	returnType: GstReturnDraft['returnType'] = 'GSTR-3B',
) =>
	({
		id,
		gstRegistrationId: 'reg_wb',
		gstin: GSTIN,
		returnType,
		month,
		status,
		summary: [],
		problems: [],
		portal: {},
		setOff:
			carriedCgst === null
				? null
				: {
						liability: heads(0),
						credit: heads(carriedCgst),
						igstUsed: heads(0),
						cgstUsed: { cgst: 0, igst: 0 },
						sgstUsed: { sgst: 0, igst: 0 },
						cash: heads(0),
						carried: heads(carriedCgst),
						reverseChargeCash: heads(0),
						deposited: null,
					},
		adjustments: [],
		version: 0,
	}) as unknown as GstReturnDraft;

/** November's one sale: CGST and SGST of ₹25 each (2,500 paise). */
const SALE = {
	id: 'ti_1',
	number: 'TI/26-27/000001',
	date: '2026-11-10',
	gstRegistrationId: 'reg_wb',
	gstin: GSTIN,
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
			unitPriceINR: 1050,
			ratePercent: 5,
			taxableINR: 1000,
			cgstINR: 25,
			sgstINR: 25,
			igstINR: 0,
			totalINR: 1050,
		},
	],
	shippingINR: 0,
	taxableINR: 1000,
	cgstINR: 25,
	sgstINR: 25,
	igstINR: 0,
	roundOffINR: 0,
	totalINR: 1050,
	status: 'issued',
	cancellation: null,
};
const NO_BOOKS = {
	selfInvoices: [],
	twoBImported: true,
	itc2b: heads(0),
	acceptedNotInBooks: 0,
	reversedInBooks: heads(0),
	rule37: heads(0),
	reclaimed: heads(0),
	credit: [],
	waiting: [],
};

function build(earlier: GstReturnDraft[]) {
	const store = new Map(earlier.map((d) => [d.id, d]));
	const drafts = {
		get: async (id: string) => store.get(id) ?? null,
		find: async (registrationId: string, returnType: string, month: string) =>
			[...store.values()].find(
				(d) => d.gstRegistrationId === registrationId && d.returnType === returnType && d.month === month,
			) ?? null,
		listForRegistration: vi.fn(async (registrationId: string) =>
			[...store.values()].filter((d) => d.gstRegistrationId === registrationId),
		),
		save: async (next: GstReturnDraft) => next,
	};
	const service = new GstReturnsService(
		drafts as never,
		{
			// November's GSTR-1 is filed; its 3B is not.
			list: async () => [
				{
					gstRegistrationId: 'reg_wb',
					returnType: 'GSTR-1',
					month: '2026-11',
					arn: 'AA19',
					filedOn: '2026-12-11',
				},
			],
		} as never,
		{
			getRegistration: async () => ({
				id: 'reg_wb',
				gstin: GSTIN,
				stateCode: '19',
				terms: [{ from: '2026-04-01', kind: 'regular', scheme: 'monthly', hsnDigits: 6 }],
			}),
		} as never,
		{ listForGstin: async () => [SALE], get: async () => null } as never,
		{ listForGstin: async () => [] } as never,
		{ listForGstin: async () => [] } as never,
		{ ruleSetEntries: async () => [...DUE_DATES.entries] } as never,
		{ findById: async () => ({ displayName: 'Sudip Ghosh' }) } as never,
		{ collect: async () => NO_BOOKS } as never,
		{} as never,
		{ branchInvoicesFrom: async () => [] } as never,
		// The credit the GSTIN's first 3B starts from, recorded as none before.
		{ forFirst: async () => ({ carriedIn: undefined, toReclaim: undefined, opening: null }) } as never,
	);
	return { service, drafts };
}
const prepare = (service: GstReturnsService) =>
	service.prepare(
		{ gstRegistrationId: 'reg_wb', returnType: 'GSTR-3B', month: '2026-11', adjustments: [] } as never,
		accountant,
		now,
	);

describe('credit carried into a month’s GSTR-3B (B13)', () => {
	it('is none without an earlier 3B: the tax is paid in cash', async () => {
		// Only October's GSTR-1 was worked out here; November's 3B reads its sale from the books.
		const { service, drafts } = build([draft('g1_oct', '2026-10', 'filed', null, 'GSTR-1')]);
		const { setOff } = await prepare(service);
		expect(setOff).toMatchObject({ credit: heads(0), cash: heads(2_500), carried: heads(0) });
		expect(drafts.listForRegistration).toHaveBeenCalledWith('reg_wb');
	});

	it('never comes from a 3B still being worked on, another return, a later month or one with no set-off', async () => {
		const { service } = build([
			draft('g3b_sep', '2026-09', 'prepared', 700),
			draft('g3b_oct', '2026-10', 'checked', 900),
			draft('g1_oct', '2026-10', 'approved', 800, 'GSTR-1'),
			draft('g3b_dec', '2026-12', 'approved', 600),
			draft('g3b_aug', '2026-08', 'filed', null),
		]);
		const { setOff } = await prepare(service);
		expect(setOff).toMatchObject({ credit: heads(0), cash: heads(2_500) });
	});

	it('is what the latest approved or filed 3B before the month carried, used before cash', async () => {
		const { service } = build([
			draft('g3b_oct', '2026-10', 'filed', 1_000),
			draft('g3b_sep', '2026-09', 'approved', 300),
			draft('g3b_dec', '2026-12', 'approved', 600),
		]);
		const { setOff } = await prepare(service);
		// ₹10 of each carried from October, so ₹15 of each in cash and nothing left to carry.
		expect(setOff).toMatchObject({ credit: heads(1_000), cash: heads(1_500), carried: heads(0) });
	});
});

describe('output tax carried below nil into a month’s GSTR-3B (audit 2 C-14)', () => {
	it('lowers the month’s tax on the same head by what the latest 3B carried below nil, and carries what is left', async () => {
		const october = draft('g3b_oct', '2026-10', 'filed', 0);
		const { service } = build([
			{ ...october, setOff: { ...october.setOff!, negativeCarried: heads(1_000) } } as GstReturnDraft,
		]);
		const { setOff } = await prepare(service);
		// ₹10 of each went below nil in October: ₹15 of each is paid now.
		expect(setOff).toMatchObject({ liability: heads(1_500), cash: heads(1_500), negativeCarried: heads(0) });
	});

	it('takes nothing off when the latest 3B carried nothing below nil, or was worked out before it was kept', async () => {
		const october = draft('g3b_oct', '2026-10', 'filed', 0);
		for (const negativeCarried of [null, undefined]) {
			const { service } = build([
				{ ...october, setOff: { ...october.setOff!, negativeCarried } } as GstReturnDraft,
			]);
			expect((await prepare(service)).setOff).toMatchObject({
				liability: heads(2_500),
				negativeCarried: heads(0),
			});
		}
	});
});
