import { CompanyProfile } from '@saha-textile/contracts';
import mongoose from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { TEST_DATABASE_NAME } from '../src/config';
import { connectMongo, disconnectMongo } from '../src/connection';
import { AnalyticsDailyAggregateModel, CompanyProfileModel } from '../src/models/index';
import { companyYearStartMonth, MongoInsightsRepository } from '../src/repositories/insights.repository';
import { hasMongoEnv } from './mongo-test-env';

/**
 * Owner lock (12 Dec 2026, no year written in code) on the real replica set: Insights groups by quarter and financial
 * year worked out from each summary row's month and the company's year start (Settings › Company), never the April
 * years stored in `dims.fy` / `dims.quarter`. A database of its own, dropped at the end, so the company profile this
 * suite saves never reaches another suite.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_l8_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/insights-company-year.persistence.test.ts
 */
const base = process.env.MONGODB_DB_NAME ?? '';
const ownDatabase = TEST_DATABASE_NAME.test(base);
if (ownDatabase) process.env.MONGODB_DB_NAME = `${base}_insights_year`;

describe.skipIf(!hasMongoEnv() || !ownDatabase)(
	'Insights quarters and years by the company’s year (integration, rs0)',
	() => {
		const repo = new MongoInsightsRepository();
		const range = { from: '2026-01-01', to: '2027-12-31' };
		/** A summary row as the projector writes one, with the April years it stores (which must not be read). */
		const row = (id: string, grain: 'sales' | 'returns', date: string, month: string | null, amount: number) => ({
			_id: id,
			grain,
			date,
			dims: { ...(month ? { month } : {}), fy: 1999, quarter: '1999-Q9', orderId: id, customerId: `c_${id}` },
			metrics: grain === 'sales' ? { sales: amount } : { returns: amount, returnedPieces: 1 },
			updatedAt: new Date(),
		});
		const keyed = <T extends { key: string | null }>(rows: T[]) =>
			[...rows].sort((a, b) => String(a.key).localeCompare(String(b.key)));

		beforeAll(async () => {
			await connectMongo();
		}, 120_000);

		beforeEach(async () => {
			await Promise.all([
				AnalyticsDailyAggregateModel.deleteMany({}).exec(),
				CompanyProfileModel.deleteMany({}).exec(),
			]);
			await AnalyticsDailyAggregateModel.collection.insertMany([
				// 30 June and 1 July: the two sides of a July year's boundary; a sale with no month groups as none.
				row('s_june', 'sales', '2026-06-30', '2026-06', 1000),
				row('s_july', 'sales', '2026-07-01', '2026-07', 2000),
				row('s_jan', 'sales', '2027-01-15', '2027-01', 4000),
				row('s_none', 'sales', '2026-08-01', null, 8000),
				// A return counts in the month it came back (its date), not the sale's stored month.
				row('r_july', 'returns', '2026-07-02', '2026-06', 300),
			] as never[]);
		});

		afterAll(async () => {
			await mongoose.connection.db?.dropDatabase();
			await disconnectMongo();
		}, 120_000);

		it('reads the setting’s own default until the company profile is saved, then the saved month', async () => {
			expect(await companyYearStartMonth()).toBe(CompanyProfile.parse({}).financialYearStartMonth);
			const byYear = await repo.grouped({ range, filters: {} }, 'fy', null);
			expect(keyed(byYear).map((group) => [group.key, group.sums.sales])).toEqual([
				['2026', 7000],
				[null, 8000],
			]);
			await CompanyProfileModel.collection.insertOne({
				_id: 'company',
				...CompanyProfile.parse({ financialYearStartMonth: 7 }),
			} as never);
			expect(await companyYearStartMonth()).toBe(7);
		});

		it('groups each side of the boundary into its own year and quarter, with a split and for returns', async () => {
			const july = new MongoInsightsRepository(400, async () => 7);
			const byYear = await july.grouped({ range, filters: {} }, 'fy', null);
			expect(keyed(byYear).map((group) => [group.key, group.sums.sales])).toEqual([
				['2025', 1000],
				['2026', 6000],
				[null, 8000],
			]);
			const byQuarter = await july.grouped({ range, filters: {} }, 'month', 'quarter');
			expect(
				byQuarter
					.filter((group) => group.key !== null)
					.map((group) => [group.key, group.split])
					.sort(),
			).toEqual([
				['2026-06', '2025-Q4'],
				['2026-07', '2026-Q1'],
				['2027-01', '2026-Q3'],
			]);
			// Returns by the summary's month (June: the year before) and, in the builder's cube, by the day they came back.
			expect(await july.returnsGrouped({ range, filters: {} }, 'fy')).toEqual([
				{ key: '2025', amount: 300, pieces: 1 },
			]);
			expect(await july.returnsCube({ range, filters: {} }, 'fy', 'quarter')).toEqual([
				{ key: '2026', split: '2026-Q1', amount: 300, pieces: 1 },
			]);
			// A calendar year names its one year.
			const calendar = new MongoInsightsRepository(400, async () => 1);
			expect(
				keyed(await calendar.grouped({ range, filters: {} }, 'quarter', null)).map((group) => group.key),
			).toEqual(['2026-Q2', '2026-Q3', '2027-Q1', null]);
		});

		it('reads no year start for a breakdown that needs none', async () => {
			let asked = 0;
			const counting = new MongoInsightsRepository(400, async () => {
				asked += 1;
				return 7;
			});
			await counting.grouped({ range, filters: {} }, 'month', null);
			await counting.returnsGrouped({ range, filters: {} }, 'month');
			await counting.returnsCube({ range, filters: {} }, 'month', null);
			expect(asked).toBe(0);
		});
	},
);
