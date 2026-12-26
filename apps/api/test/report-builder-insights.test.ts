import { ForbiddenException } from '@nestjs/common';
import type { ReportSpec } from '@saha-textile/contracts';
import type { ReportRow } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import type { AuthenticatedPrincipal } from '../src/auth/session.guard';
import { ReportBuilderService } from '../src/reports/report-builder.service';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('report_problem_', 'import_problem_');

/** Business Insights B3: the report builder reads its new sources from Insights and pivots them. */

const OWNER: AuthenticatedPrincipal = {
	userId: 'u-owner',
	sessionId: 's1',
	audience: 'admin',
	role: null,
	permissions: ['accounts.index', 'insights.index'],
};

const ROWS: ReportRow[] = [
	{ date: '2026-11-02', kind: 'Banarasi', customer: 'Rina', sales: 105000, taxable: 100000, margin: 40000 },
	{ date: '2026-11-20', kind: 'Banarasi', customer: 'Rina', sales: 80000, taxable: 76000, margin: 26000 },
	{ date: '2026-12-03', kind: 'Tant', customer: 'Mita', sales: 50000, taxable: 47600, margin: 10000 },
	{ date: '2026-12-04', kind: 'Tant', customer: 'Rina', sales: 30000, taxable: 28600, margin: 6000 },
];

function service(sources: { rows: ReturnType<typeof vi.fn> } | null) {
	const unused = {} as never;
	return new ReportBuilderService(
		unused,
		{ getProfile: async () => null } as never,
		unused,
		unused,
		unused,
		unused,
		unused,
		{ list: vi.fn() } as never,
		null,
		sources as never,
	);
}

const spec: ReportSpec = {
	dataset: 'orderLines',
	columns: ['kind', 'sales', 'customer', 'marginPercent'],
	filters: [],
	match: 'all',
	groups: [],
	groupBy: ['kind'],
	totals: [],
	sort: null,
	aggregates: { customer: 'distinct' },
	buckets: { date: 'month' },
	pivot: 'date',
};
const run = { spec, from: '2026-11-01', to: '2026-12-31', preview: true };

describe('the report builder’s Insights sources (B3)', () => {
	it('reads the rows from Insights for the person and period, then pivots them by month', async () => {
		const rows = vi.fn(async () => ROWS);
		const table = await service({ rows }).run(run, OWNER);
		expect(rows).toHaveBeenCalledWith('orderLines', '2026-11-01', '2026-12-31', OWNER);
		expect(table.columns.map((column) => column.key)).toEqual([
			'kind',
			'sales@2026-11',
			'sales@2026-12',
			'customer@2026-11',
			'customer@2026-12',
			'marginPercent@2026-11',
			'marginPercent@2026-12',
		]);
		expect(table.rows).toEqual([
			['Banarasi', 185000, null, 1, null, 37.5, null],
			['Tant', null, 80000, null, 2, null, 21],
		]);
		expect(table.totals).toEqual([null, 185000, 80000, 1, 2, 37.5, 21]);
	});

	it('refuses the new sources when Insights is not part of the composition', async () => {
		await expect(service(null).run(run, OWNER)).rejects.toThrow(ForbiddenException);
		await expect(service(null).run(run, OWNER)).rejects.toThrow('report_source_not_allowed');
	});

	it('refuses a pivot that is not grouped before reading anything', async () => {
		const rows = vi.fn(async () => ROWS);
		await expect(service({ rows }).run({ ...run, spec: { ...spec, groupBy: [] } }, OWNER)).rejects.toThrow(
			'report_pivot_needs_group',
		);
		expect(rows).not.toHaveBeenCalled();
	});
});
