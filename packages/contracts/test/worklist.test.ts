import { describe, expect, it } from 'vitest';

import * as contracts from '../src/index';
import { WorklistAnswer, WorklistKind, WorklistRow } from '../src/worklist';

/** The worklist (brief 26 WL1, WL2): everything waiting on a person, each row from its own place. */

const refused = (input: unknown) => expect(input).toBe(false);

const row = {
	id: 'attendance_change:emp_priya_2026-11-25',
	kind: 'attendance_change',
	needs: 'approve',
	area: 'payroll',
	params: { name: 'Priya Das', day: '2026-11-25', minutes: 17 },
	askedBy: 'adm_manager',
	since: '2026-11-26T06:00:00.000Z',
	open: { path: ['payroll', 'attendance'] },
	answerable: true,
};

describe('the worklist', () => {
	it('is reachable from the contracts’ index', () => {
		expect(contracts.WorklistRow).toBe(WorklistRow);
		expect(contracts.WorklistKind).toBe(WorklistKind);
	});

	it('knows every kind of item today (N2 transfers, claims, layouts and releases, B7 setup steps, B4-B5 cash, W20 disputes, RI templates, round 4 orders, small suppliers’ bills)', () => {
		expect(WorklistKind.options).toEqual([
			'attendance_change',
			'leave_asked',
			'payslip_blocking',
			'salary_below_minimum',
			'opening_leave_over_cap',
			'stock_approval',
			'penalty_correction',
			'transfer_request',
			'expense_claim',
			'setup',
			'cash_over_limit',
			'cash_deposit',
			'cash_move',
			'cash_receive',
			'layout_review',
			'layout_waiting',
			'document_release',
			'dispute_to_confirm',
			'write_off_to_approve',
			'template_update_waiting',
			'template_update_available',
			'template_missing',
			'money_held',
			'order_waiting',
			'invoice_not_sent',
			'stock_below_zero',
			'refund_waiting',
			'bank_below_zero',
			'reversal_waiting',
			'hsn_no_rate',
			'addon_template_gone',
			'photo_work_stuck',
			'customer_not_warned',
			'pay_by_law',
			'paper_leaf_missing',
		]);
	});

	it('opens a row with no query unless one is given, and keeps who asked, or nobody', () => {
		expect(WorklistRow.parse(row)).toEqual({ ...row, open: { path: ['payroll', 'attendance'], query: {} } });
		const fix = {
			...row,
			id: 'payslip_blocking:pr_2611:emp_rahul',
			kind: 'payslip_blocking',
			needs: 'fix',
			askedBy: null,
			open: { path: ['payroll', 'run', 'pr_2611'], query: { employee: 'emp_rahul' } },
			answerable: false,
		};
		expect(WorklistRow.parse(fix)).toEqual(fix);
	});

	it('carries the asker’s name beside the id “Asked by me” matches on (payfix bug 7)', () => {
		expect(WorklistRow.parse({ ...row, askedByName: 'Subhajit Mondal' }).askedByName).toBe('Subhajit Mondal');
		refused(WorklistRow.safeParse({ ...row, askedByName: 7 }).success);
	});

	it('refuses a need, area or kind it does not know, figures that are not words or numbers, and a row with no since', () => {
		refused(WorklistRow.safeParse({ ...row, needs: 'sign' }).success);
		refused(WorklistRow.safeParse({ ...row, area: 'sales' }).success);
		refused(WorklistRow.safeParse({ ...row, kind: 'gst_return' }).success);
		refused(WorklistRow.safeParse({ ...row, params: { late: true } }).success);
		refused(WorklistRow.safeParse({ ...row, since: undefined }).success);
		refused(WorklistRow.safeParse({ ...row, askedBy: undefined }).success);
		refused(WorklistRow.safeParse({ ...row, open: { path: 'payroll' } }).success);
		refused(WorklistRow.safeParse({ ...row, open: { ...row.open, query: { page: 2 } } }).success);
	});

	it('answers ✕ with a reason trimmed to 300 letters, or none', () => {
		expect(WorklistAnswer.parse({})).toEqual({ reason: '' });
		expect(WorklistAnswer.parse({ reason: ' Not on duty that day ' }).reason).toBe('Not on duty that day');
		expect(WorklistAnswer.safeParse({ reason: 'x'.repeat(300) }).success).toBe(true);
		refused(WorklistAnswer.safeParse({ reason: 'x'.repeat(301) }).success);
	});
});
