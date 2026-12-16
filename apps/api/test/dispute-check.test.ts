import { describe, expect, it, vi } from 'vitest';

import { DISPUTE_CHECK_MS, DisputeCheck } from '../src/disputes/dispute-check';
import type { JobDefinition } from '../src/infra/cluster/scheduled-jobs';

/** The hourly check of PayPal's dispute list (30 Nov 2026). */
const NOW = new Date('2026-11-30T10:00:00.000Z');
const detail = (id: string, capture: string | null = 'CAP-1') => ({
	dispute_id: id,
	reason: 'MERCHANDISE_OR_SERVICE_NOT_RECEIVED',
	dispute_amount: { currency_code: 'GBP', value: '100.00' },
	disputed_transactions: capture ? [{ seller_transaction_id: capture }] : [],
});

describe('the dispute check', () => {
	it('drafts each dispute PayPal lists from the last week, marked as found by the check', async () => {
		const since: string[] = [];
		const drafts: unknown[] = [];
		const check = new DisputeCheck(
			{
				paypal: {
					listDisputes: async (from: string) => (
						since.push(from),
						[detail('PP-D-1'), detail('PP-D-2'), detail('PP-D-3', null)]
					),
				},
			} as never,
			{
				draft: async (notice: { caseId: string }) => {
					drafts.push(notice);
					if (notice.caseId === 'PP-D-2') throw new Error('db down');
					return { id: 'pdp_1' };
				},
			} as never,
		);
		expect(await check.check(NOW)).toEqual({ listed: 3, drafted: 1 });
		expect(since).toEqual(['2026-11-23T10:00:00.000Z']);
		expect(drafts[0]).toMatchObject({ caseId: 'PP-D-1', source: 'scheduled' });
		const none = new DisputeCheck(
			{ paypal: { listDisputes: async () => [detail('PP-D-1')] } } as never,
			{
				draft: async () => null,
			} as never,
		);
		expect(await none.check(NOW)).toEqual({ listed: 1, drafted: 0 });
	});

	it('does nothing without PayPal, and says once when PayPal refuses the list', async () => {
		expect(await new DisputeCheck({ paypal: null } as never, {} as never).check(NOW)).toEqual({
			listed: 0,
			drafted: 0,
		});
		const refused = new DisputeCheck(
			{
				paypal: { listDisputes: async () => Promise.reject(new Error('PayPal refused the call (403)')) },
			} as never,
			{} as never,
		);
		const warn = vi.spyOn((refused as unknown as { logger: { warn: () => void } }).logger, 'warn');
		expect(await refused.check(NOW)).toBeNull();
		expect(await refused.check(NOW)).toBeNull();
		expect(warn).toHaveBeenCalledTimes(1);
	});

	it('registers its hourly check under the paypal-disputes lease and says what PayPal listed', async () => {
		const jobs = { register: vi.fn() };
		const check = new DisputeCheck({ paypal: null } as never, {} as never, jobs as never);
		check.onModuleInit();
		const job = jobs.register.mock.calls[0]?.[0] as JobDefinition;
		expect(job).toMatchObject({ name: 'paypal-disputes', every: DISPUTE_CHECK_MS });
		await expect(job.run({} as never)).resolves.toBe('PayPal listed 0; 0 drafted');
		vi.spyOn(check, 'check').mockResolvedValueOnce(null);
		await expect(job.run({} as never)).resolves.toBe("PayPal's dispute list is not available");
		new DisputeCheck({ paypal: null } as never, {} as never).onModuleInit();
	});
});
