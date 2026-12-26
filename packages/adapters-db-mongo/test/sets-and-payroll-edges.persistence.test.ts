import type { Employee, InvoiceReminder } from '@saha-textile/contracts';
import { ProductBundle } from '@saha-textile/contracts';
import type { StatutoryPaymentRecord } from '@saha-textile/core-domain';
import { beforeAll, describe, expect, it } from 'vitest';

import { EmployeeModel, StatutoryFilingModel, StatutoryPaymentModel } from '../src/models/bank.model';
import { ProductBundleModel } from '../src/models/index';
import { TaxInvoiceModel } from '../src/models/ledger.model';
import { MongoTaxInvoiceRepository } from '../src/repositories/ledger.repository';
import { MongoProductBundleRepository } from '../src/repositories/merchandising.repository';
import { MongoEmployeeRepository, MongoStatutoryFilingRepository } from '../src/repositories/payroll.repository';

import { hasMongoEnv } from './mongo-test-env';
import { allStored, ownDatabase, put, stored } from './own-database';
import { AT, taxInvoiceRow } from './row-fixtures';

/** Sets filled from a category, professional tax paid State by State, an employee saved twice, and reminders sent once. */
describe.skipIf(!hasMongoEnv())('sets, professional tax and reminders (integration, rs0)', () => {
	ownDatabase('sets_payroll');

	it('finds the sets a category fills, and refuses a stock worked out before the last save', async () => {
		const bundles = new MongoProductBundleRepository();
		const set = (id: string, source: object) =>
			ProductBundle.parse({
				id,
				productId: `prd_${id}`,
				levels: [
					{ code: 'fixed', label: { en: 'Saree' }, items: [{ productId: 'saree' }] },
					{ code: 'choose', label: { en: 'Blouse' }, source },
				],
				pricing: { methodId: 'fixed' },
				status: 'live',
			});
		await bundles.save(set('s1', { kind: 'category', categoryId: 'blouses' }));
		await bundles.save(set('s2', { kind: 'category', categoryId: 'petticoats' }));
		await bundles.save(set('s3', { kind: 'items' }));
		const filled = async (...categories: string[]) =>
			(await bundles.listFilledFrom(categories)).map((bundle) => bundle.id).sort();
		expect(await filled('blouses')).toEqual(['s1']);
		expect(await filled('blouses', 'petticoats')).toEqual(['s1', 's2']);
		expect(await filled('sarees')).toEqual([]);

		const stock = (setsPossible: number) => ({
			setsPossible,
			state: 'in_stock' as const,
			soldOutPieces: [],
			soldOutChoices: [],
			totalPieces: 1,
			totalChoices: 4,
		});
		const read = await bundles.readForStock('prd_s1');
		expect(read?.stockRevision).toBe(1);
		expect(await bundles.saveStock('prd_s1', stock(5), 1)).toBe(true);
		expect(await bundles.saveStock('prd_s1', stock(9), 1)).toBe(false);
		expect(await bundles.saveStock('prd_s1', stock(9), 0)).toBe(false);
		expect(await stored(ProductBundleModel, 's1')).toMatchObject({ stock: stock(5), stockRevision: 2 });
	});

	it('takes back one State’s professional tax payment and its filing, and leaves the other State’s', async () => {
		const store = new MongoStatutoryFilingRepository();
		const payment = (stateCode: string, reference: string): StatutoryPaymentRecord => ({
			kind: 'pt',
			period: '2026-11',
			stateCode,
			paidOn: '2026-12-01',
			reference,
			amountPaise: 130_000,
			interestPaise: 0,
			damagesPaise: 0,
			paidFromLedgerId: 'bank',
			voucherId: `jv_${stateCode}`,
			paidBy: 'adm_1',
			paidAt: AT,
		});
		const filing = (stateCode: string, reference: string) => ({
			_id: `pt:2026-11:${stateCode}`,
			kind: 'pt',
			period: '2026-11',
			stateCode,
			filedOn: '2026-12-01',
			reference,
			filedBy: 'adm_1',
			filedAt: AT,
		});
		await put(StatutoryFilingModel, filing('19', 'WB-1'), filing('27', 'MH-1'));
		await store.insertPayment(payment('19', 'WB-1'));
		await store.insertPayment(payment('27', 'MH-1'));
		const undone = { at: '2026-12-02T06:00:00.000Z', by: 'adm_1', reason: 'Wrong challan' } as never;
		expect(await store.undoPayment(payment('19', 'WB-1'), undone)).toBe(true);
		expect(await store.undoPayment(payment('19', 'WB-1'), undone)).toBe(false);
		expect((await store.payments()).map((row) => [row.stateCode, row.reference])).toEqual([['27', 'MH-1']]);
		expect((await allStored(StatutoryPaymentModel)).map((row) => row._id).sort()).toEqual([
			'pt:2026-11:19:WB-1:undone:2026-12-02T06:00:00.000Z',
			'pt:2026-11:27:MH-1',
		]);
		expect((await allStored(StatutoryFilingModel)).map((row) => row._id)).toEqual(['pt:2026-11:27']);
	});

	it('says an employee is already there by the database’s own answer, not as a login that is taken', async () => {
		const employees = new MongoEmployeeRepository(null);
		const asha: Employee = {
			id: 'emp1',
			name: 'Asha Roy',
			code: '',
			designation: '',
			department: '',
			userId: null,
			locationId: 'loc',
			joinedOn: '2025-04-01',
			leftOn: null,
			pan: '',
			aadhaar: '',
			uan: '',
			esiNumber: '',
			ptState: '19',
			taxRegime: 'new',
			dateOfBirth: null,
			taxDeclarations: [],
			bankAccount: '',
			ifsc: '',
			pfOn: true,
			esiOn: true,
			structure: { basic: 10_000, da: 0, hra: 0, special: 0, conveyance: 0, other: 0 },
			advanceDueINR: 0,
			advancePerMonthINR: 0,
			createdAt: AT,
			updatedAt: AT,
			version: 0,
		};
		await employees.insert(asha);
		await expect(employees.insert({ ...asha, name: 'Someone Else' })).rejects.toMatchObject({
			code: 11000,
			keyPattern: { _id: 1 },
		});
		expect((await allStored(EmployeeModel)).map((row) => row.name)).toEqual(['Asha Roy']);
	});

	describe('invoice reminders', () => {
		const invoices = new MongoTaxInvoiceRepository();
		beforeAll(() => TaxInvoiceModel.createCollection().then(() => undefined));
		const reminder = (key: string, sentOn?: string) =>
			({
				key,
				stage: 'overdue',
				on: '2026-12-01',
				at: AT,
				by: null,
				...(sentOn ? { sentOn } : {}),
			}) as InvoiceReminder;

		it('go once for each stage and once a day; one from before the day was kept is held to its stage only', async () => {
			await put(TaxInvoiceModel, taxInvoiceRow('ti1', 'o1'), taxInvoiceRow('ti2', 'o2', { status: 'cancelled' }));
			expect(await invoices.claimReminder('ti1', reminder('due', '2026-12-01'))).toBe(true);
			expect(await invoices.claimReminder('ti1', reminder('after', '2026-12-01'))).toBe(false);
			expect(await invoices.claimReminder('ti1', reminder('after'))).toBe(true);
			expect(await invoices.claimReminder('ti1', reminder('after'))).toBe(false);
			expect(await invoices.claimReminder('ti1', reminder('after', '2026-12-05'))).toBe(false);
			expect(await invoices.claimReminder('ti1', reminder('last', '2026-12-05'))).toBe(true);
			expect(await invoices.claimReminder('ti2', reminder('due'))).toBe(false);
			const kept = (await stored(TaxInvoiceModel, 'ti1'))?.reminders as InvoiceReminder[];
			expect(kept.map((each) => [each.key, each.sentOn])).toEqual([
				['due', '2026-12-01'],
				['after', undefined],
				['last', '2026-12-05'],
			]);
		});
	});
});
