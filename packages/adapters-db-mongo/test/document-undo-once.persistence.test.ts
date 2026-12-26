import type { DocumentUndone, FeeInvoice, TdsChallan, TdsDeduction } from '@saha-textile/contracts';
import type { StatutoryFilingRecord, StatutoryPaymentRecord } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { expectOneWinner } from '../../../scripts/test-support/race.mjs';
import { connectMongo, disconnectMongo } from '../src/connection';
import { FeeInvoiceModel, StatutoryFilingModel, StatutoryPaymentModel } from '../src/models/bank.model';
import { TdsChallanModel, TdsDeductionModel } from '../src/models/cash.model';
import { MongoStatutoryFilingRepository } from '../src/repositories/payroll.repository';
import { MongoSettlementRepository } from '../src/repositories/settlement.repository';
import { MongoTdsRepository } from '../src/repositories/tds.repository';

import { hasMongoEnv, runPrefix } from './mongo-test-env';

/**
 * A document's own undo, exactly once with two people or two copies of the API at the same moment (audit NB-01):
 *  - a TDS challan takes its undone mark once, and the deductions it paid are freed;
 *  - a fee invoice's match is undone once, by the run it was matched on;
 *  - a statutory payment leaves the payments that count once; the filing it made goes back with it, and one marked
 *    filed by hand stays.
 * On a test database only:
 *   node scripts/secrets/test-login.mjs run saha_textile_s10_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/document-undo-once.persistence.test.ts
 */
describe.skipIf(!hasMongoEnv())('a document’s own undo, exactly once (integration, rs0)', () => {
	const scope = runPrefix('s10b');
	const at = '2026-12-24T06:00:00.000Z';
	const mark = (index: number): DocumentUndone => ({
		on: '2026-12-24',
		reason: `recorded wrongly (${index})`,
		at: `2026-12-24T06:00:0${index}.000Z`,
		by: `adm_${index}`,
		voucherId: null,
	});
	/** A month no other run uses, so the payments and filings read back are this run's. */
	const period = `${3000 + Math.floor(Math.random() * 6000)}-04`;

	beforeAll(async () => {
		await connectMongo();
	});
	afterAll(async () => {
		await TdsChallanModel.deleteMany({ _id: { $regex: `^${scope}` } });
		await TdsDeductionModel.deleteMany({ _id: { $regex: `^${scope}` } });
		await FeeInvoiceModel.deleteMany({ _id: { $regex: `^${scope}` } });
		await StatutoryPaymentModel.deleteMany({ period });
		await StatutoryFilingModel.deleteMany({ period });
		await disconnectMongo();
	});

	it('a TDS challan is undone once: one mark stands, and the deductions it paid are free again', async () => {
		const store = new MongoTdsRepository();
		const challan: TdsChallan = {
			id: `${scope}challan`,
			month: '2026-11',
			code: '194C',
			amountINR: 1500,
			paidOn: '2026-12-07',
			cin: '0510308071220261234',
			paidFromLedgerId: 'led_bank',
			voucherId: 'jv_challan',
			createdAt: at,
			createdBy: null,
			undone: null,
		};
		const deduction: TdsDeduction = {
			id: `${scope}deduction`,
			date: '2026-11-18',
			supplierId: 'sup_1',
			partyName: 'A contractor',
			partyPan: 'ABCPK1234F',
			key: 'contractor',
			code: '194C',
			name: 'Payments to contractors',
			baseINR: 150000,
			ratePercent: 1,
			amountINR: 1500,
			noPan: false,
			source: { type: 'expenseBillPayment', id: `${scope}payment`, number: 'PV/26-27/000001' },
			challanId: null,
			reversed: false,
			createdAt: at,
			createdBy: null,
		};
		await store.insertChallan(challan);
		await store.insertDeduction(deduction);
		await store.tieChallan([deduction.id], challan.id);
		const { winner } = await expectOneWinner(2, (index: number) => store.undoChallan(challan.id, mark(index)));
		const stored = (await store.challans()).find((c) => c.id === challan.id) as TdsChallan;
		expect(stored.undone).toEqual((winner.value as TdsChallan).undone);
		expect((await store.forSource('expenseBillPayment', `${scope}payment`))?.challanId).toBeNull();
		// A third undo, later, finds nothing to claim and changes nothing.
		expect(await store.undoChallan(challan.id, mark(9))).toBeNull();
		expect((await store.challans()).find((c) => c.id === challan.id)?.undone).toEqual(stored.undone);
	});

	it('a fee invoice’s match is undone once, by the run it was matched on', async () => {
		const store = new MongoSettlementRepository();
		const matched: FeeInvoice = {
			id: `${scope}fee`,
			methodRowId: 'pm_gateway',
			month: '2026-11',
			number: 'FEE/1126',
			date: '2026-11-30',
			lines: [{ what: 'Gateway charges', how: 'keptFromPayouts', taxableINR: 1000, gstINR: 180 }],
			provider: 'A gateway',
			supplierId: 'sup_gateway',
			supplierName: 'A gateway',
			supplierGstin: null,
			interState: true,
			status: 'matched',
			booked: { chargesPaise: 99000, gstPaise: 17820, payouts: 4 },
			adjustmentVoucherId: 'jv_adjustment',
			bankVoucherId: null,
			expenseBillId: null,
			createdAt: at,
			createdBy: null,
			matchedAt: at,
		};
		await FeeInvoiceModel.create([{ ...matched, _id: matched.id, id: undefined }]);
		const saved = (index: number): FeeInvoice => ({
			...matched,
			status: 'saved',
			adjustmentVoucherId: null,
			matchedAt: null,
			matchRun: 1,
			matchesUndone: [mark(index)],
		});
		const { winner } = await expectOneWinner(2, async (index: number) =>
			(await store.unmatchFeeInvoice(saved(index), 0)) ? index + 1 : 0,
		);
		const stored = (await store.feeInvoice(matched.id)) as FeeInvoice;
		expect([stored.status, stored.matchRun, stored.adjustmentVoucherId]).toEqual(['saved', 1, null]);
		expect(stored.matchesUndone).toEqual([mark((winner.value as number) - 1)]);
		// The old run can't be undone again, nor can an invoice that is no longer matched.
		expect(await store.unmatchFeeInvoice(saved(9), 0)).toBe(false);
		expect(await store.unmatchFeeInvoice({ ...saved(9), matchRun: 2 }, 1)).toBe(false);
	});

	it('a statutory payment is undone once; the filing it made goes back with it, one made by hand stays', async () => {
		const store = new MongoStatutoryFilingRepository();
		const payment = (kind: 'pf' | 'esi', reference: string): StatutoryPaymentRecord => ({
			kind,
			period,
			stateCode: null,
			paidOn: '2026-12-12',
			reference,
			amountPaise: 360000,
			interestPaise: 0,
			damagesPaise: 0,
			paidFromLedgerId: 'led_bank',
			voucherId: `jv_${reference}`,
			paidBy: null,
			paidAt: at,
		});
		const filing = (kind: 'pf' | 'esi', reference: string, filedAt: string): StatutoryFilingRecord => ({
			kind,
			period,
			stateCode: null,
			filedOn: '2026-12-12',
			reference,
			filedBy: null,
			filedAt,
		});
		// PF: paying it filed it (same reference, same moment). ESI: marked filed by hand a day before its payment.
		await store.insertPayment(payment('pf', 'TRRN-1'));
		await store.insert(filing('pf', 'TRRN-1', at));
		await store.insertPayment(payment('esi', 'ESIC-1'));
		await store.insert(filing('esi', 'ESIC-FILED', '2026-12-11T06:00:00.000Z'));
		await expectOneWinner(2, async (index: number) =>
			(await store.undoPayment(payment('pf', 'TRRN-1'), mark(index))) ? index + 1 : 0,
		);
		expect(await store.undoPayment(payment('esi', 'ESIC-1'), mark(3))).toBe(true);
		const mine = (rows: readonly { period: string; kind: string }[]) =>
			rows.filter((row) => row.period === period).map((row) => row.kind);
		// Neither payment counts any more; PF's filing went back with its payment, ESI's own filing stays.
		expect(mine(await store.payments())).toEqual([]);
		expect(mine(await store.list())).toEqual(['esi']);
		// Each undone payment is kept once, with its mark; the same challan can be recorded again.
		expect(await StatutoryPaymentModel.countDocuments({ period, undone: { $exists: true } })).toBe(2);
		await store.insertPayment(payment('pf', 'TRRN-1'));
		expect(mine(await store.payments())).toEqual(['pf']);
		expect(await store.undoPayment(payment('esi', 'ESIC-1'), mark(4))).toBe(false);
	});
});
