import { describe, expect, it, vi } from 'vitest';

import { LedgerService } from '../src/ledger/ledger.service';

/** Audit 2 C-18: Accounts › GST returns › Mark filed takes a GSTIN's periods of a return in order. */

const owner = { userId: 'adm_owner', permissions: ['accounts.lock'] } as never;
const registration = {
	id: 'reg_wb',
	gstin: '19DBYPS6736R1ZZ',
	terms: [{ from: '2026-04-01', kind: 'regular', scheme: 'monthly' }],
};

function build(filed: { gstRegistrationId: string; returnType: string; month: string; months: string[] }[]) {
	const gstReturns = { list: vi.fn(async () => filed), insert: vi.fn(async () => undefined) };
	const audit = { append: vi.fn(async () => undefined) };
	const company = {
		getRegistration: async (id: string) => (id === 'reg_wb' ? registration : null),
		getProfile: async () => ({ booksStartOn: '2026-04-01' }),
	};
	const none = {} as never;
	const service = new LedgerService(
		none,
		none,
		none,
		company as never,
		none,
		none,
		audit as never,
		none,
		none,
		none,
		none,
		none,
		none,
		none,
		gstReturns as never,
		none,
		none,
		none,
	);
	return { service, gstReturns };
}

const write = (month: string) => ({
	gstRegistrationId: 'reg_wb',
	returnType: 'GSTR-3B' as const,
	month,
	arn: 'AA1911261234567',
	filedOn: '2026-11-20',
	acknowledgement: null,
});

describe('marking a GST return filed in period order (C-18)', () => {
	it('refuses a month while an earlier month of the same return for the GSTIN is not filed, naming it', async () => {
		const { service, gstReturns } = build([
			{ gstRegistrationId: 'reg_wb', returnType: 'GSTR-3B', month: '2026-04', months: [] },
			// Another GSTIN's May never counts for this one.
			{ gstRegistrationId: 'reg_od', returnType: 'GSTR-3B', month: '2026-05', months: [] },
		]);
		await expect(service.markFiled(write('2026-06'), owner)).rejects.toMatchObject({
			response: { message: 'gst_earlier_period_unfiled:2026-05' },
		});
		expect(gstReturns.insert).not.toHaveBeenCalled();
		expect(await service.markFiled(write('2026-05'), owner)).toMatchObject({ month: '2026-05' });
		expect(gstReturns.insert).toHaveBeenCalledTimes(1);
	});
});
