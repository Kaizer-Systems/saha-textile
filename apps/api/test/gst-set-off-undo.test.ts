import { ConflictException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { GstReturnDraft } from '@saha-textile/contracts';
import { setOff, type TaxHeads } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { PERMISSIONS_KEY } from '../src/auth/session.guard';
import { GstSetOffController } from '../src/gst/gst-set-off.controller';
import { GstSetOffService } from '../src/gst/gst-set-off.service';
import { dayChecks } from './day-checks';

/**
 * A return's postings undone (NB-01): every entry the return posted is turned round together, the draft loses its
 * vouchers and moves to its next run, and the return can be posted again under new keys. Never once it is filed,
 * never while a later return used the deposit, and never while the bank line is matched.
 */

const at = '2026-12-20T06:00:00.000Z';
const now = new Date(at);
const refusal = (code: string) => ({ response: { message: code } });
const heads = (igst: number, cgst: number, sgst: number): TaxHeads => ({ igst, cgst, sgst });
const NONE = heads(0, 0, 0);
const ca = { userId: 'adm_ca', permissions: ['accounts.post', 'accounts.lock'] } as never;
const reason = 'The bank account was the wrong one';
const write = (over: Record<string, unknown> = {}) => ({ on: null, reason, version: 4, ...over }) as never;

/** A GSTR-3B posted once: its set-off journal and its challan's payment, not marked filed. */
const draft = (over: Partial<GstReturnDraft> = {}) =>
	({
		id: 'gsr_3b',
		gstRegistrationId: 'reg_wb',
		gstin: '19DBYPS6736R1ZZ',
		returnType: 'GSTR-3B',
		month: '2026-11',
		status: 'approved',
		setOff: { ...setOff(heads(0, 2_500, 2_500), heads(0, 900, 900)), reverseChargeCash: NONE },
		setOffVoucherId: 'jv_1',
		challanVoucherId: 'jv_2',
		challan: { number: 'CPIN26120001', paidOn: '2026-12-18', bankAccountId: 'bank_1', amountPaise: 3_200 },
		version: 4,
		...over,
	}) as GstReturnDraft;

interface Options {
	draft?: GstReturnDraft;
	hold?: string | null;
	/** The quarter's GSTR-3B, for a PMT-06 deposit. */
	quarter?: Partial<GstReturnDraft> | null;
	/** What turning the entries round answers; null when none of them stands any more. */
	reversal?: { id: string } | null;
	saveFails?: unknown;
}

function build(options: Options = {}) {
	let current = options.draft ?? draft();
	const ledger = {
		post: vi.fn(async (_request: { idempotencyKey: string }) => ({ id: 'jv_new', number: 'JV/26-27/000009' })),
		ensureRoleLedger: vi.fn(async (role: string) => `led_${role}`),
		undoHold: vi.fn(async (_keys: string[], _on: string, _today: string) => options.hold ?? null),
		undoByKeys: vi.fn(async (..._args: unknown[]) =>
			options.reversal === undefined ? { id: 'jv_undo' } : options.reversal,
		),
	};
	const drafts = {
		save: vi.fn(async (next: GstReturnDraft, expected: number, _context: unknown) => {
			if (options.saveFails !== undefined) throw options.saveFails;
			current = { ...next, version: expected + 1 };
			return current;
		}),
		find: vi.fn(async (_registration: string, _type: string, _month: string) => options.quarter ?? null),
	};
	const service = new GstSetOffService(
		{ get: async () => current } as never,
		drafts as never,
		{ get: async () => ({ id: 'bank_1', ledgerId: 'led_hdfc' }) } as never,
		{
			under: async () => ({
				all: [{ id: 'loc_bar', active: true, warehouse: true, createdAt: '2026-01-01' }],
				home: null,
				here: new Set(['loc_bar']),
			}),
		} as never,
		{ withTransaction: async <T>(work: (context: unknown) => Promise<T>) => work({ session: 'tx' }) } as never,
		ledger as never,
		dayChecks({ now: at }),
	);
	return { service, ledger, drafts };
}

describe('undoing what a return posted (NB-01)', () => {
	it('turns every entry of the return round together, on the day given, and clears the draft for its next run', async () => {
		const { service, ledger, drafts } = build();
		const saved = await service.undo('gsr_3b', write({ on: '2026-12-19' }), ca, now);
		const keys = ['compositionTax:gsr_3b', 'gstSetOff:gsr_3b', 'gstChallan:gsr_3b', 'isdDistribution:gsr_3b'];
		expect(ledger.undoHold).toHaveBeenCalledWith(keys, '2026-12-19', '2026-12-20');
		expect(ledger.undoByKeys).toHaveBeenCalledExactlyOnceWith(
			keys,
			{ on: '2026-12-19', reason },
			{ session: 'tx' },
			'adm_ca',
			true,
		);
		// The draft is saved in the step that turns the entries round.
		expect(drafts.save.mock.calls[0]?.slice(1)).toEqual([4, { session: 'tx' }]);
		expect(saved).toMatchObject({
			setOffVoucherId: null,
			challanVoucherId: null,
			expenseVoucherId: null,
			distributionVoucherId: null,
			challan: null,
			postingRun: 1,
			postingsUndone: [{ on: '2026-12-19', reason, at, by: 'adm_ca', voucherId: 'jv_undo' }],
			version: 5,
		});
	});

	it('is posted again under new keys, and undone again beside the first time', async () => {
		const { service, ledger } = build();
		await service.undo('gsr_3b', write(), ca, now);
		await service.post(
			'gsr_3b',
			{ bankAccountId: 'bank_1', paidOn: '2026-12-20', challan: 'CPIN26120002', version: 5 } as never,
			ca,
		);
		expect(ledger.post.mock.calls.map(([request]) => request.idempotencyKey)).toEqual([
			'gstSetOff:gsr_3b:1',
			'gstChallan:gsr_3b:1',
		]);
		const again = await service.undo('gsr_3b', write({ version: 6 }), ca, now);
		expect(ledger.undoByKeys.mock.calls[1]?.[0]).toContain('gstChallan:gsr_3b:1');
		expect(again.postingRun).toBe(2);
		expect(again.postingsUndone).toHaveLength(2);
	});

	it('is dated today when no day is given, by nobody signed in, and stands when nothing was left to turn round', async () => {
		const { service, ledger } = build({ reversal: null });
		const saved = await service.undo('gsr_3b', write(), undefined, now);
		expect(ledger.undoByKeys.mock.calls[0]?.slice(1)).toEqual([
			{ on: '2026-12-20', reason },
			{ session: 'tx' },
			null,
			false,
		]);
		expect(saved.postingsUndone).toEqual([{ on: '2026-12-20', reason, at, by: null, voucherId: null }]);
	});

	it('undoes a composition tax or a distribution on its own', async () => {
		for (const over of [
			{ setOffVoucherId: null, challanVoucherId: null, expenseVoucherId: 'jv_3' },
			{ setOffVoucherId: null, challanVoucherId: null, distributionVoucherId: 'jv_4' },
		]) {
			const { service } = build({ draft: draft(over) });
			expect(await service.undo('gsr_3b', write(), ca, now)).toMatchObject({
				expenseVoucherId: null,
				distributionVoucherId: null,
			});
		}
	});
});

describe('what stops the undo (NB-01)', () => {
	const refusedWith = async (code: string, options: Options, over: Record<string, unknown> = {}) => {
		const { service, ledger, drafts } = build(options);
		const error = await service.undo('gsr_3b', write(over), ca, now).catch((thrown: unknown) => thrown);
		expect(error).toMatchObject(refusal(code));
		expect(ledger.undoByKeys).not.toHaveBeenCalled();
		expect(drafts.save).not.toHaveBeenCalled();
		return error;
	};

	it('needs something posted, a return not marked filed, at the version read', async () => {
		await refusedWith('gst_postings_none', { draft: draft({ setOffVoucherId: null, challanVoucherId: null }) });
		await refusedWith('gst_postings_filed', { draft: draft({ status: 'filed' }) });
		expect(await refusedWith('gst_draft_changed', {}, { version: 3 })).toBeInstanceOf(ConflictException);
	});

	it('keeps a deposit the quarter’s GSTR-3B has set off or paid with, and a bank line that is matched', async () => {
		const deposit = draft({ returnType: 'PMT-06', month: '2026-10', setOffVoucherId: null });
		await refusedWith('gst_deposit_used', { draft: deposit, quarter: { setOffVoucherId: 'jv_8' } });
		await refusedWith('gst_deposit_used', { draft: deposit, quarter: { challanVoucherId: 'jv_9' } });
		await refusedWith('undo_bank_matched', { hold: 'undo_bank_matched' });
		// The quarter's return is not posted yet, or not even prepared: the deposit may go.
		for (const quarter of [{ setOffVoucherId: null, challanVoucherId: null }, null]) {
			const free = build({ draft: deposit, quarter });
			await free.service.undo('gsr_3b', write(), ca, now);
			expect(free.drafts.find).toHaveBeenCalledWith('reg_wb', 'GSTR-3B', '2026-12');
			expect(free.ledger.undoByKeys).toHaveBeenCalledOnce();
		}
	});

	it('answers someone saving the return first as a conflict, and passes on any other failure', async () => {
		const undo = (saveFails: unknown) => build({ saveFails }).service.undo('gsr_3b', write(), ca, now);
		const raced = await undo(new Error('gst_draft_changed')).catch((thrown: unknown) => thrown);
		expect(raced).toBeInstanceOf(ConflictException);
		expect(raced).toMatchObject(refusal('gst_draft_changed'));
		const down = new Error('disk full');
		await expect(undo(down)).rejects.toBe(down);
		await expect(undo('odd')).rejects.toBe('odd');
	});

	it('is a route of its own with accounts.post', () => {
		const service = { undo: vi.fn((...args: unknown[]) => ['undo', ...args]) };
		const controller = new GstSetOffController(service as never);
		const body = write();
		expect(controller.undo('gsr_3b', body, ca)).toEqual(['undo', 'gsr_3b', body, ca]);
		expect(new Reflector().get(PERMISSIONS_KEY, GstSetOffController.prototype.undo)).toEqual(['accounts.post']);
	});
});
