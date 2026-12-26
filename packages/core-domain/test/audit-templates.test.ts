import { describe, expect, it } from 'vitest';

import { AUDIT_REPORT_TEMPLATES, runReport, specProblems, type ReportRow } from '../src/reports';

/** Brief 26 AU2: the fourteen starting audit reports, each a valid report on the audit trail. */

const row = (over: Partial<Record<string, string | number | null>>): ReportRow => ({
	date: '2026-11-26',
	month: '2026-11',
	time: '10:14',
	weekday: 'Thu',
	who: 'Asha Das',
	module: 'catalog',
	action: 'catalog.product.save',
	record: 'catalog prd_1',
	field: '',
	before: '',
	after: '',
	changePercent: null,
	reason: '',
	changes: 1,
	saleLive: 'no',
	selfApproved: 'no',
	oddHours: 'no',
	...over,
});
const byCode = (code: string) => AUDIT_REPORT_TEMPLATES.find((t) => t.code === code);

describe('the starting audit reports', () => {
	it('are twenty, eight for this business, six for any and six on software usage, each code once and valid', () => {
		expect(AUDIT_REPORT_TEMPLATES).toHaveLength(20);
		expect(AUDIT_REPORT_TEMPLATES.filter((t) => t.kind === 'business')).toHaveLength(8);
		expect(AUDIT_REPORT_TEMPLATES.filter((t) => t.kind === 'usage').map((t) => t.code)).toEqual([
			'AR-ACCESS',
			'AR-SIGNIN',
			'AR-FAILED',
			'AR-ODD',
			'AR-DEVICE',
			'AR-SESSION',
		]);
		expect(new Set(AUDIT_REPORT_TEMPLATES.map((t) => t.code)).size).toBe(20);
		for (const t of AUDIT_REPORT_TEMPLATES) expect(specProblems('auditLines', t)).toEqual([]);
		expect(byCode('AR-STOCK')?.sort).toEqual({ field: 'date', direction: 'desc' });
	});

	it('keeps price changes only, largest first', () => {
		const spec = byCode('AR-PRICE');
		const table = runReport(
			'auditLines',
			[
				row({ field: 'SKU-1: price', before: 1000, after: 1200, changePercent: 20 }),
				row({ field: 'SKU-1: sale price', before: 900, after: 950, changePercent: 5.6 }),
				row({ field: 'SKU-2: price', before: 500, after: 800, changePercent: 60 }),
				row({ field: 'status', before: 'draft', after: 'live' }),
				row({ action: 'catalog.category.save', field: 'price band' }),
				// Brief 26 N9: changed while a sale was live: left out.
				row({ field: 'SKU-3: price', before: 100, after: 900, changePercent: 800, saleLive: 'yes' }),
			],
			spec as NonNullable<typeof spec>,
			50,
		);
		expect(table.rows.map((r) => r[4])).toEqual(['SKU-2: price', 'SKU-1: price', 'SKU-1: sale price']);
	});

	it('counts approvals by the person who approved', () => {
		const spec = byCode('AR-APPROVE');
		const table = runReport(
			'auditLines',
			[
				row({ action: 'attendance.day.approve', who: 'Asha Das' }),
				row({ action: 'attendance.day.approve', who: 'Asha Das' }),
				row({ action: 'stock.adjustment.approve', who: 'Mitali Sen' }),
				row({ action: 'stock.adjustment.reject', who: 'Mitali Sen' }),
			],
			spec as NonNullable<typeof spec>,
			50,
		);
		expect(table.rows).toEqual([
			['Asha Das', 'attendance.day.approve', 2],
			['Mitali Sen', 'stock.adjustment.approve', 1],
		]);
	});

	it('reads payroll and attendance together, and settings by their actions', () => {
		const pay = byCode('AR-PAY');
		const rows = [
			row({ module: 'payroll', action: 'payroll.payslip.edit' }),
			row({ module: 'attendance', action: 'attendance.day.change' }),
			row({ module: 'stock', action: 'stock.count.post' }),
		];
		expect(runReport('auditLines', rows, pay as NonNullable<typeof pay>, 50).count).toBe(2);
		const settings = byCode('AR-SETTING');
		expect(
			runReport(
				'auditLines',
				[
					row({ action: 'payroll.rules.add' }),
					row({ action: 'country.not_offered.add' }),
					row({ action: 'offer_sms_hours.added' }),
					row({ action: 'offer_sms_hours.zone_set' }),
					row({ action: 'payroll.payslip.edit' }),
				],
				settings as NonNullable<typeof settings>,
				50,
			).count,
		).toBe(4);
	});
});

describe('the software usage and self-approval reports (brief 26 N9-N11)', () => {
	it('finds sign-ins at odd hours, approvals by the asker, and failures', () => {
		const run = (code: string, rows: ReportRow[]) => {
			const spec = byCode(code);
			return runReport('auditLines', rows, spec as NonNullable<typeof spec>, 50).count;
		};
		expect(
			run('AR-ODD', [
				row({ action: 'signin.success', oddHours: 'yes' }),
				row({ action: 'signin.success' }),
				row({ action: 'signin.failed', oddHours: 'yes' }),
			]),
		).toBe(1);
		expect(run('AR-SELF', [row({ selfApproved: 'yes' }), row({})])).toBe(1);
		expect(
			run('AR-FAILED', [
				row({ action: 'signin.failed' }),
				row({ action: 'signin.locked' }),
				row({ action: 'signin.success' }),
				row({ action: 'admin.security.password.refused' }),
				row({ action: 'customer.step_up.refused' }),
			]),
		).toBe(4);
		expect(
			run('AR-ACCESS', [
				row({ action: 'admin.security.password.refused' }),
				row({ action: 'customer.step_up.refused' }),
				row({ action: 'signin.failed' }),
			]),
		).toBe(2);
		expect(run('AR-CANCEL', [row({ action: 'order.cancel' }), row({ action: 'creditNote.cancel' })])).toBe(2);
	});
});
