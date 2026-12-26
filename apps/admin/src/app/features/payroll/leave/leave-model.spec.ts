import { describe, expect, it } from 'vitest';

import {
	available,
	checkOf,
	dayCount,
	dayList,
	factsOf,
	leftWords,
	offsWord,
	pickCell,
	pickWord,
	pieces,
	requestWhen,
	ruleWords,
	rulesLine,
	shortName,
	shortRange,
	tableOrder,
	termsOf,
	together,
	totalLine,
	typeOff,
	typeOrder,
} from './leave-model';
import { frameOf } from '../calendars/calendar-model';

import type { AttendanceDay, LeaveFormType, LeaveFormView, PersonCalendar } from '@saha-textile/contracts';

/** Section 15 (L A): what the leave form shows, worked out from the types, the person's calendar and the days picked. */

const t = (key: string, params?: Record<string, unknown>) =>
	params
		? `${key}(${Object.entries(params)
				.map(([k, v]) => `${k}=${String(v)}`)
				.join(',')})`
		: key;
const type = (over: Partial<LeaveFormType> = {}): LeaveFormType => ({
	key: 'CL',
	name: 'Casual leave',
	paid: 'full',
	given: 'kept',
	onRequestDays: null,
	halfDays: true,
	noticeDays: null,
	countOffsBetween: false,
	canGoNegative: false,
	taken: 4,
	waiting: 2,
	left: 6,
	...over,
});
const EL = type({ key: 'EL', name: 'Earned leave', halfDays: false, noticeDays: 7, taken: 1, waiting: 3, left: 23.5 });
const SL = type({ key: 'SL', name: 'Sick leave', paid: 'half', taken: 2, waiting: 0, left: 16 });
const CO = type({ key: 'CO', name: 'Compensatory off', given: 'earned', taken: 1, waiting: 0, left: 0 });
const ML = type({
	key: 'ML',
	name: 'Maternity leave',
	given: 'on_request',
	onRequestDays: 182,
	halfDays: false,
	countOffsBetween: true,
	taken: 0,
	waiting: 0,
	left: null,
});
const LOP = type({
	key: 'LOP',
	name: 'Leave without pay',
	paid: 'unpaid',
	given: 'unpaid',
	taken: 1,
	waiting: 0,
	left: null,
});

const rec = (day: string, over: Partial<AttendanceDay> = {}): AttendanceDay => ({
	id: `rina_${day}`,
	employeeId: 'rina',
	day,
	locationId: 'g',
	status: 'present',
	leaveKey: null,
	inAt: null,
	outAt: null,
	lateMinutes: 0,
	markedBy: null,
	changedBy: null,
	reason: null,
	pending: null,
	version: 0,
	...over,
});
const at = (day: string, ist: string) => new Date(Date.parse(`${day}T${ist}:00+05:30`)).toISOString();
const CAL = {
	today: '2026-12-02',
	employee: {
		id: 'rina',
		joinedOn: '2019-03-11',
		leftOn: null,
		shift: { key: 'DAY', name: 'Day shift', start: '10:30', end: '19:30', graceMinutes: 10 },
	},
	offDays: ['2026-12-06', '2026-12-13', '2026-12-20', '2026-12-27'],
	holidays: [{ day: '2026-12-25', name: 'Christmas Day' }],
	closures: [{ day: '2026-12-26', reason: 'Stock-taking', paid: true }],
	extraDays: [{ day: '2026-12-20', reason: 'Wedding sale' }],
	lockedMonths: ['2026-11'],
	days: [
		rec('2026-11-30', { inAt: at('2026-11-30', '10:20'), markedBy: 'adm_rina' }),
		rec('2026-12-02', {
			inAt: at('2026-12-02', '10:52'),
			lateMinutes: 12,
			markedBy: 'adm_rina',
			status: 'incomplete',
		}),
		rec('2026-12-03', { status: 'absent', changedBy: 'adm_owner' }),
		rec('2026-12-07', { status: 'leave', leaveKey: 'CL', changedBy: 'adm_owner' }),
		rec('2026-12-08', { status: 'half', leaveKey: 'SL', changedBy: 'adm_owner' }),
		rec('2026-12-09', {
			status: 'absent',
			pending: {
				status: 'half',
				leaveKey: 'CL',
				inAt: null,
				outAt: null,
				reason: 'Bank',
				askedBy: 'adm_rina',
				askedAt: at('2026-12-02', '11:00'),
			},
		}),
		rec('2026-12-18', {
			status: 'absent',
			pending: {
				status: 'leave',
				leaveKey: 'CL',
				inAt: null,
				outAt: null,
				reason: 'Wedding',
				askedBy: 'adm_rina',
				askedAt: at('2026-12-02', '11:00'),
			},
		}),
	],
} as unknown as PersonCalendar;

describe('the leave types as the form offers them (P11)', () => {
	it('puts casual leave first, then the organisation’s order; the table puts leave on request last', () => {
		expect(typeOrder([EL, CL(), SL, CO, ML, LOP]).map((l) => l.key)).toEqual(['CL', 'EL', 'SL', 'CO', 'ML', 'LOP']);
		expect(tableOrder([EL, CL(), SL, CO, ML, LOP]).map((l) => l.key)).toEqual([
			'CL',
			'EL',
			'SL',
			'CO',
			'LOP',
			'ML',
		]);
	});

	it('shows what may still be asked, and the rule in a line', () => {
		expect([CL(), EL, SL, CO, ML, LOP].map((l) => leftWords(l, t))).toEqual([
			'lv_left(n=4)',
			'lv_left(n=20.5)',
			'lv_left(n=16)',
			'lv_left_none',
			'lv_on_request',
			'lv_no_balance',
		]);
		expect([CL(), EL, SL, CO, ML, LOP].map((l) => ruleWords(l, t))).toEqual([
			'lv_card_half · lv_card_no_notice',
			'lv_card_whole · lv_card_notice(n=7)',
			'lv_card_half · lv_card_half_pay',
			'lv_card_earned',
			'lv_card_weeks(n=26) · lv_card_whole',
			'lv_card_unpaid',
		]);
		expect(ruleWords({ ...ML, onRequestDays: 90 }, t)).toBe('lv_card_days(n=90) · lv_card_whole');
		expect([available(CL()), available(CO), available(ML), available(LOP)]).toEqual([4, 0, null, null]);
		expect(available({ ...CL(), left: null })).toBe(-2);
	});

	it('turns off a type with nothing left, unless it may go below nothing', () => {
		expect([CL(), CO, ML, LOP].map(typeOff)).toEqual([false, true, false, false]);
		expect(typeOff({ ...CO, canGoNegative: true })).toBe(false);
	});

	it('names a type short for the balance table', () => {
		expect(
			['Casual leave', 'Leave without pay', 'Compensatory off', 'Maternity leave', 'Leave'].map(shortName),
		).toEqual(['Casual', 'No pay', 'Comp. off', 'Maternity', 'Leave']);
	});

	it('writes the rules in a line, Sundays or the weekly offs, skipped or counted', () => {
		expect(rulesLine(CL(), ['2026-12-06'], t)).toBe(
			'Casual leave: lv_rule_halves · lv_rule_no_notice · lv_rule_offs_skipped(offs=lv_sundays)',
		);
		expect(rulesLine(ML, ['2026-12-05'], t)).toBe(
			'Maternity leave: lv_rule_whole · lv_rule_no_notice · lv_rule_offs_counted(offs=lv_weekly_offs)',
		);
		expect(rulesLine(EL, [], t)).toContain('lv_rule_notice(n=7)');
		expect(offsWord([], t)).toBe('lv_sundays');
	});
});

describe('days in words', () => {
	it('counts a half, one day and more; names runs and lists of days', () => {
		expect([0.5, 1, 2.5].map((n) => dayCount(n, t))).toEqual(['lv_n_half', 'lv_n_one', 'lv_n_days(n=2.5)']);
		expect(shortRange('2026-12-14', '2026-12-16')).toBe('14–16 Dec');
		expect(shortRange('2026-11-30', '2026-12-02')).toBe('30 Nov – 2 Dec');
		expect(shortRange('2026-12-14', '2026-12-14')).toBe('14 Dec');
		expect([together(['2026-12-18', '2026-12-19']), together(['2026-12-18', '2026-12-21'])]).toEqual([true, false]);
		expect(dayList(['2026-12-25', '2026-12-27'], t)).toBe('25 lv_and 27 Dec');
		expect(dayList(['2026-12-18', '2026-12-19'], t)).toBe('18–19 Dec');
		expect(dayList(['2026-12-31', '2027-01-02'], t)).toBe('31 Dec lv_and 2 Jan');
		expect(dayList(['2026-12-25'], t)).toBe('25 Dec');
		expect(dayList(['2026-12-21', '2026-12-23', '2026-12-25'], t)).toBe('21, 23 lv_and 25 Dec');
		expect(dayList([], t)).toBe('');
	});

	it('names a request’s days: one, a run, a run across months, days apart', () => {
		expect(requestWhen(['2026-12-09'])).toBe('Wed 9 Dec');
		expect(requestWhen(['2026-12-18', '2026-12-19'])).toBe('Fri 18 – Sat 19 Dec');
		expect(requestWhen(['2026-11-30', '2026-12-01'])).toBe('Mon 30 Nov – Tue 1 Dec');
		expect(requestWhen(['2026-12-14', '2026-12-16'])).toBe('Mon 14 Dec, Wed 16 Dec');
		expect(['full', 'first', 'second'].map((p) => pickWord(p as 'full', t))).toEqual([
			'lv_pick_full',
			'lv_pick_first',
			'lv_pick_second',
		]);
	});

	it('splits words with bold parts into pieces, never HTML', () => {
		expect(pieces('**Asking 2 days** · CL left 2')).toEqual([
			{ text: 'Asking 2 days', bold: true },
			{ text: ' · CL left 2', bold: false },
		]);
	});
});

/** Leave with no limit back or ahead. */
const ANY: LeaveFormView['open'] = { first: null, last: null };

describe('the check and the line before Save (P11-P13b)', () => {
	const pick = (day: string, part: 'full' | 'first' | 'second' = 'full') => ({ day, part });
	const line = (l: LeaveFormType, days: ReturnType<typeof pick>[], open = ANY) =>
		totalLine(l, checkOf(l, days, CAL, open), t);

	it('reads the person’s days off, what waits and the months locked', () => {
		expect(factsOf(CAL, { first: '2026-11-25', last: '2027-12-02' })).toEqual({
			today: '2026-12-02',
			open: { first: '2026-11-25', last: '2027-12-02' },
			roll: { joinedOn: '2019-03-11', leftOn: null },
			offDays: ['2026-12-06', '2026-12-13', '2026-12-27', '2026-12-25', '2026-12-26'],
			asked: ['2026-12-09', '2026-12-18'],
			lockedMonths: ['2026-11'],
		});
		expect(termsOf(ML).most).toBe(182);
		expect(termsOf(LOP).most).toBeNull();
		expect(termsOf(CO).most).toBe(0);
	});

	it('nothing picked, within the balance, at the limit, over it', () => {
		expect(totalLine(null, null, t)).toEqual({
			cls: 'alert-light border',
			icon: 'ri-checkbox-circle-line',
			text: 'lv_total_none',
		});
		expect(line(CL(), [])).toMatchObject({ text: 'lv_total_none' });
		expect(line(CL(), [pick('2026-12-14'), pick('2026-12-15'), pick('2026-12-16', 'first')])).toEqual({
			cls: 'alert-success',
			icon: 'ri-checkbox-circle-line',
			text: 'lv_total_ok(days=lv_n_days(n=2.5),key=CL,left=4,after=1.5)',
		});
		expect(
			line(
				CL(),
				['14', '15', '16', '17'].map((d) => pick(`2026-12-${d}`)),
			),
		).toMatchObject({
			cls: 'alert-warning',
			text: 'lv_total_limit(days=lv_n_days(n=4),key=CL,left=4)',
		});
		expect(
			line(
				CL(),
				['14', '15', '16', '17', '22'].map((d) => pick(`2026-12-${d}`)),
			),
		).toMatchObject({
			cls: 'alert-danger',
			text: 'lv_total_over(days=lv_n_days(n=5),key=CL,left=4,over=lv_n_one)',
		});
	});

	it('days skipped (all that is left too), days off counted, a type with no balance', () => {
		expect(line(CL(), [pick('2026-12-24'), pick('2026-12-25'), pick('2026-12-27')])).toMatchObject({
			cls: 'alert-success',
			text: 'lv_total_skipped(days=lv_n_one,list=25 lv_and 27 Dec)',
		});
		expect(line({ ...CL(), left: 3 }, [pick('2026-12-24'), pick('2026-12-25')])).toMatchObject({
			cls: 'alert-warning',
			text: 'lv_total_skipped_one(days=lv_n_one,list=25 Dec)',
		});
		expect(line(ML, [pick('2026-12-24'), pick('2026-12-25')])).toMatchObject({
			cls: 'alert-light border',
			text: 'lv_total_counted(days=lv_n_days(n=2),name=maternity leave)',
		});
		expect(line(LOP, [pick('2026-12-14')])).toMatchObject({ text: 'lv_total_free(days=lv_n_one)' });
		expect(line(ML, [pick('2026-12-14')]).text).toBe('lv_total_ok(days=lv_n_one,key=ML,left=null,after=181)');
	});

	it('what stops it: outside the roll, a locked month, days already asked, notice, halves, only days off', () => {
		const gone = { ...CAL, employee: { ...CAL.employee, leftOn: '2026-12-10' } } as PersonCalendar;
		expect(totalLine(CL(), checkOf(CL(), [pick('2026-12-14')], gone, ANY), t)).toMatchObject({
			cls: 'alert-danger',
			icon: 'ri-close-circle-line',
			text: 'lv_why_not_employed',
		});
		const near = { first: '2026-12-10', last: '2026-12-20' };
		expect(line(CL(), [pick('2026-12-08')], near)).toMatchObject({
			cls: 'alert-danger',
			text: 'lv_why_too_far_back(day=Thu 10 Dec)',
		});
		expect(line(CL(), [pick('2026-12-21')], near).text).toBe('lv_why_too_far_ahead(day=Sun 20 Dec)');
		expect(line(CL(), [pick('2026-11-30')]).text).toBe('lv_why_locked');
		expect(line(CL(), [pick('2026-12-09'), pick('2026-12-18')]).text).toBe('lv_why_overlap(days=9 lv_and 18 Dec)');
		expect(line(CL(), [pick('2026-12-18')]).text).toBe('lv_why_overlap_one(days=18 Dec)');
		expect(line(EL, [pick('2026-12-04')]).text).toBe('lv_why_notice(name=Earned leave,n=7,day=Wed 9 Dec)');
		expect(line(EL, [pick('2026-12-14', 'first')])).toMatchObject({
			cls: 'alert-light border',
			text: 'lv_why_whole(name=Earned leave)',
		});
		expect(line(CL(), [pick('2026-12-27')]).text).toBe('lv_why_only_offs');
	});
});

describe('the month to pick days on (P11)', () => {
	const f = { frame: frameOf(CAL, 11 * 60 + 5), facts: factsOf(CAL, ANY), earliest: null as string | null };
	const recOf = (day: string) => CAL.days.find((d) => d.day === day) ?? null;
	const cell = (
		day: string,
		over: Partial<typeof f> = {},
		pick: { day: string; part: 'full' | 'first' | 'second' } | null = null,
		skipped = false,
	) => pickCell(day, '2026-12', recOf(day), { ...f, ...over }, pick, skipped, t);

	it('draws each kind of day in its colour, and nothing for a day worked', () => {
		expect(cell('2026-11-30')).toMatchObject({ num: 30, cls: 'cal-other', closed: true, pill: null });
		expect(cell('2026-12-01')).toMatchObject({ cls: '', pill: { cls: 'cal-unmarked', text: '!' } });
		expect(cell('2026-12-02')).toMatchObject({
			cls: 'cal-today',
			pill: { cls: 'bg-success cal-late', text: 'lv_late_n(n=12)' },
		});
		expect(cell('2026-12-03').pill).toEqual({ cls: 'bg-danger', text: 'lv_absent_letter' });
		expect(cell('2026-12-06')).toMatchObject({ cls: 'table-secondary cal-upcoming', pill: null });
		expect(cell('2026-12-07').pill).toEqual({ cls: 'bg-info text-dark', text: 'CL' });
		expect(cell('2026-12-08').pill).toEqual({ cls: 'cal-lv-sl', text: '½ SL' });
		expect(cell('2026-12-09')).toMatchObject({
			closed: true,
			cls: 'cal-upcoming',
			pill: { cls: 'cal-asked', text: '½ CL', icon: 'ri-time-line', colour: '#0dcaf0' },
		});
		expect(cell('2026-12-18').pill?.text).toBe('CL');
		expect(cell('2026-12-20')).toMatchObject({
			cls: 'table-light cal-upcoming',
			head: { icon: 'ri-add-circle-line', text: 'cal_extra_day', cls: 'text-success' },
		});
		expect(cell('2026-12-25')).toMatchObject({ cls: 'table-info cal-upcoming', head: { text: 'Christmas Day' } });
		expect(cell('2026-12-26')).toMatchObject({
			cls: 'table-primary cal-upcoming',
			head: { text: 'cal_kind_closed' },
		});
		expect(cell('2026-12-14')).toMatchObject({ cls: 'cal-upcoming', closed: false, pill: null, picked: null });
	});

	it('rings the days picked with their part, strikes the days skipped, greys the days before the notice', () => {
		expect(cell('2026-12-16', {}, { day: '2026-12-16', part: 'first' })).toMatchObject({
			cls: 'cal-upcoming cal-pick',
			picked: 'lv_pick_first',
		});
		expect(cell('2026-12-27', {}, { day: '2026-12-27', part: 'full' }, true).skipped).toBe(true);
		expect(cell('2026-12-04', { earliest: '2026-12-09' })).toMatchObject({
			closed: true,
			cls: 'cal-upcoming cal-other',
		});
		const joined = {
			...f,
			frame: { ...f.frame, roll: { joinedOn: '2026-12-10', leftOn: null } },
			facts: { ...f.facts, roll: { joinedOn: '2026-12-10', leftOn: null } },
		};
		expect(pickCell('2026-12-04', '2026-12', null, joined, null, false, t).cls).toContain('cal-not-employed');
		const holiday = { ...f, frame: { ...f.frame, holidays: [{ day: '2026-12-15', name: '' }] } };
		expect(pickCell('2026-12-15', '2026-12', null, holiday, null, false, t).head?.text).toBe('');
	});
});

/** The casual-leave type with Rina's figures (4 · 2 · 6 before what waits). */
function CL() {
	return type();
}
