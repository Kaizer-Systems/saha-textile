import { JournalVoucher, PayrollAdvance } from '@saha-textile/contracts';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { listAdvancesOffTheirEntries } from '../src/migrations/staff-advances-off-their-entries';
import { PayrollAdvanceModel } from '../src/models/bank.model';
import { JournalLineModel, JournalVoucherModel, LedgerModel } from '../src/models/ledger.model';
import { MongoGeneralLedgerRepository } from '../src/repositories/ledger.repository';
import { MongoPayrollAdvanceRepository } from '../src/repositories/payroll.repository';

import { hasMongoEnv, insertRaw, runPrefix } from './mongo-test-env';

/** Release step 0139: staff advances whose entry was reversed or edited on the voucher page are named, never changed. */
describe.skipIf(!hasMongoEnv())('staff advances off their entries (integration, rs0)', () => {
	const scope = runPrefix('adv_off');
	const at = '2099-12-01T06:00:00.000Z';
	const books = new MongoGeneralLedgerRepository();
	const advances = new MongoPayrollAdvanceRepository();
	const wipe = () =>
		Promise.all(
			[PayrollAdvanceModel, LedgerModel, JournalVoucherModel, JournalLineModel].map((model) =>
				model.deleteMany({ _id: { $regex: scope } } as never),
			),
		);

	const entry = (id: string, paise: number, over: Partial<JournalVoucher> = {}) =>
		books.insertVoucher(
			JournalVoucher.parse({
				id: `${scope}jv_${id}`,
				number: `PMT/2099-00/${id}`,
				kind: 'payment',
				date: '2099-12-01',
				source: { type: 'payrollAdvance', id: `${scope}${id}`, number: null },
				idempotencyKey: `${scope}${id}:${over.id ?? 'first'}`,
				lines: [
					{ ledgerId: `${scope}owed`, locationId: `${scope}bar`, debitPaise: paise, creditPaise: 0 },
					{ ledgerId: `${scope}hdfc`, locationId: `${scope}bar`, debitPaise: 0, creditPaise: paise },
				],
				totalPaise: paise,
				createdAt: at,
				...over,
			}),
		);
	const give = (id: string, paise: number, over: Partial<PayrollAdvance> = {}) =>
		advances.insert(
			PayrollAdvance.parse({
				id: `${scope}${id}`,
				employeeId: `${scope}asha`,
				givenOn: '2099-12-01',
				amountPaise: paise,
				ledgerId: `${scope}hdfc`,
				voucherId: `${scope}jv_${id}`,
				note: 'For Asha Das',
				createdBy: null,
				createdAt: at,
				...over,
			}),
		);

	beforeEach(async () => {
		await connectMongo();
		await wipe();
		for (const [id, name, roles] of [
			['owed', 'Staff advances', ['staff_advance']],
			['hdfc', 'HDFC current', []],
		] as const)
			await insertRaw(LedgerModel, {
				_id: `${scope}${id}`,
				systemKey: null,
				roles,
				name,
				groupId: `${scope}group`,
				nature: 'asset',
				active: true,
				createdAt: at,
				updatedAt: at,
			});
	});
	afterAll(async () => {
		await wipe();
		await disconnectMongo();
	});

	it('says nothing is wrong when each stands as its entry says, was undone, came from a shortage, or has no entry', async () => {
		await entry('right', 1_200_000);
		await give('right', 1_200_000);
		await entry('undone', 500_000, { reversedById: `${scope}jv_back` });
		await give('undone', 500_000, {
			undone: { on: '2099-12-02', reason: 'Entered twice', by: null, at, voucherId: `${scope}jv_back` },
		});
		await insertRaw(PayrollAdvanceModel, {
			_id: `adv_short_${scope}sheet`,
			employeeId: `${scope}asha`,
			givenOn: '2099-12-01',
			amountPaise: 50_000,
			ledgerId: `${scope}hdfc`,
			voucherId: `${scope}jv_nothing`,
			note: '',
			createdBy: null,
			createdAt: at,
		});
		await give('no_entry', 70_000);
		expect(await listAdvancesOffTheirEntries()).toBe('every staff advance stands as its entry says');
	});

	it('names one reversed and one edited to another amount by the entry, day and amounts, never the person', async () => {
		// ₹12,000 reversed; ₹5,000 edited to ₹3,000: version 1 is replaced and version 2 stands.
		await entry('gone', 1_200_000, { reversedById: `${scope}jv_gone_back` });
		await give('gone', 1_200_000);
		await entry('less', 500_000, {
			supersededById: `${scope}jv_less_2`,
			reversedById: `${scope}jv_less_back`,
			replaced: true,
		});
		await entry('less', 300_000, { id: `${scope}jv_less_2`, version: 2, firstVersionId: `${scope}jv_less` });
		await give('less', 500_000);
		const said = await listAdvancesOffTheirEntries();
		expect(said).toContain('reversed on the voucher page: PMT/2099-00/gone of 2099-12-01, ₹12000.00.');
		expect(said).toContain('changed on the voucher page: PMT/2099-00/less of 2099-12-01, ₹5000.00, now ₹3000.00.');
		expect(said).toMatch(/Nothing was changed$/);
		expect(said).not.toContain('Asha');
		expect((await advances.list()).filter((one) => one.id.startsWith(scope) && one.undone)).toEqual([]);
	});

	it('speaks only of the amount when an entry was edited and none was reversed', async () => {
		await entry('more', 400_000, {
			supersededById: `${scope}jv_more_2`,
			reversedById: `${scope}jv_more_back`,
			replaced: true,
		});
		await entry('more', 450_000, { id: `${scope}jv_more_2`, version: 2, firstVersionId: `${scope}jv_more` });
		await give('more', 400_000);
		const said = await listAdvancesOffTheirEntries();
		expect(said).toContain('changed on the voucher page: PMT/2099-00/more of 2099-12-01, ₹4000.00, now ₹4500.00.');
		expect(said).not.toContain('reversed on the voucher page');
		expect(said).toMatch(/Nothing was changed$/);
	});

	it('names ten and counts the rest', async () => {
		for (let n = 0; n < 12; n += 1) {
			await entry(`m${n}`, 100_000, { reversedById: `${scope}jv_back_${n}` });
			await give(`m${n}`, 100_000);
		}
		const said = await listAdvancesOffTheirEntries();
		expect(said.match(/PMT\/2099-00\/m/g)).toHaveLength(10);
		expect(said).toContain('; and 2 more');
		expect(said).not.toContain('changed on the voucher page');
	});
});
