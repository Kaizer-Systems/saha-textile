import { describe, expect, it, vi } from 'vitest';

import { LedgerService } from '../src/ledger/ledger.service';

import { dayChecks } from './day-checks';

/**
 * Accounts › GST returns › Mark filed takes a GSTIN's periods of a return in order (audit 2 C-18), and only once they are
 * over; a filing marked by mistake is taken back by an Administrator, the latest first.
 */

const owner = { userId: 'adm_owner', permissions: ['accounts.lock'], administrator: true } as never;
const accountant = { userId: 'adm_accounts', permissions: ['accounts.lock'], administrator: false } as never;
const NOW = new Date('2026-12-24T06:00:00.000Z');
const registration = {
	id: 'reg_wb',
	gstin: '19DBYPS6736R1ZZ',
	terms: [{ from: '2026-04-01', kind: 'regular', scheme: 'monthly' }],
};

function build(
	filed: { gstRegistrationId: string; returnType: string; month: string; months: string[] }[],
	scheme: 'monthly' | 'qrmp' = 'monthly',
	/** Where each return's draft stands; approved unless given. */
	status: (month: string) => 'prepared' | 'checked' | 'approved' | null = () => 'approved',
) {
	const rows = filed.map((f) => ({ arn: 'AA1911261234567', at: `${f.month}-28T10:00:00.000Z`, ...f }));
	const gstReturns = {
		list: vi.fn(async () => [...rows]),
		insert: vi.fn(async () => undefined),
		remove: vi.fn(async (f: { returnType: string; month: string; at: string }) => {
			const i = rows.findIndex((r) => r.returnType === f.returnType && r.month === f.month && r.at === f.at);
			if (i >= 0) rows.splice(i, 1);
			return i >= 0;
		}),
	};
	const audit = { append: vi.fn(async () => undefined) };
	const company = {
		getRegistration: async (id: string) =>
			id === 'reg_wb' ? { ...registration, terms: [{ ...registration.terms[0], scheme }] } : null,
		getProfile: async () => ({ booksStartOn: '2026-04-01' }),
	};
	const none = {} as never;
	const service = new LedgerService(
		none,
		none,
		none,
		company as never,
		none,
		{ withTransaction: async (work: (context: unknown) => unknown) => work({}) } as never,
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
		null,
		null,
		null,
		null,
		null,
		null,
		null,
		null,
		null,
		null,
		null,
		{
			find: async (_id: string, _returnType: string, month: string) =>
				status(month) ? { status: status(month) } : null,
		} as never,
		undefined,
		undefined,
		dayChecks(),
	);
	return { service, gstReturns, audit };
}

const write = (month: string, over: { returnType?: 'GSTR-3B' | 'PMT-06' | 'CMP-08'; filedOn?: string } = {}) => ({
	gstRegistrationId: 'reg_wb',
	returnType: 'GSTR-3B' as const,
	month,
	arn: 'AA1911261234567',
	filedOn: '2026-11-20',
	acknowledgement: null,
	...over,
});

describe('marking a GST return filed in period order (C-18)', () => {
	it('refuses a month while an earlier month of the same return for the GSTIN is not filed, naming it', async () => {
		const { service, gstReturns } = build([
			{ gstRegistrationId: 'reg_wb', returnType: 'GSTR-3B', month: '2026-04', months: [] },
			// Another GSTIN's May never counts for this one.
			{ gstRegistrationId: 'reg_od', returnType: 'GSTR-3B', month: '2026-05', months: [] },
		]);
		await expect(service.markFiled(write('2026-06'), owner, NOW)).rejects.toMatchObject({
			response: { message: 'gst_earlier_period_unfiled:2026-05' },
		});
		expect(gstReturns.insert).not.toHaveBeenCalled();
		expect(await service.markFiled(write('2026-05'), owner, NOW)).toMatchObject({ month: '2026-05' });
		expect(gstReturns.insert).toHaveBeenCalledTimes(1);
	});

	it('refuses a period still running, and a filing day before its end or after today', async () => {
		const before = ['04', '05', '06', '07', '08', '09', '10', '11'].map((m) => ({
			gstRegistrationId: 'reg_wb',
			returnType: 'GSTR-3B',
			month: `2026-${m}`,
			months: [],
		}));
		const refusal = async (...asked: Parameters<typeof write>) => {
			const { service, gstReturns } = build(asked[0] === '2026-12' ? before : before.slice(0, -1));
			const answer = await service.markFiled(write(...asked), owner, NOW).then(
				() => null,
				(error: { response: { message: string; issues?: { code: string }[] } }) =>
					error.response.issues?.[0]?.code ?? error.response.message,
			);
			expect(gstReturns.insert).toHaveBeenCalledTimes(answer ? 0 : 1);
			return answer;
		};
		// The finding: December marked filed on 24 December, with a filing day in 2031, shut every invoice of the month.
		expect(await refusal('2026-12', { filedOn: '2031-01-01' })).toBe('gst_period_not_over:2026-12');
		expect(await refusal('2026-12', { filedOn: '2026-12-24' })).toBe('gst_period_not_over:2026-12');
		expect(await refusal('2026-11', { filedOn: '2026-12-25' })).toBe('gst_filed_in_future');
		expect(await refusal('2026-11', { filedOn: '2026-11-30' })).toBe('gst_filed_before_period_end');
		expect(await refusal('2026-11', { filedOn: '2026-12-01' })).toBeNull();
		// The GSTIN's own terms start in April 2026.
		expect(await refusal('2026-03', { filedOn: '2026-12-01' })).toBe('gst_period_before_registration:2026-04');
		expect(await refusal('2026-11', { returnType: 'CMP-08', filedOn: '2026-12-01' })).toBe(
			'gst_return_not_for_this_gstin',
		);
	});

	it('asks for the approved return whose figures the next one starts from (R2-05)', async () => {
		const april = [{ gstRegistrationId: 'reg_wb', returnType: 'GSTR-3B', month: '2026-04', months: [] }];
		for (const status of ['prepared', 'checked', null] as const) {
			const { service, gstReturns } = build(april, 'monthly', () => status);
			await expect(service.markFiled(write('2026-05'), owner, NOW)).rejects.toMatchObject({
				response: { message: 'gst_return_not_approved' },
			});
			expect(gstReturns.insert).not.toHaveBeenCalled();
		}
		// A PMT-06 is a payment of its own: no return is worked out from its approval.
		const quarterly = build([], 'qrmp', () => null);
		await quarterly.service.markFiled(
			write('2026-07', { returnType: 'PMT-06', filedOn: '2026-08-20' }),
			owner,
			NOW,
		);
		expect(quarterly.gstReturns.insert).toHaveBeenCalledTimes(1);
	});

	it('marks a quarterly return under its quarter’s last month, once the quarter is over', async () => {
		const { service, gstReturns } = build([], 'qrmp');
		const ask = (month: string, over: Parameters<typeof write>[1] = {}, now = NOW) =>
			service.markFiled(write(month, over), owner, now);
		// April alone would have shut April to June while the returns look for the filing under June.
		await expect(ask('2026-04')).rejects.toMatchObject({
			response: { message: 'gst_filing_quarter_month:2026-06' },
		});
		await expect(
			ask('2026-06', { filedOn: '2026-06-20' }, new Date('2026-06-20T06:00:00.000Z')),
		).rejects.toMatchObject({ response: { message: 'gst_period_not_over:2026-06' } });
		expect(await ask('2026-06')).toMatchObject({ months: ['2026-04', '2026-05', '2026-06'] });
		// A PMT-06 is a payment: it can be made while its month runs, and is marked once the month is over.
		expect(await ask('2026-07', { returnType: 'PMT-06', filedOn: '2026-07-20' })).toMatchObject({ months: [] });
		expect(gstReturns.insert).toHaveBeenCalledTimes(2);
	});
});

describe('taking back a GST filing marked by mistake', () => {
	const filed = [
		{ gstRegistrationId: 'reg_wb', returnType: 'GSTR-1', month: '2026-10', months: [] },
		{ gstRegistrationId: 'reg_wb', returnType: 'GSTR-3B', month: '2026-10', months: [] },
		{ gstRegistrationId: 'reg_wb', returnType: 'GSTR-1', month: '2026-11', months: [] },
	];
	const ask = (returnType: 'GSTR-1' | 'GSTR-3B', month: string) => ({
		gstRegistrationId: 'reg_wb',
		returnType,
		month,
		reason: 'Marked under the wrong month',
	});

	it('is an Administrator’s, the latest first, once, and kept in the edit log', async () => {
		const { service, gstReturns, audit } = build(filed);
		await expect(service.takeBackFiling(ask('GSTR-1', '2026-11'), accountant)).rejects.toMatchObject({
			response: { message: 'gst_filing_administrator_only' },
		});
		// October's GSTR-1 stands under October's GSTR-3B and November's GSTR-1.
		await expect(service.takeBackFiling(ask('GSTR-1', '2026-10'), owner)).rejects.toMatchObject({
			response: { message: 'gst_filing_later_first', issues: [{ params: { month: '2026-11' } }] },
		});
		expect(gstReturns.remove).not.toHaveBeenCalled();

		// Two presses, or two copies of the API, take one filing back once.
		const twice = await Promise.allSettled([
			service.takeBackFiling(ask('GSTR-1', '2026-11'), owner),
			service.takeBackFiling(ask('GSTR-1', '2026-11'), owner),
		]);
		expect(twice.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
		expect(audit.append).toHaveBeenCalledTimes(1);
		expect(audit.append).toHaveBeenCalledWith(
			expect.objectContaining({
				action: 'accounts.gst.filing_taken_back',
				metadata: expect.objectContaining({
					month: '2026-11',
					arn: 'AA1911261234567',
					reason: 'Marked under the wrong month',
				}),
			}),
			{},
		);
		// Then October's GSTR-3B, and its GSTR-1 after it.
		await service.takeBackFiling(ask('GSTR-3B', '2026-10'), owner);
		await service.takeBackFiling(ask('GSTR-1', '2026-10'), owner);
		expect(await gstReturns.list()).toEqual([]);
	});
});
