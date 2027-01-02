import type { GstReturnDraft } from '@saha-textile/contracts';
import { DUE_DATES } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { GstReturnsService } from '../src/gst/gst-returns.service';

/**
 * Audit 2 C-14 and brief 26 B13 on a quarterly (QRMP) GSTIN: the quarter's GSTR-3B gets the credit the last 3B carried
 * forward and the output tax it carried below nil, as a monthly 3B does; with no earlier 3B, the credit the books
 * brought in when they started in one of the quarter's three months (audit V-01).
 */

const now = new Date('2026-10-05T06:00:00.000Z');
const accountant = { userId: 'adm_acc', permissions: ['accounts.post'] } as never;
const heads = (cgst: number) => ({ igst: 0, cgst, sgst: cgst });

const june = {
	id: 'g3b_jun',
	gstRegistrationId: 'reg_q',
	gstin: '19DBYPS6736R1ZZ',
	returnType: 'GSTR-3B',
	month: '2026-06',
	status: 'filed',
	summary: [],
	problems: [],
	portal: {},
	setOff: {
		liability: heads(0),
		credit: heads(700),
		igstUsed: heads(0),
		cgstUsed: { cgst: 0, igst: 0 },
		sgstUsed: { sgst: 0, igst: 0 },
		cash: heads(0),
		carried: heads(700),
		negativeCarried: heads(250),
		reverseChargeCash: heads(0),
		deposited: null,
	},
	adjustments: [],
	version: 0,
} as unknown as GstReturnDraft;

/** Audit V-04: table 5.1's interest runs to the quarter's GSTR-3B due date, at RS-GST's rate, read with the carry. */
const rules = {
	returnRules: expect.any(Array),
	toReclaim: heads(0),
	opening: null,
	earlierWithoutFigures: null,
	lateTax: [],
};
const interest = { returnDueOn: expect.any(String), law: expect.any(Array) };

function build(earlier: GstReturnDraft[], openingMonth: string | null, cash = heads(0)) {
	const store = new Map(earlier.map((d) => [d.id, d]));
	const quarterGstr3b = vi.fn(async (..._args: unknown[]) => ({
		summary: [],
		problems: [],
		portal: {},
		setOff: { ...june.setOff!, negativeCarried: heads(0), cash },
		reverseChargeCash: heads(0),
		deposited: heads(0),
	}));
	const forFirst = vi.fn(async (_registration: string, months: readonly string[]) => ({
		carriedIn: openingMonth && months.includes(openingMonth) ? heads(400) : undefined,
		toReclaim: undefined,
		opening: null,
	}));
	const service = new GstReturnsService(
		{
			get: async (id: string) => store.get(id) ?? null,
			find: async () => null,
			listForRegistration: async () => [...store.values()],
			save: async (next: GstReturnDraft) => next,
		} as never,
		{
			list: async () => [
				{
					gstRegistrationId: 'reg_q',
					returnType: 'GSTR-1',
					month: '2026-09',
					arn: 'AA19',
					filedOn: '2026-10-13',
				},
			],
		} as never,
		{
			getRegistration: async () => ({
				id: 'reg_q',
				gstin: '19DBYPS6736R1ZZ',
				stateCode: '19',
				terms: [{ from: '2026-04-01', kind: 'regular', scheme: 'qrmp', hsnDigits: 4 }],
			}),
		} as never,
		{ listForGstin: async () => [], get: async () => null } as never,
		{ listForGstin: async () => [] } as never,
		{ listForGstin: async () => [] } as never,
		{ ruleSetEntries: async () => [...DUE_DATES.entries] } as never,
		{ findById: async () => null } as never,
		{ collect: async () => ({}) } as never,
		{ quarterGstr1: async () => ({ summary: [], problems: [], portal: {} }), quarterGstr3b } as never,
		{ branchInvoicesFrom: async () => [] } as never,
		{ forFirst } as never,
	);
	return { service, quarterGstr3b, forFirst };
}

const prepare = (service: GstReturnsService) =>
	service.prepare(
		{ gstRegistrationId: 'reg_q', returnType: 'GSTR-3B', month: '2026-09', adjustments: [] } as never,
		accountant,
		now,
	);

describe('a quarterly GSTR-3B’s carried credit and carried negative tax', () => {
	it('passes what the last 3B carried, credit and negative tax, to the quarter’s working', async () => {
		const { service, quarterGstr3b, forFirst } = build([june], null);
		await prepare(service);
		expect(quarterGstr3b.mock.calls[0]?.[3]).toEqual({
			...rules,
			carriedIn: heads(700),
			negativeIn: heads(250),
			interest,
		});
		expect(forFirst).not.toHaveBeenCalled();
	});

	it('with no earlier 3B, uses the credit the books brought in when they started in one of the quarter’s months', async () => {
		const { service, quarterGstr3b, forFirst } = build([], '2026-08');
		await prepare(service);
		expect(forFirst.mock.calls.map(([, months]) => months)).toEqual([['2026-07', '2026-08', '2026-09']]);
		expect(quarterGstr3b.mock.calls[0]?.[3]).toEqual({
			...rules,
			carriedIn: heads(400),
			negativeIn: undefined,
			interest,
		});
	});

	it('with no earlier 3B and books started in another quarter, carries nothing in', async () => {
		const { service, quarterGstr3b, forFirst } = build([], null);
		await prepare(service);
		expect(forFirst).toHaveBeenCalledTimes(1);
		expect(quarterGstr3b.mock.calls[0]?.[3]).toEqual({
			...rules,
			carriedIn: undefined,
			negativeIn: undefined,
			interest,
		});
	});

	it('marks a quarter whose set-off posts nothing as settled, and one with cash to pay as open (audit 2 C-14)', async () => {
		expect((await prepare(build([june], null).service)).nothingToSetOff).toBe(true);
		expect((await prepare(build([june], null, heads(300)).service)).nothingToSetOff).toBe(false);
	});
});
