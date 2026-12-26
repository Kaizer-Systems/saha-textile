import { addDays, monthEnd, monthPlus } from '@saha-textile/core-domain/days';
import { describe, expect, it } from 'vitest';

import {
	askedPill,
	changeWords,
	clockPlus,
	dayChips,
	dayNumber,
	dayOf,
	dayRow,
	daysThrough,
	extraPay,
	firstOf,
	frameFromGrid,
	frameOf,
	fyMonths,
	istClock,
	istMinutes,
	leaveLook,
	leaveRank,
	legendChip,
	legendLeave,
	legendRows,
	minutesBetween,
	monthFoot,
	monthOf,
	monthPanel,
	monthWeeks,
	orgCell,
	payslipBadge,
	personCell,
	phoneCell,
	rateDot,
	recordOf,
	runBadge,
	shiftLine,
	shortDay,
	shortMonth,
	shortPlace,
	shortSeason,
	sixWeeks,
	statusDot,
	tallyPills,
	trackAt,
	trackHours,
	weekCell,
	weekdayOf,
	weeksOf,
	workedPill,
	type OrgOptions,
	type OverviewDay,
	type PersonFrame,
} from './calendar-model';

import type { AttendanceDay, AttendanceMonthGrid, PersonCalendar } from '@saha-textile/contracts';

/** Section 14 (K A): the calendars' days and words, worked out from what the API reads. */

const t = (key: string, params?: Record<string, unknown>) => (params ? `${key}:${JSON.stringify(params)}` : key);
const at = (day: string, ist: string) => new Date(Date.parse(`${day}T${ist}:00+05:30`)).toISOString();
const rec = (day: string, over: Partial<AttendanceDay> = {}): AttendanceDay => ({
	id: `r_${day}`,
	employeeId: 'rina',
	day,
	locationId: 'loc_g',
	status: 'present',
	leaveKey: null,
	inAt: at(day, '10:25'),
	outAt: at(day, '19:38'),
	lateMinutes: 0,
	markedBy: 'adm_rina',
	changedBy: null,
	reason: null,
	pending: null,
	version: 0,
	...over,
});
const set = (day: string, over: Partial<AttendanceDay>) =>
	rec(day, { inAt: null, outAt: null, markedBy: null, changedBy: 'adm_owner', ...over });
const asked = (day: string, pending: Partial<NonNullable<AttendanceDay['pending']>>) =>
	rec(day, {
		inAt: null,
		outAt: null,
		markedBy: null,
		pending: {
			status: 'leave',
			leaveKey: 'CL',
			inAt: null,
			outAt: null,
			reason: 'Wedding',
			askedBy: 'adm_rina',
			askedAt: '2026-12-02T05:00:00.000Z',
			...pending,
		},
	});
const FRAME: PersonFrame = {
	today: '2026-12-02',
	minutesNow: null,
	roll: { joinedOn: '2019-03-11', leftOn: null },
	shift: { start: '10:30', end: '19:30', graceMinutes: 10 },
	offDays: ['2026-11-29', '2026-12-06'],
	holidays: [{ day: '2026-11-24', name: 'Guru Nanak’s birthday' }],
	closures: [{ day: '2026-11-26', reason: 'Stock-taking', paid: true }],
	extraDays: [
		{
			day: '2026-11-22',
			reason: 'Wedding sale',
			rules: [{ pay: { kind: 'comp_off', leaveKey: 'CO', days: 1 }, who: 'all', employeeIds: [] }],
		},
		{ day: '2026-12-20', reason: 'Wedding sale' },
	],
};
const names = new Map([
	['CL', 'Casual leave'],
	['SL', 'Sick leave'],
]);
const overview = (day: string, over: Partial<OverviewDay> = {}): OverviewDay => ({
	day,
	holiday: null,
	closures: [],
	extraDays: [],
	off: false,
	expected: 12,
	in: 11,
	late: 0,
	half: 0,
	absent: 0,
	unmarked: 0,
	asked: 0,
	leave: {},
	...over,
});

describe('the calendars’ days', () => {
	it('counts days, months, weeks (Monday first, six rows) and the financial year', () => {
		expect([
			addDays('2026-11-30', 2),
			weekdayOf('2026-11-30'),
			weekdayOf('2026-12-06'),
			dayNumber('2026-12-02'),
		]).toEqual(['2026-12-02', 0, 6, 2]);
		expect([
			monthOf('2026-12-02'),
			firstOf('2026-02'),
			monthEnd('2028-02'),
			monthPlus('2026-12', 1),
			monthPlus('2026-01', -1),
		]).toEqual(['2026-12', '2026-02-01', '2028-02-29', '2027-01', '2025-12']);
		expect(daysThrough('2026-11-29', '2026-12-01')).toEqual(['2026-11-29', '2026-11-30', '2026-12-01']);
		const october = monthWeeks('2026-10');
		expect([october.length, october[0]?.[0], october.at(-1)?.[6]]).toEqual([5, '2026-09-28', '2026-11-01']);
		expect(weeksOf('2026-12-02', '2026-12-02')).toEqual([daysThrough('2026-11-30', '2026-12-06')]);
		expect(sixWeeks('2026-10').at(-1)).toEqual(['', '', '', '', '', '', '']);
		expect(sixWeeks('2026-11').length).toBe(6);
		expect([fyMonths('2026-12-02')[0], fyMonths('2027-02-01')[11], fyMonths('2026-04-01')[0]]).toEqual([
			'2026-04',
			'2027-03',
			'2026-04',
		]);
	});

	it('names a month short, reads India’s clock, and places a time on the day’s track', () => {
		expect(shortMonth('2026-09', 'September 2026', 'Sept 2026', 'en')).toBe('Sep 2026');
		expect(shortMonth('2026-09', 'সেপ্টেম্বর 2026', 'সেপ 2026', 'bn')).toBe('সেপ 2026');
		expect(istMinutes(new Date('2026-12-02T05:35:00Z'))).toBe(11 * 60 + 5);
		expect(istClock('2026-12-02T05:35:00.000Z')).toBe('11:05');
		expect([trackAt('15:00', 9, 21), trackAt('08:00', 9, 21), trackAt('23:00', 9, 21)]).toEqual([50, 0, 100]);
		expect(trackHours([{ start: '10:30', end: '19:30' }])).toEqual({ from: 9, to: 21 });
		expect(trackHours([{ start: '07:15', end: '22:10' }])).toEqual({ from: 7, to: 23 });
		expect([minutesBetween('10:40', '11:05'), minutesBetween('11:05', '10:40'), clockPlus('10:30', 95)]).toEqual([
			25,
			0,
			'12:05',
		]);
		expect([
			shortDay('2026-10-02'),
			shortPlace('Siliguri store'),
			shortSeason('Wedding season 2026–27'),
			shortSeason('Puja shopping 2026'),
		]).toEqual(['2 Oct', 'Siliguri', 'Wedding season', 'Puja shopping']);
	});
});

describe('the legend and its colours', () => {
	it('gives each leave type its colour, the rest grey; and the calendars’ order of types', () => {
		expect([leaveLook('SL').cls, leaveLook('XX')]).toEqual([
			'cal-lv-sl',
			{ cls: 'bg-secondary', colour: '#6c757d' },
		]);
		expect([leaveRank('CL'), leaveRank('ML'), leaveRank('XX')]).toEqual([0, 5, 6]);
		const types = [
			{ key: 'EL', name: 'Earned leave', onRequest: false },
			{ key: 'ZZ', name: 'Zed', onRequest: false },
			{ key: 'AA', name: 'Aye', onRequest: false },
			{ key: 'ML', name: 'Maternity leave', onRequest: true },
			{ key: 'CL', name: 'Casual leave', onRequest: false },
		];
		expect(legendLeave(types, new Set())).toEqual(['leave:CL', 'leave:EL', 'leave:AA', 'leave:ZZ']);
		expect(legendLeave(types, new Set(['ML']))).toContain('leave:ML');
	});

	it('makes chips: a kind’s words and swatch, a leave type by its name, the lock and the change mark as icons', () => {
		expect(legendChip('present', names, t)).toEqual({
			kind: 'present',
			words: 'cal_kind_present',
			swatch: 'background:#198754',
		});
		expect(legendChip('leave:CL', names, t)).toEqual({
			kind: 'leave:CL',
			words: 'Casual leave',
			swatch: 'background:#0dcaf0',
		});
		expect(legendChip('leave:XX', names, t).words).toBe('XX');
		expect([legendChip('locked', names, t).swatch, legendChip('change', names, t).swatch]).toEqual([
			'locked',
			'change',
		]);
	});

	it('puts a short legend on one row, a long one in labelled rows (not worked beside worked)', () => {
		expect(legendRows(['present', 'late'], names, t)).toEqual([{ label: '', items: expect.any(Array) }]);
		const rows = legendRows(
			['present', 'extra', 'absent', 'unmarked', 'leave:CL', 'asked', 'off', 'holiday', 'locked'],
			names,
			t,
		);
		expect(rows.map((r) => r.label)).toEqual(['cal_group_worked', 'cal_group_leave', 'cal_group_days']);
		expect(rows[0]?.items.map((i) => ('label' in i ? `[${i.label}]` : i.kind))).toEqual([
			'present',
			'extra',
			'[cal_group_not_worked]',
			'absent',
			'unmarked',
		]);
		// Without worked days, not worked has a row of its own.
		const alone = legendRows(
			['absent', 'unmarked', 'leave:CL', 'leave:SL', 'asked', 'change', 'off', 'holiday', 'today'],
			names,
			t,
		);
		expect(alone.map((r) => r.label)).toEqual(['cal_group_not_worked', 'cal_group_leave', 'cal_group_days']);
	});
});

describe('the organisation calendar’s cells (P01, P10)', () => {
	const o: OrgOptions = {
		today: '2026-12-02',
		lockedMonths: new Set(['2026-10']),
		bands: [{ id: 's', name: 'Puja shopping 2026', from: '2026-09-23', to: '2026-10-21' }],
		places: new Map([
			['loc_g', 'Gariahat store'],
			['loc_s', 'Siliguri store'],
		]),
		sales: new Map([
			['2026-10-18', 390_000],
			['2026-10-05', 125_000],
		]),
		maxSales: 390_000,
		month: '2026-10',
		from: '2026-09-28',
		to: '2026-11-01',
	};

	it('counts a past day: in of those expected with its bar, leave and absences, days with no answer, the sales mark', () => {
		const c = orgCell(
			'2026-10-05',
			overview('2026-10-05', { in: 10, leave: { CL: 1 }, absent: 1, unmarked: 1 }),
			o,
			t,
		);
		expect(c).toMatchObject({
			num: 5,
			other: false,
			cls: 'cal-has-sales',
			ks: '',
			lock: true,
			band: true,
			bandLabel: null,
			counted: { inn: 10, of: 12, rate: 83, bar: 'bg-warning', unmarked: 1 },
			roster: null,
			sales: { height: 32, title: 'cal_sales_title:{"v":"1.25"}' },
			busy: false,
		});
		expect(c.counted?.chips).toEqual([
			{ cls: 'bg-info text-dark', text: 'CL 1', kind: 'leave:CL' },
			{ cls: 'bg-danger', text: 'cal_absent_letter 1', kind: 'absent' },
		]);
		expect(orgCell('2026-10-06', overview('2026-10-06', { in: 12 }), o, t).counted?.bar).toBe('bg-success');
		expect(orgCell('2026-10-07', overview('2026-10-07', { in: 6 }), o, t).counted?.bar).toBe('bg-danger');
		// A busy day short of staff: the tallest sales with under 90% in.
		const busy = orgCell(
			'2026-10-18',
			overview('2026-10-18', {
				in: 10,
				extraDays: [
					{ locationId: 'loc_g', reason: 'Rush', rules: [] },
					{ locationId: 'loc_x', reason: 'Rush', rules: [] },
				],
			}),
			o,
			t,
		);
		expect([busy.busy, busy.extra, busy.sales?.height]).toEqual([true, 'Gariahat, ', 100]);
	});

	it('marks holidays, weekly offs, closures, today and days to come, the season band’s label and other months', () => {
		const holiday = orgCell(
			'2026-10-02',
			overview('2026-10-02', { holiday: 'Gandhi Jayanti', off: true, expected: 0 }),
			o,
			t,
		);
		expect([holiday.cls, holiday.ks, holiday.holiday, holiday.off, holiday.counted]).toEqual([
			'table-info cal-has-sales',
			'holiday',
			'Gandhi Jayanti',
			false,
			null,
		]);
		const off = orgCell('2026-10-04', overview('2026-10-04', { off: true, expected: 0 }), o, t);
		expect([off.cls, off.ks, off.off]).toEqual(['table-secondary cal-has-sales', 'off', true]);
		const closed = orgCell(
			'2026-10-31',
			overview('2026-10-31', {
				closures: [
					{ locationId: 'loc_s', reason: 'Bandh', paid: true },
					{ locationId: 'loc_x', reason: 'Bandh', paid: true },
				],
			}),
			o,
			t,
		);
		expect(closed.closures).toEqual(['cal_closed_at:{"place":"Siliguri"}', 'cal_closed_at:{"place":""}']);
		const first = orgCell('2026-10-01', overview('2026-10-01'), o, t);
		expect(first.bandLabel?.name).toBe('Puja shopping 2026');
		const other = orgCell('2026-09-28', overview('2026-09-28'), o, t);
		expect([other.other, other.cls, other.lock, other.sales, other.bandLabel]).toEqual([
			true,
			'cal-other',
			false,
			null,
			null,
		]);
		const custom = { ...o, month: null, from: '2026-10-05', to: '2026-10-10', sales: null, bands: [] };
		expect([
			orgCell('2026-10-04', undefined, custom, t).other,
			orgCell('2026-10-11', undefined, custom, t).other,
			orgCell('2026-10-06', undefined, custom, t).other,
		]).toEqual([true, true, false]);
		const later = { ...o, month: '2026-12' };
		expect(orgCell('2026-12-02', overview('2026-12-02', { in: 2, expected: 6 }), later, t)).toMatchObject({
			cls: 'cal-today cal-has-sales',
			ks: 'today',
		});
		expect(orgCell('2026-12-05', overview('2026-12-05', { expected: 6 }), later, t)).toMatchObject({
			ks: 'upcoming',
			roster: 6,
			counted: null,
		});
		expect(orgCell('2026-10-08', undefined, o, t)).toMatchObject({
			holiday: null,
			closures: [],
			extra: null,
			counted: null,
			roster: null,
			sales: { height: 0 },
		});
		expect(orgCell('2026-10-08', undefined, { ...o, maxSales: 0 }, t).sales?.height).toBe(0);
	});

	it('sums the month for its panel: the rate, leave by type, days not marked, extra days, closures, holidays', () => {
		const days = [
			overview('2026-10-01', { in: 12, leave: { CL: 1 } }),
			overview('2026-10-02', { holiday: 'Gandhi Jayanti', expected: 0, in: 0 }),
			overview('2026-10-18', {
				in: 10,
				expected: 10,
				leave: { CL: 1, SL: 2 },
				extraDays: [
					{
						locationId: 'loc_g',
						reason: 'Puja rush',
						rules: [{ pay: { kind: 'multiple', times: 2 }, who: 'all', employeeIds: [] }],
					},
					{ locationId: 'loc_s', reason: 'Puja rush', rules: [] },
				],
			}),
			overview('2026-10-31', {
				unmarked: 1,
				closures: [{ locationId: 'loc_s', reason: 'Town bandh', paid: true }],
			}),
			overview('2026-11-01', { closures: [{ locationId: 'loc_g', reason: 'Flood', paid: false }] }),
			overview('2026-12-20', {
				expected: 6,
				in: 0,
				extraDays: [{ locationId: 'loc_g', reason: 'Wedding sale', rules: [] }],
			}),
			overview('2026-11-02'),
		];
		const places = new Map([
			['loc_g', 'Gariahat store'],
			['loc_s', 'Siliguri store'],
		]);
		const oct = monthPanel(days, '2026-10', '2026-12-02', places, t);
		expect(oct).toEqual({
			rate: 97,
			leave: [
				{ cls: 'bg-info text-dark', text: 'CL 2' },
				{ cls: 'cal-lv-sl', text: 'SL 2' },
			],
			unmarked: 1,
			extra: ['18 Oct · Gariahat, Siliguri · Puja rush · cal_n_worked:{"n":10} · cal_paid_times:{"n":2}'],
			closed: ['31 Oct · Siliguri · Town bandh · cal_paid'],
			holidays: ['2 Oct Gandhi Jayanti'],
		});
		expect(monthPanel(days, '2026-11', '2026-12-02', new Map(), t).closed).toEqual([
			'1 Nov ·  · Flood · cal_unpaid',
		]);
		expect(monthPanel(days, '2026-12', '2026-12-02', places, t)).toMatchObject({
			rate: 0,
			extra: ['20 Dec · Gariahat · Wedding sale'],
		});
	});

	it('words what an extra day pays: a multiple, a fixed sum, a share of a day’s pay, a day off earned', () => {
		const rule = (pay: Parameters<typeof extraPay>[0][number]['pay'], who: 'all' | 'only' = 'all') => ({
			pay,
			who,
			employeeIds: [],
		});
		expect(
			extraPay([rule({ kind: 'fixed', amountINR: 1500 }, 'only'), rule({ kind: 'multiple', times: 2 })], t),
		).toBe('cal_paid_times:{"n":2}');
		expect(extraPay([rule({ kind: 'fixed', amountINR: 1500 }, 'only')], t)).toBe('cal_paid_fixed:{"n":"1,500"}');
		expect(extraPay([rule({ kind: 'percent', percent: 150 })], t)).toBe('cal_paid_percent:{"n":150}');
		expect(extraPay([rule({ kind: 'comp_off', leaveKey: 'CO', days: 1 })], t)).toBe('cal_earns:{"key":"CO","n":1}');
		expect(extraPay([], t)).toBe('');
	});
});

describe('the quarter’s and year’s dots (P05, P06)', () => {
	it('colours a past day by the share who came in, or the share on leave', () => {
		const d = (over: Partial<OverviewDay>) => overview('2026-10-05', over);
		expect(rateDot('2026-10-05', d({ in: 12 }), '2026-12-02', 'rate', t)).toMatchObject({
			cls: 'cal-dot-r1',
			ks: 'present',
			title: '5 Oct · cal_rate_in:{"n":100}',
		});
		expect(rateDot('2026-10-05', d({ in: 11 }), '2026-12-02', 'rate', t).cls).toBe('cal-dot-r2');
		expect(rateDot('2026-10-05', d({ in: 10 }), '2026-12-02', 'rate', t).cls).toBe('cal-dot-r3');
		expect(rateDot('2026-10-05', d({ in: 9 }), '2026-12-02', 'rate', t).cls).toBe('cal-dot-r4');
		expect(rateDot('2026-10-05', d({ leave: { CL: 1, SL: 1 } }), '2026-12-02', 'leave', t)).toMatchObject({
			cls: 'cal-dot-l1',
			ks: 'leave',
		});
		expect(rateDot('2026-10-05', d({ leave: { CL: 1 } }), '2026-12-02', 'leave', t).cls).toBe('cal-dot-l2');
		expect(rateDot('2026-10-05', d({ leave: { CL: 1 }, expected: 40 }), '2026-12-02', 'leave', t).cls).toBe(
			'cal-dot-l3',
		);
		expect(rateDot('2026-10-05', d({}), '2026-12-02', 'leave', t).cls).toBe('cal-dot-l4');
	});

	it('marks holidays, today, days to come, weekly offs and days the company closed everywhere', () => {
		expect(
			rateDot('2026-10-02', overview('2026-10-02', { holiday: 'Gandhi Jayanti' }), '2026-12-02', 'rate', t),
		).toMatchObject({ cls: 'cal-dot-holiday', title: '2 Oct · Gandhi Jayanti' });
		expect(rateDot('2026-12-02', overview('2026-12-02'), '2026-12-02', 'rate', t).ks).toBe('today');
		expect(rateDot('2026-12-06', overview('2026-12-06', { off: true }), '2026-12-02', 'rate', t).ks).toBe(
			'off upcoming',
		);
		expect(rateDot('2026-12-05', overview('2026-12-05'), '2026-12-02', 'rate', t)).toEqual({
			cls: 'cal-dot-up',
			ks: 'upcoming',
			title: '5 Dec',
		});
		expect(rateDot('2026-10-04', undefined, '2026-12-02', 'rate', t).cls).toBe('cal-dot-off');
		expect(rateDot('2026-10-04', overview('2026-10-04', { off: true }), '2026-12-02', 'rate', t).cls).toBe(
			'cal-dot-off',
		);
		expect(rateDot('2026-10-04', overview('2026-10-04', { expected: 0 }), '2026-12-02', 'rate', t).cls).toBe(
			'cal-dot-off',
		);
		expect(
			rateDot(
				'2026-10-31',
				overview('2026-10-31', { expected: 0, closures: [{ locationId: 'l', reason: 'x', paid: true }] }),
				'2026-12-02',
				'rate',
				t,
			).cls,
		).toBe('cal-dot-closed');
	});

	it('sums a month under its mini month: so far for the month running; the run’s state, locked or not', () => {
		const days = [
			overview('2026-10-01', { leave: { CL: 1 } }),
			overview('2026-10-02', { in: 12 }),
			overview('2026-12-01'),
			overview('2026-12-02'),
			overview('2026-12-03'),
		];
		expect(
			monthFoot(
				days,
				'2026-10',
				'2026-12-02',
				{ month: '2026-10', locked: true, run: 'paid', paidOn: '2026-11-07' },
				t,
			),
		).toEqual({
			text: 'cal_q_in:{"rate":96,"n":1}',
			badge: { cls: 'bg-success', text: 'cal_run_paid' },
			lock: true,
		});
		expect(monthFoot(days, '2026-12', '2026-12-02', undefined, t)).toEqual({
			text: 'cal_q_progress:{"n":2,"of":3}',
			badge: { cls: 'bg-light text-dark border', text: 'cal_run_none' },
			lock: false,
		});
		expect([runBadge('posted', t).text, runBadge('approved', t).text, runBadge('draft', t).text]).toEqual([
			'cal_run_posted',
			'cal_run_approved',
			'cal_run_draft',
		]);
		expect([payslipBadge('paid', t).text, payslipBadge('posted', t).text, payslipBadge(null, t).text]).toEqual([
			'cal_payslip_paid',
			'cal_payslip_posted',
			'cal_run_none',
		]);
	});
});

describe('one person’s day (P07, P07b, P07c)', () => {
	const cell = (day: string, record: AttendanceDay | null, frame = FRAME, month = '2026-11') =>
		personCell(day, month, record, frame, new Set(['2026-11']), names, t, 'Subhajit Mondal');

	it('draws a worked day with its times: on time, late, left early, half, absent, in without a mark out', () => {
		expect(cell('2026-11-02', rec('2026-11-02'))).toMatchObject({
			cls: '',
			ks: 'present',
			lock: true,
			pill: { cls: 'bg-success', text: 'cal_present' },
			lines: ['10:25–19:38'],
		});
		expect(cell('2026-11-05', rec('2026-11-05', { lateMinutes: 31 })).pill).toEqual({
			cls: 'bg-success cal-late',
			text: 'cal_late_n:{"n":31}',
		});
		expect(cell('2026-11-04', rec('2026-11-04', { outAt: at('2026-11-04', '18:50') })).pill?.text).toBe(
			'cal_early_n:{"n":40}',
		);
		expect(cell('2026-11-06', rec('2026-11-06', { status: 'half' })).pill?.text).toBe('cal_half_day');
		expect(cell('2026-11-19', set('2026-11-19', { status: 'absent' }))).toMatchObject({
			ks: 'absent',
			pill: { text: 'cal_absent' },
			lines: [],
		});
		expect(cell('2026-11-18', rec('2026-11-18', { status: 'incomplete', outAt: null }))).toMatchObject({
			ks: 'half',
			pill: { text: 'cal_no_out' },
			lines: ['10:25–'],
		});
		// Today, still at work: "10:52 –".
		expect(
			cell(
				'2026-12-02',
				rec('2026-12-02', {
					status: 'incomplete',
					outAt: null,
					inAt: at('2026-12-02', '10:52'),
					lateMinutes: 12,
				}),
				FRAME,
				'2026-12',
			),
		).toMatchObject({
			cls: 'cal-today',
			ks: 'late today',
			lines: ['10:52 –'],
			lock: false,
		});
		expect(workedPill({ ...dayOf('2026-11-24', null, FRAME) }, t)).toBeNull();
	});

	it('draws leave by type (half included), leave asked and waiting, a change asked on a day with no answer', () => {
		expect(cell('2026-11-16', set('2026-11-16', { status: 'leave', leaveKey: 'CL' }))).toMatchObject({
			ks: 'leave:CL',
			pill: { cls: 'bg-info text-dark', text: 'CL' },
			lines: ['Casual leave'],
		});
		expect(cell('2026-11-16', set('2026-11-16', { status: 'half', leaveKey: 'XX' })).pill?.text).toBe('½ XX');
		expect(cell('2026-11-16', set('2026-11-16', { status: 'leave' })).lines).toEqual(['']);
		expect(
			cell('2026-12-07', set('2026-12-07', { status: 'leave', leaveKey: 'CL' }), FRAME, '2026-12'),
		).toMatchObject({ cls: 'cal-upcoming', lines: ['Casual leave · cal_approved'] });
		expect(cell('2026-12-09', asked('2026-12-09', { status: 'half' }), FRAME, '2026-12')).toMatchObject({
			ks: 'asked upcoming',
			pill: { cls: 'cal-asked', text: '½ CL', colour: '#0dcaf0', icon: 'ri-time-line' },
			lines: ['cal_waiting'],
		});
		const change = asked('2026-12-01', {
			status: 'present',
			leaveKey: null,
			inAt: at('2026-12-01', '10:20'),
			outAt: at('2026-12-01', '19:40'),
		});
		expect(cell('2026-12-01', change, FRAME, '2026-12')).toMatchObject({
			ks: 'unmarked change',
			pill: { cls: 'cal-unmarked', text: 'cal_kind_unmarked' },
			badge: 'cal_change_asked_title:{"what":"cal_st_present, cal_in_time:{\\"time\\":\\"10:20\\"}, cal_out_time:{\\"time\\":\\"19:40\\"}","who":"Subhajit Mondal"}',
		});
		expect(cell('2026-12-01', null, FRAME, '2026-12')).toMatchObject({ ks: 'unmarked', badge: null });
		expect(
			cell('2026-12-04', asked('2026-12-04', { status: 'absent', leaveKey: null }), FRAME, '2026-12'),
		).toMatchObject({ ks: 'change upcoming', pill: null });
		expect(cell('2026-12-04', null, FRAME, '2026-12')).toMatchObject({ ks: 'upcoming', pill: null, lines: [] });
	});

	it('draws weekly offs, holidays, closures, extra days worked and to come, days before joining, other months', () => {
		expect(cell('2026-11-29', null)).toMatchObject({ cls: 'table-secondary', ks: 'off', lines: ['cal_kind_off'] });
		expect(cell('2026-11-24', null)).toMatchObject({
			cls: 'table-info',
			head: { icon: 'ri-flag-line', text: 'Guru Nanak’s birthday', cls: 'fw-semibold' },
		});
		expect(cell('2026-11-24', set('2026-11-24', { status: 'holiday' })).head?.text).toBe('Guru Nanak’s birthday');
		expect(
			personCell(
				'2026-11-23',
				'2026-11',
				set('2026-11-23', { status: 'holiday' }),
				FRAME,
				new Set(),
				names,
				t,
				'',
			).head?.text,
		).toBe('cal_kind_holiday');
		expect(cell('2026-11-26', null)).toMatchObject({
			cls: 'table-primary',
			head: { text: 'cal_kind_closed' },
			lines: ['Stock-taking · cal_paid'],
		});
		const unpaid = { ...FRAME, closures: [{ day: '2026-11-26', reason: 'Flood', paid: false }] };
		expect(cell('2026-11-26', null, unpaid).lines).toEqual(['Flood · cal_unpaid']);
		expect(cell('2026-11-22', rec('2026-11-22'))).toMatchObject({
			cls: 'table-light',
			ks: 'extra',
			pill: { text: 'cal_worked' },
			lines: ['10:25–19:38 · cal_earns:{"key":"CO","n":1}'],
		});
		expect(cell('2026-12-20', rec('2026-12-20', { inAt: null, outAt: null }), FRAME, '2026-12').lines).toEqual([
			'',
		]);
		expect(cell('2026-12-20', null, FRAME, '2026-12')).toMatchObject({
			cls: 'table-light cal-upcoming',
			ks: 'extra upcoming',
			head: { text: 'cal_extra_day' },
			lines: ['Wedding sale'],
		});
		const joiner = { ...FRAME, roll: { joinedOn: '2026-11-16', leftOn: null } };
		expect(cell('2026-11-02', null, joiner)).toMatchObject({
			cls: 'cal-not-employed',
			ks: 'not_employed',
			lines: ['cal_not_employed'],
		});
		expect(cell('2026-10-31', null, FRAME)).toMatchObject({ other: true, lock: false });
	});

	it('words a change asked, and builds a person’s frame from their calendar or their store’s month', () => {
		expect(
			changeWords(
				{ status: 'absent', leaveKey: null, inAt: null, outAt: null, reason: 'x', askedBy: 'a', askedAt: 'b' },
				t,
			),
		).toBe('cal_st_absent');
		const cal = {
			today: '2026-12-02',
			employee: {
				joinedOn: '2019-03-11',
				leftOn: null,
				shift: { key: 'DAY', name: 'Day shift', start: '10:30', end: '19:30', graceMinutes: 10 },
			},
			offDays: [],
			holidays: [],
			closures: [],
			extraDays: [],
		} as unknown as PersonCalendar;
		expect(frameOf(cal, 600)).toMatchObject({ today: '2026-12-02', minutesNow: 600, shift: { start: '10:30' } });
		const grid = {
			today: '2026-12-02',
			offDays: [],
			holidays: [],
			closures: [],
			extraDays: [],
		} as unknown as AttendanceMonthGrid;
		const person = {
			employeeId: 'e',
			name: 'n',
			days: [rec('2026-12-01')],
		} as unknown as AttendanceMonthGrid['people'][number];
		expect(frameFromGrid(grid, person, null)).toMatchObject({
			roll: { joinedOn: '0000-01-01', leftOn: null },
			shift: { start: '10:00', end: '19:00', graceMinutes: 0 },
		});
		expect(
			frameFromGrid(
				{ ...grid, today: undefined } as never,
				{
					...person,
					joinedOn: '2020-01-01',
					leftOn: '2026-12-31',
					shift: { key: null, name: '', start: '09:00', end: '18:00', graceMinutes: 15 },
				},
				5,
			),
		).toMatchObject({
			today: '',
			minutesNow: 5,
			roll: { joinedOn: '2020-01-01', leftOn: '2026-12-31' },
			shift: { start: '09:00' },
		});
		expect([recordOf(person, '2026-12-01')?.day, recordOf(person, '2026-12-02')]).toEqual(['2026-12-01', null]);
		expect([
			shiftLine(undefined),
			shiftLine({ name: 'Day shift', start: '10:30', end: '19:30' }),
			shiftLine({ name: '', start: '9:00', end: '18:00' }),
		]).toEqual(['', 'Day 10:30–19:30', '9:00–18:00']);
		expect(askedPill('EL', false)).toEqual({
			cls: 'cal-asked',
			text: 'EL',
			colour: '#0d6efd',
			icon: 'ri-time-line',
		});
		expect(tallyPills({ leave: {}, absent: 0 }, t)).toEqual([]);
	});

	it('draws a person’s year: a dot per day by status (P08)', () => {
		const dot = (day: string, record: AttendanceDay | null) => statusDot(day, record, FRAME);
		expect(dot('2026-12-02', null)).toEqual({ cls: 'cal-today cal-dot-today', colour: null, ks: 'today' });
		expect(dot('2026-11-16', set('2026-11-16', { status: 'leave', leaveKey: 'SL' }))).toEqual({
			cls: 'cal-dot-leave',
			colour: '#6f42c1',
			ks: 'leave:SL',
		});
		expect(dot('2026-11-16', set('2026-11-16', { status: 'leave' })).ks).toBe('leave:');
		expect(dot('2026-12-09', asked('2026-12-09', {}))).toEqual({
			cls: 'cal-dot-asked',
			colour: '#0dcaf0',
			ks: 'asked',
		});
		expect(dot('2026-11-22', rec('2026-11-22')).cls).toBe('cal-dot-extra');
		expect(dot('2026-11-18', rec('2026-11-18', { status: 'incomplete', outAt: null })).cls).toBe('cal-dot-half');
		expect(statusDot('2026-10-01', null, { ...FRAME, roll: { joinedOn: '2026-11-16', leftOn: null } }).cls).toBe(
			'cal-dot-off',
		);
		expect(dot('2026-11-05', rec('2026-11-05', { lateMinutes: 3 })).cls).toBe('cal-dot-late');
		expect(dot('2026-12-01', null).cls).toBe('cal-dot-unmarked');
	});
});

describe('the week roster and the day (P02, P03, P04)', () => {
	const week = (day: string, record: AttendanceDay | null, frame = FRAME, locked = false) =>
		weekCell(day, record, frame, locked, names, t);
	const now = { ...FRAME, minutesNow: 11 * 60 + 5 };

	it('draws a week’s cells: marks with times, leave, asks, offs, holidays, closures, extra days, today and to come', () => {
		expect(week('2026-11-30', rec('2026-11-30'), FRAME, true)).toMatchObject({
			cls: '',
			ks: 'present',
			pill: { text: 'cal_present' },
			lines: ['10:25–19:38'],
			lock: true,
			open: true,
		});
		expect(week('2026-11-30', set('2026-11-30', { status: 'absent' }))).toMatchObject({ ks: 'absent', lines: [] });
		expect(week('2026-12-06', null)).toMatchObject({
			cls: 'text-center table-secondary cal-upcoming',
			ks: 'off upcoming',
			pill: { text: 'cal_kind_off' },
		});
		expect(week('2026-11-29', null)).toMatchObject({ cls: 'text-center table-secondary', ks: 'off' });
		expect(week('2026-11-24', null)).toMatchObject({
			cls: 'table-info',
			ks: 'holiday',
			lines: ['Guru Nanak’s birthday'],
		});
		expect(week('2026-11-23', set('2026-11-23', { status: 'holiday' })).lines).toEqual(['']);
		expect(week('2026-11-26', null)).toMatchObject({ cls: 'table-primary', ks: 'closed' });
		expect(week('2026-11-16', set('2026-11-16', { status: 'half', leaveKey: 'SL' }), FRAME, true)).toMatchObject({
			ks: 'leave:SL',
			pill: { text: '½ SL' },
			lines: ['Sick leave'],
			lock: true,
		});
		expect(week('2026-12-07', set('2026-12-07', { status: 'leave' }))).toMatchObject({
			cls: 'cal-upcoming',
			ks: 'leave:',
			lines: [''],
		});
		expect(week('2026-12-09', asked('2026-12-09', {}))).toMatchObject({
			cls: 'cal-upcoming',
			ks: 'asked',
			lines: ['cal_waiting'],
		});
		expect(week('2026-12-01', asked('2026-12-01', {}))).toMatchObject({ cls: '', ks: 'asked' });
		expect(week('2026-12-20', null)).toMatchObject({ cls: 'table-light cal-upcoming', ks: 'extra' });
		expect(week('2026-11-22', null)).toMatchObject({ cls: 'table-light', ks: 'extra' });
		expect(week('2026-12-03', null)).toMatchObject({ cls: 'cal-upcoming', ks: 'upcoming', lines: ['10:30–19:30'] });
		expect(week('2026-12-02', null, { ...FRAME, minutesNow: 10 * 60 })).toMatchObject({
			cls: 'cal-today cal-upcoming',
			ks: 'upcoming today',
			lines: ['cal_starts:{"time":"10:30"}'],
		});
		expect(week('2026-12-02', null, now)).toMatchObject({
			cls: 'cal-today',
			ks: 'unmarked',
			lines: ['cal_shift_at:{"time":"10:30"}'],
		});
		expect(week('2026-12-01', null)).toMatchObject({ ks: 'unmarked', lines: [] });
		expect(
			week(
				'2026-12-02',
				rec('2026-12-02', { status: 'incomplete', outAt: null, inAt: at('2026-12-02', '10:35') }),
				now,
			),
		).toMatchObject({ pill: { text: 'cal_in' }, lines: ['10:35 –'] });
		expect(
			week(
				'2026-12-02',
				rec('2026-12-02', {
					status: 'incomplete',
					outAt: null,
					inAt: at('2026-12-02', '10:52'),
					lateMinutes: 12,
				}),
				now,
			).pill?.text,
		).toBe('cal_late_n:{"n":12}');
		expect(week('2026-12-02', set('2026-12-02', { status: 'present' }), now)).toMatchObject({
			pill: { text: 'cal_in' },
			lines: [],
		});
		expect(week('2026-11-02', null, { ...FRAME, roll: { joinedOn: '2026-11-16', leftOn: null } })).toMatchObject({
			ks: 'not_employed',
			open: false,
		});
	});

	it('lays out a day’s timeline row: not marked, in on time or late, starting later, on leave, absent, a day off', () => {
		const person = (days: AttendanceDay[], over: Partial<AttendanceMonthGrid['people'][number]> = {}) =>
			({
				employeeId: 'rina',
				name: 'Rina Das',
				code: 'ST-002',
				days,
				shift: { key: 'DAY', name: 'Day shift', start: '10:30', end: '19:30', graceMinutes: 10 },
				...over,
			}) as AttendanceMonthGrid['people'][number];
		const row = (days: AttendanceDay[], day = '2026-12-02', frame = now, over = {}) =>
			dayRow(person(days, over), 'loc_g', day, frame, '11:05', { from: 9, to: 21 }, names, t);
		expect(row([])).toMatchObject({
			order: 0,
			rowCls: 'cal-row-unmarked',
			sub: 'ST-002 · Day 10:30–19:30',
			line: 'cal_past_start:{"n":25}',
			actions: 'mark',
			word: { text: 'cal_kind_unmarked' },
		});
		expect(row([], '2026-12-01').line).toBe('');
		const late = row([
			rec('2026-12-02', { status: 'incomplete', outAt: null, inAt: at('2026-12-02', '10:52'), lateMinutes: 12 }),
		]);
		expect(late).toMatchObject({
			order: 1,
			line: 'cal_in_at:{"time":"10:52"}',
			actions: 'change',
			times: '10:52–',
			pill: { text: 'cal_late_n:{"n":12}' },
		});
		expect(late.late?.left).toBeCloseTo(trackAt('10:40', 9, 21));
		expect(late.worked?.width).toBeCloseTo(trackAt('11:05', 9, 21) - trackAt('10:52', 9, 21));
		const onTime = row([rec('2026-12-02', { status: 'incomplete', outAt: null, inAt: at('2026-12-02', '10:35') })]);
		expect(onTime).toMatchObject({
			pill: { text: 'cal_in_n:{"time":"10:35"}' },
			line: 'cal_on_time',
			late: null,
			word: { text: 'cal_present' },
		});
		expect(row([rec('2026-11-30')], '2026-11-30', FRAME)).toMatchObject({
			line: '10:25–19:38',
			times: '10:25–19:38',
		});
		expect(row([rec('2026-11-30', { status: 'half' })], '2026-11-30', FRAME).line).toBe('10:25–19:38');
		expect(row([rec('2026-11-30', { status: 'half', outAt: null })], '2026-11-30', FRAME)).toMatchObject({
			worked: null,
			line: 'cal_on_time',
		});
		expect(row([], '2026-12-02', { ...now, minutesNow: 10 * 60 })).toMatchObject({
			order: 2,
			rowCls: 'cal-upcoming',
			line: 'cal_starts_at:{"time":"10:30"}',
			shift: { faded: 0.5 },
		});
		expect(row([set('2026-12-02', { status: 'leave', leaveKey: 'SL' })])).toMatchObject({
			ks: 'leave:SL',
			rowCls: 'text-muted',
			pill: { text: 'SL · Sick leave' },
			line: 'cal_approved',
			shift: { faded: 0.25 },
		});
		expect(row([set('2026-12-02', { status: 'leave' })]).pill?.text).toBe(' · ');
		expect(row([set('2026-12-02', { status: 'leave', leaveKey: 'XX' })]).pill?.text).toBe('XX · XX');
		expect(row([set('2026-11-30', { status: 'absent' })], '2026-11-30', FRAME)).toMatchObject({
			actions: 'change',
			pill: { text: 'cal_absent' },
		});
		expect(row([], '2026-11-29', FRAME)).toMatchObject({
			rowCls: 'text-muted',
			line: 'cal_kind_off',
			actions: 'none',
		});
		expect(row([set('2026-11-30', { status: 'present' })], '2026-11-30', FRAME).line).toBe('cal_kind_present');
		expect(row([], '2026-12-02', now, { code: undefined, shift: undefined }).sub).toBe('');
	});

	it('puts the day’s chips over the timeline: in of those expected, not marked, leave by type, starting later', () => {
		const base = {
			employeeId: 'e',
			locationId: 'l',
			name: 'n',
			sub: '',
			rowCls: '',
			shift: { left: 0, width: 0, faded: 1 },
			worked: null,
			late: null,
			tick: null,
			pill: null,
			word: null,
			line: '',
			times: '',
			hours: '',
			actions: 'none' as const,
		};
		const rows = [
			{ ...base, order: 0, ks: 'unmarked' },
			{ ...base, order: 1, ks: 'present' },
			{ ...base, order: 2, ks: 'upcoming' },
			{ ...base, order: 3, ks: 'leave:SL' },
			{ ...base, order: 3, ks: 'leave:SL' },
			{ ...base, order: 3, ks: 'absent' },
			{ ...base, order: 3, ks: 'off' },
		];
		expect(dayChips(rows, t)).toEqual([
			{ cls: 'bg-success', text: 'cal_in_of:{"in":1,"of":6}' },
			{ cls: 'cal-unmarked', text: 'cal_n_not_marked:{"n":1}' },
			{ cls: 'cal-lv-sl', text: 'SL 2' },
			{ cls: 'bg-light text-dark border', text: 'cal_n_later:{"n":1}' },
		]);
		expect(dayChips([{ ...base, order: 1, ks: 'present' }], t)).toEqual([
			{ cls: 'bg-success', text: 'cal_in_of:{"in":1,"of":1}' },
		]);
	});
});

describe('My calendar on a phone (P09)', () => {
	const phone = (day: string, record: AttendanceDay | null, frame = FRAME) =>
		phoneCell(day, '2026-12', record, frame);

	it('draws each kind small: P, late minutes, ½, A, the leave, leave asked, not marked with a change asked', () => {
		expect(phone('2026-11-30', rec('2026-11-30'))).toMatchObject({
			cls: 'cal-other',
			ks: 'present',
			pill: { cls: 'bg-success', text: 'P' },
		});
		expect(phone('2026-12-01', rec('2026-12-01', { outAt: at('2026-12-01', '18:50') })).pill?.cls).toBe(
			'bg-success cal-early',
		);
		expect(
			phone('2026-12-02', rec('2026-12-02', { status: 'incomplete', outAt: null, lateMinutes: 12 })),
		).toMatchObject({ cls: 'cal-today', pill: { cls: 'bg-success cal-late', text: '+12' } });
		expect(phone('2026-12-01', rec('2026-12-01', { status: 'half' })).pill?.text).toBe('½');
		expect(phone('2026-11-18', rec('2026-11-18', { status: 'incomplete', outAt: null })).pill?.text).toBe('½');
		expect(phone('2026-12-01', set('2026-12-01', { status: 'absent' })).pill?.text).toBe('A');
		expect(phone('2026-12-07', set('2026-12-07', { status: 'leave', leaveKey: 'CL' }))).toMatchObject({
			cls: 'cal-upcoming',
			ks: 'leave:CL',
			leaveKey: 'CL',
			pill: { text: 'CL' },
		});
		expect(phone('2026-12-07', set('2026-12-07', { status: 'half', leaveKey: null }))).toMatchObject({
			ks: 'half',
			pill: { text: '½' },
		});
		expect(phone('2026-12-07', set('2026-12-07', { status: 'half', leaveKey: 'SL' }))).toMatchObject({
			ks: 'leave:SL',
			pill: { text: '½SL' },
		});
		expect(phone('2026-12-07', set('2026-12-07', { status: 'leave', leaveKey: null }))).toMatchObject({
			ks: 'leave:',
			leaveKey: null,
			pill: { cls: 'bg-secondary', text: '' },
		});
		expect(phone('2026-12-09', asked('2026-12-09', { status: 'half' }))).toMatchObject({
			ks: 'asked',
			leaveKey: 'CL',
			pill: { cls: 'cal-asked', text: '½CL', colour: '#0dcaf0' },
		});
		expect(phone('2026-12-18', asked('2026-12-18', {})).pill?.text).toBe('CL');
		const change = asked('2026-12-01', { status: 'present', leaveKey: null });
		expect(phone('2026-12-01', change)).toMatchObject({
			ks: 'unmarked',
			badge: true,
			pill: { cls: 'cal-unmarked', text: '!' },
		});
		expect(phone('2026-12-04', null)).toMatchObject({
			cls: 'cal-upcoming',
			ks: 'upcoming',
			pill: null,
			leaveKey: null,
		});
	});

	it('marks offs, holidays, closures and extra days with their colour and sign; days before joining hatched', () => {
		expect(phone('2026-12-06', null)).toMatchObject({ cls: 'table-secondary cal-upcoming', icon: null });
		expect(phone('2026-11-24', null)).toMatchObject({ cls: 'table-info cal-other', icon: 'ri-flag-line' });
		expect(phone('2026-11-26', null)).toMatchObject({
			cls: 'table-primary cal-other',
			icon: 'ri-door-closed-line',
		});
		expect(phone('2026-12-20', null)).toMatchObject({
			cls: 'table-light cal-upcoming',
			icon: 'ri-add-circle-line text-success',
		});
		expect(
			phone('2026-12-01', asked('2026-12-01', { status: 'present', leaveKey: null }), {
				...FRAME,
				roll: { joinedOn: '2026-12-05', leftOn: null },
			}),
		).toMatchObject({ cls: 'cal-not-employed', badge: false });
	});
});
