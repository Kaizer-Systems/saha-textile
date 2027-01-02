import type { PaymentDispute } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { PaymentDisputeModel } from '../src/models/payment-dispute.model';
import { MongoPaymentDisputeRepository } from '../src/repositories/payment-dispute.repository';
import { MongoTransactionManager } from '../src/transaction-manager';

import { hasMongoEnv } from './mongo-test-env';

/**
 * Payment disputes (30 Nov 2026) against a real replica set:
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/payment-dispute.persistence.test.ts
 */
describe.skipIf(!hasMongoEnv())('payment disputes persistence (integration, rs0)', () => {
	const repo = new MongoPaymentDisputeRepository();
	const tx = new MongoTransactionManager();
	const dispute = (patch: Partial<PaymentDispute>): PaymentDispute =>
		({
			id: `pdp_${Math.random().toString(36).slice(2)}`,
			orderId: 'ord_1',
			orderNumber: 'ST-2611-482190',
			paymentId: 'pay_1',
			gateway: 'paypal',
			caseId: 'PP-D-12345',
			kind: 'dispute',
			source: 'staff',
			status: 'open',
			gatewayReason: '',
			openedOn: '2026-11-30',
			currency: 'GBP',
			amount: 100,
			heldINR: 10_300,
			feeINR: 0,
			feeGstINR: 0,
			gstInvoice: false,
			moneyFrom: 'gateway_balance',
			bankLedgerId: null,
			note: '',
			walletHeldINR: 0,
			openVoucherId: 'jv_1',
			close: null,
			recoveries: [],
			writeOff: null,
			locationId: 'loc_1',
			version: 0,
			createdAt: '2026-11-30T10:00:00.000Z',
			createdBy: null,
			confirmedAt: null,
			confirmedBy: null,
			updatedAt: '2026-11-30T10:00:00.000Z',
			...patch,
		}) as PaymentDispute;

	beforeAll(async () => {
		await connectMongo();
		await PaymentDisputeModel.syncIndexes();
		await PaymentDisputeModel.deleteMany({});
	});
	afterAll(async () => {
		await PaymentDisputeModel.deleteMany({});
		await disconnectMongo();
	});

	it('keeps one record per gateway and case, finds it, lists the open ones oldest first, and saves by version', async () => {
		const first = await tx.withTransaction((context) => repo.insert(dispute({}), context));
		await expect(repo.insert(dispute({ orderId: 'ord_2' }))).rejects.toThrow('duplicate_payment_dispute');
		const draft = await repo.insert(
			dispute({ caseId: 'PP-D-67890', status: 'draft', heldINR: null, createdAt: '2026-11-30T11:00:00.000Z' }),
		);
		await repo.insert(dispute({ caseId: 'PP-D-WON', status: 'won', orderId: 'ord_3' }));
		expect((await repo.findByCase('paypal', 'PP-D-12345'))?.id).toBe(first.id);
		expect(await repo.findByCase('paypal', 'nope')).toBeNull();
		expect((await repo.get(draft.id))?.heldINR).toBeNull();
		expect(await repo.get('pdp_none')).toBeNull();
		expect((await repo.listForOrder('ord_1')).map((d) => d.id)).toEqual([first.id, draft.id]);
		expect((await repo.listOpen(10)).map((d) => d.id)).toEqual([first.id, draft.id]);
		// The worklist's drafts only, however many open cases are older (W20).
		expect((await repo.listDrafts(1)).map((d) => d.id)).toEqual([draft.id]);
		const saved = await tx.withTransaction((context) => repo.save({ ...first, status: 'won' }, 0, context));
		expect(saved.version).toBe(1);
		await expect(repo.save({ ...first, status: 'lost' }, 0)).rejects.toThrow('payment_dispute_changed');
		expect((await repo.get(first.id, undefined))?.status).toBe('won');
	});

	it('keeps a discarded draft with who, when and why, out of the worklist’s drafts and the open ones', async () => {
		const discard = {
			at: '2026-12-01T05:00:00.000Z',
			by: 'adm_1',
			reason: 'PayPal closed the case before it took money',
			caseId: 'PP-D-GONE',
			kind: 'dispute' as const,
			currency: 'GBP',
			amount: 100,
			gatewayReason: 'UNAUTHORISED',
		};
		const draft = await repo.insert(
			dispute({ caseId: 'PP-D-GONE', status: 'draft', orderId: 'ord_4', amount: 60, reportedAmount: 100 }),
		);
		await repo.save({ ...draft, status: 'discarded', discards: [discard] }, 0);
		expect(await repo.findByCase('paypal', 'PP-D-GONE')).toMatchObject({
			status: 'discarded',
			reportedAmount: 100,
			discards: [discard],
		});
		const listed = [...(await repo.listDrafts(50)), ...(await repo.listOpen(50))].map(({ id }) => id);
		expect(listed).not.toContain(draft.id);
	});

	it('lists lost cases whose write-off waits for a super admin, the oldest asked first (wallet brief W20)', async () => {
		const close = {
			outcome: 'lost',
			on: '2026-12-18',
			at: '2026-12-18T05:00:00.000Z',
			voucherId: 'jv_close',
			walletINR: 0,
			advanceINR: 0,
			creditNoteINR: 0,
			receivableINR: 5_500,
			differenceINR: 0,
		};
		const asked = (requestedAt: string, approvedAt: string | null) => ({
			amountINR: 3_300,
			reason: 'Unreachable',
			requestedAt,
			requestedBy: 'adm_1',
			approvedAt,
			approvedBy: approvedAt ? 'adm_super' : null,
			on: approvedAt ? '2027-01-07' : null,
			voucherId: approvedAt ? 'jv_9' : null,
		});
		const later = await repo.insert(
			dispute({
				caseId: 'PP-W-2',
				status: 'lost',
				close,
				writeOff: asked('2027-01-06T05:00:00.000Z', null),
			} as never),
		);
		const sooner = await repo.insert(
			dispute({
				caseId: 'PP-W-1',
				status: 'lost',
				close,
				writeOff: asked('2027-01-05T05:00:00.000Z', null),
			} as never),
		);
		await repo.insert(
			dispute({
				caseId: 'PP-W-3',
				status: 'lost',
				close,
				writeOff: asked('2027-01-04T05:00:00.000Z', '2027-01-07T05:00:00.000Z'),
			} as never),
		);
		await repo.insert(dispute({ caseId: 'PP-W-4', status: 'lost', close } as never));
		expect((await repo.listWaitingWriteOffs(10)).map((d) => d.id)).toEqual([sooner.id, later.id]);
		expect(await repo.listWaitingWriteOffs(1)).toHaveLength(1);
	});

	it('lists lost cases that left something owed, the latest closed first (wallet brief W19)', async () => {
		await PaymentDisputeModel.deleteMany({});
		const close = (on: string, receivableINR: number) => ({
			outcome: 'lost',
			on,
			at: `${on}T05:00:00.000Z`,
			voucherId: 'jv_close',
			walletINR: 0,
			advanceINR: 0,
			creditNoteINR: 0,
			receivableINR,
			differenceINR: 0,
		});
		const older = await repo.insert(
			dispute({ caseId: 'PP-L-1', status: 'lost', close: close('2026-12-18', 5_500) } as never),
		);
		const newer = await repo.insert(
			dispute({ caseId: 'PP-L-2', status: 'lost', close: close('2026-12-20', 900) } as never),
		);
		await repo.insert(dispute({ caseId: 'PP-L-3', status: 'lost', close: close('2026-12-21', 0) } as never));
		await repo.insert(dispute({ caseId: 'PP-L-4', status: 'open' }));
		expect((await repo.listLostOwing(10)).map((d) => d.id)).toEqual([newer.id, older.id]);
		expect(await repo.listLostOwing(1)).toHaveLength(1);
	});

	it('passes on any other write error unchanged', async () => {
		await expect(repo.insert(dispute({ id: undefined as never, caseId: 'PP-X' }))).rejects.toThrow();
	});
});
