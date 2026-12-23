import { GovCorrection } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { GovCorrectionModel } from '../src/models/gov-corrections.model';
import { MongoGovCorrectionRepository } from '../src/repositories/gov-corrections.repository';

import { hasMongoEnv } from './mongo-test-env';

/**
 * Accounts › Government corrections (E7) against a real replica set:
 *   node scripts/secrets/test-login.mjs run saha_textile_gc_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/gov-corrections.persistence.test.ts
 */
describe.skipIf(!hasMongoEnv())('government corrections persistence (integration, rs0)', () => {
	const at = '2026-11-14T10:00:00.000Z';
	const base = GovCorrection.parse({
		id: 'gc_1',
		number: 'GC/26-27/0001',
		tax: 'income_tax',
		form: 'assessment_order',
		period: { kind: 'year', year: '2023-24' },
		returnType: null,
		foundBy: 'department',
		order: { date: '2026-11-12', reference: 'DIN on file' },
		whatWasWrong: 'Cash deposits of ₹4,00,000 not explained',
		demand: { taxPaise: 12_000_000, interestPaise: 4_320_000, penaltyPaise: 6_000_000 },
		status: 'under_appeal',
		appeal: { filedOn: '2026-12-05', note: 'the share the law asks paid under protest' },
		locationId: 'loc_kol',
		payments: [],
		decision: null,
		version: 0,
		createdAt: at,
		createdBy: 'adm_accountant',
		updatedAt: at,
		updatedBy: 'adm_accountant',
	});
	const wipe = () => GovCorrectionModel.deleteMany({});

	beforeAll(async () => {
		await connectMongo();
		await GovCorrectionModel.syncIndexes();
		await wipe();
	});
	afterAll(async () => {
		await wipe();
		await disconnectMongo();
	});

	it('keeps each correction by version with its number unique', async () => {
		const register = new MongoGovCorrectionRepository();
		await register.insert(base);
		await expect(register.insert({ ...base, id: 'gc_dup' })).rejects.toThrow('duplicate_gov_correction');
		await expect(register.insert({ ...base, id: 'gc_bad', number: undefined as never })).rejects.toThrow(/number/);
		const saved = await register.save({ ...base, whatWasWrong: 'Cash deposits not explained' }, 0);
		expect(saved.version).toBe(1);
		await expect(register.save(base, 0)).rejects.toThrow('gov_correction_changed');
		expect(await register.get('gc_1')).toMatchObject({ version: 1, whatWasWrong: 'Cash deposits not explained' });
		expect(await register.get('gc_none')).toBeNull();
	});

	it('lists by number with every chip counted, searches, and gives the statements what they read', async () => {
		const register = new MongoGovCorrectionRepository();
		const paid = {
			...base,
			id: 'gc_2',
			number: 'GC/26-27/0002',
			tax: 'gst' as const,
			form: 'drc03' as const,
			order: null,
			appeal: null,
			status: 'paid' as const,
			whatWasWrong: 'Output tax missed on 3 invoices',
			payments: [
				{
					id: 'gcp_1',
					kind: 'settle' as const,
					against: 'demand' as const,
					split: { taxPaise: 1_800_000, interestPaise: 243_000, lateFeePaise: 0, penaltyPaise: 0 },
					refundInterestPaise: 0,
					challan: 'CPIN 25111900012345',
					paidOn: '2026-11-20',
					bankLedgerId: 'led_hdfc',
					journalVoucherId: 'jv_2',
					journalNumber: 'JV/26-27/000300',
					narration: 'Paid with the DRC-03 for Oct 2025 (GC/26-27/0002)',
					lines: [],
					at,
					by: null,
				},
			],
		};
		await register.insert(paid);
		await register.insert({
			...base,
			id: 'gc_3',
			number: 'GC/26-27/0003',
			status: 'closed',
			appeal: null,
			whatWasWrong: 'Credit claimed on a blocked purchase',
		});
		await register.insert({
			...base,
			id: 'gc_4',
			number: 'GC/26-27/0004',
			status: 'correction_filed',
			appeal: null,
			whatWasWrong: 'Deductee PAN typed wrong',
		});
		const all = await register.list({ filter: 'all', search: '', page: 1, pageSize: 25 });
		expect(all.items.map((c) => c.number)).toEqual([
			'GC/26-27/0001',
			'GC/26-27/0002',
			'GC/26-27/0003',
			'GC/26-27/0004',
		]);
		expect(all.counts).toEqual({ all: 4, open: 2, under_appeal: 1, closed: 1 });
		const open = await register.list({ filter: 'open', search: '', page: 1, pageSize: 1 });
		expect(open).toMatchObject({ total: 2, items: [{ number: 'GC/26-27/0002' }] });
		const found = await register.list({ filter: 'all', search: 'pan typed', page: 1, pageSize: 25 });
		expect(found.items.map((c) => c.id)).toEqual(['gc_4']);
		expect(found.counts).toEqual({ all: 1, open: 1, under_appeal: 0, closed: 0 });
		expect((await register.list({ filter: 'all', search: 'DIN', page: 1, pageSize: 25 })).total).toBe(3);
		expect((await register.forStatements()).map((c) => c.id)).toEqual(['gc_1', 'gc_2']);
	});
});
