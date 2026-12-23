import { describe, expect, it } from 'vitest';

import { runReport, specProblems, type ReportRow, type ReportSpecLike } from '../src/reports';

/** Brief 26 N9: report conditions in groups of all, any or none, and the wider set of tests. */

const row = (over: Record<string, string | number | null>): ReportRow => ({
	date: '2026-11-20',
	month: '2026-11',
	time: '10:00',
	weekday: 'Fri',
	who: 'Asha Das',
	module: 'payroll',
	action: 'attendance.day.approve',
	record: 'attendanceDay amit_2026-11-07',
	field: '',
	before: '',
	after: '',
	changePercent: null,
	reason: '',
	changes: 1,
	askedBy: 'Asha Das',
	device: '',
	network: '',
	method: '',
	oddHours: 'no',
	selfApproved: 'no',
	saleLive: 'no',
	...over,
});
const spec = (over: Partial<ReportSpecLike>): ReportSpecLike => ({
	columns: ['date'],
	filters: [],
	groupBy: [],
	totals: [],
	sort: null,
	...over,
});
const count = (rows: ReportRow[], s: Partial<ReportSpecLike>) =>
	runReport('auditLines', rows, spec(s), 50, '2026-11-27').count;

describe('one test each (N9)', () => {
	it('reads text: is one of none, does not contain, starts and ends with, empty or not', () => {
		const rows = [row({ reason: 'Diwali stock' }), row({ reason: '' }), row({ reason: 'Bank holiday' })];
		const by = (op: ReportSpecLike['filters'][number]['op'], values: string[] = []) =>
			count(rows, { filters: [{ field: 'reason', op, values }] });
		expect(by('notIn', ['diwali stock'])).toBe(2);
		expect(by('notContains', ['stock'])).toBe(2);
		expect(by('startsWith', ['bank'])).toBe(1);
		expect(by('endsWith', ['STOCK'])).toBe(1);
		expect(by('empty')).toBe(1);
		expect(by('notEmpty')).toBe(2);
	});

	it('reads numbers: at least, at most, not between', () => {
		const rows = [
			row({ changePercent: 5 }),
			row({ changePercent: 10 }),
			row({ changePercent: 40 }),
			row({ changePercent: null }),
		];
		const by = (op: ReportSpecLike['filters'][number]['op'], values: string[]) =>
			count(rows, { filters: [{ field: 'changePercent', op, values }] });
		expect(by('gte', ['10'])).toBe(2);
		expect(by('lte', ['10'])).toBe(2);
		expect(by('notBetween', ['6', '30'])).toBe(2);
		expect(by('between', ['6', '30'])).toBe(1);
	});

	it('reads dates against the day the report runs: the last N days, this month, last month', () => {
		const rows = [
			row({ date: '2026-11-25' }),
			row({ date: '2026-11-01' }),
			row({ date: '2026-10-31' }),
			row({ date: '' }),
		];
		expect(count(rows, { filters: [{ field: 'date', op: 'lastDays', values: ['7'] }] })).toBe(1);
		expect(count(rows, { filters: [{ field: 'date', op: 'lastDays', values: ['x'] }] })).toBe(0);
		expect(count(rows, { filters: [{ field: 'date', op: 'thisMonth', values: [] }] })).toBe(2);
		expect(count(rows, { filters: [{ field: 'date', op: 'prevMonth', values: [] }] })).toBe(1);
		// January's last month is the December before.
		expect(
			runReport(
				'auditLines',
				[row({ date: '2025-12-31' })],
				spec({ filters: [{ field: 'date', op: 'prevMonth', values: [] }] }),
				50,
				'2026-01-05',
			).count,
		).toBe(1);
	});

	it('reads a time between two times, across midnight too', () => {
		const rows = [row({ time: '02:15' }), row({ time: '10:00' }), row({ time: '22:30' })];
		expect(count(rows, { filters: [{ field: 'time', op: 'timeBetween', values: ['21:00', '07:00'] }] })).toBe(2);
		expect(count(rows, { filters: [{ field: 'time', op: 'timeBetween', values: ['09:00', '11:00'] }] })).toBe(1);
		expect(count(rows, { filters: [{ field: 'time', op: 'timeBetween', values: [] }] })).toBe(0);
	});

	it('compares one field with another: the same as, and not the same as', () => {
		const rows = [row({}), row({ askedBy: 'Mitali Sen' }), row({ askedBy: null })];
		expect(count(rows, { filters: [{ field: 'who', op: 'sameAs', values: ['askedBy'] }] })).toBe(1);
		expect(count(rows, { filters: [{ field: 'who', op: 'notSameAs', values: ['askedBy'] }] })).toBe(2);
		expect(
			specProblems('auditLines', spec({ filters: [{ field: 'who', op: 'sameAs', values: ['nowhere'] }] })),
		).toEqual(['report_field_unknown:nowhere']);
		expect(specProblems('auditLines', spec({ filters: [{ field: 'who', op: 'sameAs', values: [] }] }))).toEqual([
			'report_field_unknown:',
		]);
	});
});

describe('groups of all, any or none (N9)', () => {
	const rows = [
		row({ module: 'catalog', changePercent: 20, time: '23:00', weekday: 'Sat' }),
		row({ module: 'catalog', changePercent: 20, time: '10:00', weekday: 'Sun' }),
		row({ module: 'catalog', changePercent: 20, time: '10:00', weekday: 'Mon' }),
		row({ module: 'accounts', changePercent: 5, time: '23:00', weekday: 'Sun' }),
	];

	it('joins the spec’s own conditions with groups inside, three deep', () => {
		const late = {
			match: 'any' as const,
			filters: [
				{ field: 'time', op: 'timeBetween' as const, values: ['21:00', '07:00'] },
				{ field: 'weekday', op: 'is' as const, values: ['Sun'] },
			],
		};
		expect(
			count(rows, {
				filters: [
					{ field: 'module', op: 'is', values: ['catalog'] },
					{ field: 'changePercent', op: 'gt', values: ['10'] },
				],
				groups: [late],
			}),
		).toBe(2);
		// None of: the same as asked by (every row's who is its asker here), so nothing.
		expect(
			count(rows, {
				groups: [{ match: 'none', filters: [{ field: 'who', op: 'sameAs', values: ['askedBy'] }] }],
			}),
		).toBe(0);
		// Three deep: all of (any of (none of accounts)).
		expect(
			count(rows, {
				groups: [
					{
						match: 'any',
						filters: [],
						groups: [{ match: 'none', filters: [{ field: 'module', op: 'is', values: ['accounts'] }] }],
					},
				],
			}),
		).toBe(3);
	});

	it('reads the spec’s own match, an empty any as everything, and saved reports as all', () => {
		const filters = [
			{ field: 'module', op: 'is' as const, values: ['accounts'] },
			{ field: 'weekday', op: 'is' as const, values: ['Mon'] },
		];
		expect(count(rows, { match: 'any', filters })).toBe(2);
		expect(count(rows, { match: 'none', filters })).toBe(2);
		expect(count(rows, { filters })).toBe(0);
		expect(count(rows, { match: 'any', filters: [] })).toBe(4);
		expect(
			specProblems(
				'auditLines',
				spec({ groups: [{ match: 'all', filters: [{ field: 'nope', op: 'is', values: ['x'] }] }] }),
			),
		).toEqual(['report_field_unknown:nope']);
	});
});
