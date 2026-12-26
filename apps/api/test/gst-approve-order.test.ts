import type { GstReturnDraft } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { GstReturnsService } from '../src/gst/gst-returns.service';

/**
 * Audit 2 C-18: a GSTIN's returns are approved in period order — never while an earlier period of the same return is
 * neither approved nor marked filed, counted from the month the books start. Drafts can always be prepared and checked.
 */

const ca = { userId: 'adm_ca', permissions: ['accounts.post', 'gst_return.approve'] } as never;
const REGISTRATION = {
	id: 'reg_wb',
	gstin: '19DBYPS6736R1ZZ',
	stateCode: '19',
	terms: [{ from: '2026-04-01', kind: 'regular', scheme: 'monthly' }],
};
const draft = (month: string, status: GstReturnDraft['status'], returnType = 'GSTR-3B') =>
	({
		id: `g_${returnType}_${month}`,
		gstRegistrationId: 'reg_wb',
		gstin: REGISTRATION.gstin,
		returnType,
		month,
		status,
		summary: [],
		problems: [],
		portal: {},
		version: 0,
	}) as unknown as GstReturnDraft;

function build(drafts: GstReturnDraft[], filings: unknown[] = [], booksStartOn: string | null = '2026-04-01') {
	const store = new Map(drafts.map((d) => [d.id, d]));
	const service = new GstReturnsService(
		{
			get: async (id: string) => store.get(id) ?? null,
			listForRegistration: async () => [...store.values()],
			save: async (next: GstReturnDraft) => next,
		} as never,
		{ list: async () => filings } as never,
		{
			getRegistration: async () => REGISTRATION,
			getProfile: async () => (booksStartOn ? { booksStartOn } : null),
		} as never,
		{} as never,
		{} as never,
		{} as never,
		{} as never,
		{ findById: async () => ({ displayName: 'CA' }) } as never,
		{} as never,
		{} as never,
		{} as never,
		{} as never,
	);
	// Copy check 6: Approve works the return out again; here the books are as each draft was prepared from.
	return Object.assign(service, {
		work: async () => ({ summary: [], problems: [], portal: {}, setOff: null, inward6a: null, isdShares: null }),
	});
}
const approve = (service: GstReturnsService, month: string) =>
	service.step(`g_GSTR-3B_${month}`, { to: 'approved', version: 0 }, ca);

describe('approving GST returns in period order (audit 2 C-18)', () => {
	it('refuses a month while an earlier month of the same return is neither approved nor filed', async () => {
		const service = build([
			draft('2026-04', 'checked'),
			draft('2026-05', 'checked'),
			draft('2026-04', 'approved', 'GSTR-1'),
		]);
		await expect(approve(service, '2026-05')).rejects.toMatchObject({
			response: { message: 'gst_earlier_period_unapproved:2026-04' },
		});
		expect((await approve(service, '2026-04')).status).toBe('approved');
	});

	it('approves once every earlier month is approved or marked filed', async () => {
		const filed = { gstRegistrationId: 'reg_wb', returnType: 'GSTR-3B', month: '2026-04', months: [] };
		expect((await approve(build([draft('2026-05', 'checked')], [filed]), '2026-05')).status).toBe('approved');
		const approved = build([draft('2026-04', 'approved'), draft('2026-05', 'checked')]);
		expect((await approve(approved, '2026-05')).status).toBe('approved');
		// Another GSTIN's filing never counts; with no books start, the GSTIN's first filing starts the count.
		const other = { ...filed, gstRegistrationId: 'reg_tr' };
		await expect(approve(build([draft('2026-05', 'checked')], [other]), '2026-05')).rejects.toMatchObject({
			response: { message: 'gst_earlier_period_unapproved:2026-04' },
		});
		await expect(approve(build([draft('2026-06', 'checked')], [filed], null), '2026-06')).rejects.toMatchObject({
			response: { message: 'gst_earlier_period_unapproved:2026-05' },
		});
	});
});
