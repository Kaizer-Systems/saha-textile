import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { AuditLogModel, MongoCompanyRepository } from '@saha-textile/adapters-db-mongo';
import { CompanyProfileWrite, YearTurnoverWrite } from '@saha-textile/contracts';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { CompanyService } from '../src/company/company.service';
import { bootOn, canRun, OWNER_ID, service, shutDown } from './accuracy/boot';
import { oneWithItsLine } from './accuracy/line-with-step';

/**
 * A year's turnover confirmed on Settings › Company, on the whole API and the replica set: pressed twice at the same
 * moment, stopped before its line in the edit log, and the company's details changed beside it.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_company_turnover_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/company-turnover-replica-set.test.ts
 */
const DATABASE = 'saha_textile_company_turnover_test';
const NOW = new Date('2026-12-26T06:00:00.000Z');

describe.skipIf(!canRun())('a year’s turnover confirmed (SA-02)', { timeout: 90_000 }, () => {
	let app: NestFastifyApplication;
	const stored = new MongoCompanyRepository();
	const company = () => service(app, CompanyService);
	const stamp = async () => (await stored.getProfile())?.updatedAt ?? null;
	const lines = () => AuditLogModel.countDocuments({ action: 'company.turnover.confirm' });
	const profile = (tradeName: string) =>
		CompanyProfileWrite.parse({
			kind: 'proprietorship',
			legalName: 'Sample Textile',
			tradeName,
			pan: 'AAAPS4321Q',
			proprietor: { name: 'Asha Pal', pan: 'AAAPS4321Q', openingCapitalINR: 0 },
			booksStartOn: '2025-04-01',
		});
	// Each press has its own moment, as on a clock: a save is known by the moment it was made.
	let pressed = 0;
	const confirm = (financialYear: string, businessINR: number, expectedUpdatedAt: string | null) =>
		company().confirmTurnover(
			YearTurnoverWrite.parse({ financialYear, businessINR, expectedUpdatedAt }),
			OWNER_ID,
			true,
			new Date(NOW.getTime() + (pressed += 1)),
		);

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		await company().saveProfile(profile('Sample Textile'), OWNER_ID, true, await stamp());
	}, 240_000);
	afterEach(() => vi.restoreAllMocks());
	afterAll(() => shutDown(app));

	it('keeps one figure and one line when Confirm is pressed twice at once', async () => {
		const read = await stamp();
		const answers = await Promise.allSettled([
			confirm('2025-26', 62_40_000, read),
			confirm('2025-26', 62_40_000, read),
		]);
		expect(answers.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
		expect(answers.find((answer) => answer.status === 'rejected')).toMatchObject({ reason: { status: 409 } });
		expect((await stored.getProfile())?.yearTurnovers).toMatchObject([
			{ financialYear: '2025-26', businessINR: 62_40_000, confirmedBy: OWNER_ID },
		]);
		expect(await lines()).toBe(1);
	});

	it('is kept with its line or not at all', async () => {
		const read = await stamp();
		const { done } = await oneWithItsLine('company.turnover.confirm', () => confirm('2024-25', 48_75_000, read));
		expect(done.map((row) => row.financialYear)).toEqual(['2025-26', '2024-25']);
		expect(await lines()).toBe(2);
	});

	it('adds an earlier year once, and only over the company as the card was read (SA-02)', async () => {
		const shown = async () => {
			const { rows, earlier, updatedAt } = await company().turnoverStatus('2026-12-26');
			return { years: rows.map((row) => row.financialYear), next: earlier.slice(0, 2), updatedAt };
		};
		const before = await shown();
		expect([before.years, before.next]).toEqual([
			['2025-26', '2024-25'],
			['2023-24', '2022-23'],
		]);
		const answers = await Promise.allSettled([
			confirm('2022-23', 31_00_000, before.updatedAt),
			confirm('2022-23', 31_00_000, before.updatedAt),
		]);
		expect(answers.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
		// Somebody who read the card before it, with another figure for that year or a year of their own, is refused.
		for (const year of ['2022-23', '2021-22'])
			await expect(confirm(year, 1, before.updatedAt)).rejects.toMatchObject({ status: 409 });
		const after = await shown();
		expect([after.years, after.next]).toEqual([
			['2025-26', '2024-25', '2023-24', '2022-23'],
			['2021-22', '2020-21'],
		]);
		expect((await stored.getProfile())?.yearTurnovers?.map((row) => row.businessINR)).toEqual([
			62_40_000, 48_75_000, 31_00_000,
		]);
		expect(await lines()).toBe(3);
	});

	it('never goes over details somebody else saved, nor they over it', async () => {
		const read = await stamp();
		await company().saveProfile(profile('Sample Sarees'), OWNER_ID, true, read);
		await expect(confirm('2024-25', 50_00_000, read)).rejects.toMatchObject({ status: 409 });
		const after = await stored.getProfile();
		expect(after?.tradeName).toBe('Sample Sarees');
		expect(after?.yearTurnovers?.map((row) => row.businessINR)).toEqual([62_40_000, 48_75_000, 31_00_000]);
		// The page read before a confirmation is refused too, and a later save of it keeps the turnover.
		const page = await stamp();
		await confirm('2024-25', 50_00_000, page);
		await expect(company().saveProfile(profile('Sample Textile'), OWNER_ID, true, page)).rejects.toMatchObject({
			status: 409,
		});
		await company().saveProfile(profile('Sample Textile'), OWNER_ID, true, await stamp());
		const kept = await stored.getProfile();
		expect([kept?.tradeName, kept?.yearTurnovers?.map((row) => row.businessINR)]).toEqual([
			'Sample Textile',
			[62_40_000, 50_00_000, 31_00_000],
		]);
	});
});
