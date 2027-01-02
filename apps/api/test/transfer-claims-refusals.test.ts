import { StockTransfer, TransferClaimPaidWrite, TransferClaimReasonWrite } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { TransferClaimsService } from '../src/transfers/transfer-claims.service';
import { cashPaymentsOver, person } from './cash-box-people';
import { cashChart } from './cash-memory';
import { dateRulesOver, refusedDay } from './date-rules-memory';

/**
 * The claim on the carrier: who may act on it, what is refused before anything is posted, and what each step keeps.
 * The books' side, with a real database, is in transfer-claims-replica-set.test.ts.
 */

const NOW = new Date('2026-11-24T06:00:00.000Z');
const owner = { userId: 'adm_owner', permissions: ['accounts.lock'] } as never;

/** Four sarees at ₹1,000 sent within one GSTIN, two of them lost on the way and claimed from the carrier. */
const lost = (over: Record<string, unknown> = {}) =>
	StockTransfer.parse({
		id: 'tr_1',
		number: 'TR/26-27/000001',
		status: 'received_short',
		fromLocationId: 'loc_bar',
		toLocationId: 'loc_sl',
		lines: [
			{
				lineId: 'l1',
				variantId: 'v_kan',
				productId: 'p_kan',
				sku: 'KAN-PB',
				title: 'Kanchipuram Saree',
				quantity: 4,
				packed: 4,
				arrived: 2,
				damaged: 0,
				drawn: [{ layerId: 'L1', quantity: 4, unitCostINR: 1_000, receivedAt: '2026-09-01T00:00:00.000Z' }],
				valueINR: 4_000,
			},
		],
		valueINR: 4_000,
		short: 'carrier_claim',
		shortValueINR: 2_000,
		timeline: [{ status: 'received_short', at: '2026-11-20T06:00:00.000Z', by: 'adm_meera' }],
		version: 5,
		createdAt: '2026-11-18T06:00:00.000Z',
		updatedAt: '2026-11-20T06:00:00.000Z',
		...over,
	});

function setup(
	options: {
		transfer?: StockTransfer;
		reach?: string[];
		noVoucher?: boolean;
		nobody?: boolean;
		/** The location whose cash box `led_cash` is. */
		box?: string;
		by?: ReturnType<typeof person>;
	} = {},
) {
	const principal = options.nobody ? undefined : (options.by ?? owner);
	const first = options.transfer ?? lost();
	const store = new Map([[first.id, first]]);
	const posted: Record<string, unknown>[] = [];
	const undone: unknown[][] = [];
	const audit: Record<string, unknown>[] = [];
	const inCash: { cashINR: number }[] = [];
	const undoHold = vi.fn(async (): Promise<string | null> => null);
	const chart = cashChart();
	chart.ledgers.push({ ...(chart.ledgers[0] as (typeof chart.ledgers)[number]), id: 'led_cash', groupId: 'g_cash' });
	const service = new TransferClaimsService(
		{
			get: async (id: string) => store.get(id) ?? null,
			save: async (transfer: StockTransfer, version: number) => {
				const next = { ...transfer, version: version + 1 };
				store.set(next.id, next);
				return next;
			},
		} as never,
		{ withTransaction: (work: (context: object) => Promise<unknown>) => work({}) } as never,
		{ append: async (entry: Record<string, unknown>) => void audit.push(entry) } as never,
		{
			chart: async () => chart,
			post: async (request: Record<string, unknown>, _context: unknown, by: string | null) => {
				posted.push({ ...request, by });
				return { id: `jv_${posted.length}`, number: `RV/26-27/00000${posted.length}` };
			},
			undoHold,
			undoByKeys: async (...args: unknown[]) => {
				undone.push(args);
				return options.noVoucher ? null : { id: 'jv_undo', number: 'JV/26-27/000009' };
			},
		} as never,
		{ scope: async () => ({ all: !options.reach, ids: options.reach ?? [] }) } as never,
		{ refuseOver: async (received: { cashINR: number }) => void inCash.push(received) } as never,
		dateRulesOver(),
		cashPaymentsOver(async () => (options.box ? [{ ledgerId: 'led_cash', locationId: options.box }] : [])),
	);
	const paid = (over: Record<string, unknown> = {}, id = first.id) =>
		service.paid(
			id,
			TransferClaimPaidWrite.parse({
				amountINR: 800,
				receivedOn: '2026-11-22',
				ledgerId: 'led_hdfc',
				reference: 'UTR 5521',
				version: store.get(id)?.version ?? 0,
				...over,
			}),
			principal,
			NOW,
		);
	const why = () =>
		TransferClaimReasonWrite.parse({ reason: 'The carrier refused the rest', version: now().version });
	const now = () => store.get(first.id) as StockTransfer;
	const writeOff = () => service.writeOff(first.id, why(), principal, NOW);
	const undo = (entryId: string) => service.undo(first.id, entryId, why(), principal, NOW);
	return { paid, writeOff, undo, now, posted, undone, audit, inCash, undoHold };
}

const refused = (code: string, status = 400) => ({ status, response: { message: code } });

describe('a claim on the carrier: what is refused before anything is posted', () => {
	it('is for someone who works where the pieces were awaited, on a transfer as it stands now', async () => {
		const s = setup({ reach: ['loc_bar'] });
		await expect(s.paid()).rejects.toMatchObject(refused('location_out_of_scope', 403));
		await expect(s.writeOff()).rejects.toMatchObject(refused('location_out_of_scope', 403));
		expect((await setup({ reach: ['loc_sl'] }).paid()).claimEntries).toHaveLength(1);
		const all = setup();
		await expect(all.paid({}, 'tr_none')).rejects.toMatchObject(refused('transfer_not_found', 404));
		await expect(all.paid({ version: 4 })).rejects.toMatchObject(refused('transfer_changed', 409));
		expect([...s.posted, ...all.posted]).toEqual([]);
	});

	it('goes into a cash box only at a location the person works at, and into a bank by anybody (R4-18)', async () => {
		const at = (by: ReturnType<typeof person>) => setup({ box: 'loc_bar', by });
		const elsewhere = at(person('adm_gar'));
		await expect(elsewhere.paid({ ledgerId: 'led_cash' })).rejects.toMatchObject({
			status: 403,
			response: { issues: [{ code: 'location_out_of_scope', params: { cashBox: 1 } }] },
		});
		expect([elsewhere.posted, elsewhere.inCash, elsewhere.now().claimEntries]).toEqual([[], [], []]);
		expect((await elsewhere.paid()).claimEntries).toHaveLength(1);
		for (const by of [person('adm_bar'), person('adm_owner', true)])
			expect((await at(by).paid({ ledgerId: 'led_cash' })).claimEntries).toMatchObject([
				{ ledgerId: 'led_cash' },
			]);
	});

	it('takes money into a bank or cash ledger only, more than nothing, and never more than is open', async () => {
		const s = setup();
		await expect(s.paid({ amountINR: 0.001 })).rejects.toMatchObject(refused('transfer_claim_amount'));
		for (const ledgerId of ['led_debtors', 'led_gone'])
			await expect(s.paid({ ledgerId })).rejects.toMatchObject(refused('transfer_claim_needs_cash_or_bank'));
		await expect(s.paid({ amountINR: 2_000.01 })).rejects.toMatchObject(refused('transfer_claim_too_much'));
		// From the day the pieces were found missing up to today.
		for (const [receivedOn, code] of [
			['2026-11-19', 'date_before_event'],
			['2026-11-25', 'date_after_today'],
		] as const)
			expect(await refusedDay(s.paid({ receivedOn }))).toMatchObject({ code, sent: receivedOn });
		expect(s.posted).toEqual([]);
	});

	it('is nothing to pay, write off or undo where no claim was made', async () => {
		const s = setup({ transfer: lost({ short: 'transit_loss' }) });
		await expect(s.paid()).rejects.toMatchObject(refused('transfer_claim_none'));
		await expect(s.writeOff()).rejects.toMatchObject(refused('transfer_claim_none'));
		await expect(s.undo('claim_5')).rejects.toMatchObject(refused('transfer_claim_entry_unknown'));
		expect([s.posted, s.undone, s.audit]).toEqual([[], [], []]);
	});

	it('undoes nothing the books hold, and says why', async () => {
		const s = setup();
		await s.paid();
		s.undoHold.mockResolvedValueOnce('voucher_reconciled');
		await expect(s.undo('claim_5')).rejects.toMatchObject(refused('voucher_reconciled'));
		expect(s.now().claimEntries[0]?.undone).toBeNull();
	});
});

describe('a claim on the carrier: what each step keeps', () => {
	it('keeps who did it, or nobody for a step the system takes', async () => {
		for (const by of ['adm_owner', null]) {
			const s = setup({ nobody: !by });
			const paid = await s.paid();
			expect(paid.claimEntries[0]).toMatchObject({ kind: 'paid', amountINR: 800, by, voucherId: 'jv_1' });
			const off = await s.writeOff();
			expect(off.claimEntries[1]).toMatchObject({ kind: 'written_off', amountINR: 1_200, by, ledgerId: null });
			const undone = await s.undo('claim_6');
			expect(undone.claimEntries[1]?.undone).toMatchObject({ by, on: '2026-11-24', voucherId: 'jv_undo' });
			expect(undone.voucherIds).toEqual(['jv_1', 'jv_2', 'jv_undo']);
			expect(s.posted.map((voucher) => voucher['by'])).toEqual([by, by]);
			// Only someone who may post into a closed month does.
			expect(s.posted.map((voucher) => voucher['mayPostWhenClosed'])).toEqual([!!by, !!by]);
			expect(s.undone[0]?.slice(3)).toEqual([by, !!by]);
			expect(s.audit.map((entry) => [entry['action'], entry['actorUserId']])).toEqual([
				['transfer.claim_paid', by],
				['transfer.claim_written_off', by],
				['transfer.claim_written_off_undone', by],
			]);
			// Pressed again, it is undone already.
			await expect(s.undo('claim_6')).rejects.toMatchObject(refused('transfer_claim_entry_undone', 409));
		}
	});

	it('is undone without a voucher when the step had posted none', async () => {
		const s = setup({ noVoucher: true });
		await s.paid();
		const undone = await s.undo('claim_5');
		expect(undone.claimEntries[0]?.undone).toMatchObject({ voucherId: null, voucherNumber: null });
		expect(undone.voucherIds).toEqual(['jv_1']);
	});

	it('counts for the limit on cash only what this carrier paid in cash and stands (A-65)', async () => {
		const s = setup();
		await s.paid({ amountINR: 300 });
		expect(s.inCash).toEqual([]);
		await s.paid({ amountINR: 200, ledgerId: 'led_cash' });
		await s.paid({ amountINR: 100, ledgerId: 'led_cash' });
		await s.undo('claim_7');
		await s.paid({ amountINR: 50, ledgerId: 'led_cash' });
		expect(s.inCash.map((received) => received.cashINR)).toEqual([200, 300, 250]);
		expect(s.inCash[0]).toMatchObject({ day: '2026-11-22' });
	});
});
