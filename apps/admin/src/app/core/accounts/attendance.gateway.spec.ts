import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { describe, expect, it } from 'vitest';

import { runtimeConfig } from '@core/config/runtime-config';
import { QUIET_ERRORS } from '@core/interceptors/global-error-handler.interceptor';

import { ATTENDANCE_KEYS, AttendanceGateway } from './attendance.gateway';

import type { Observable } from 'rxjs';

/** Attendance day by day (brief 26 AT1-AT3): a person's own days, a store's month, changes and the lock. */

const setUp = () => {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
	return { gateway: TestBed.inject(AttendanceGateway), http: TestBed.inject(HttpTestingController) };
};
const api = `${runtimeConfig.apiUrl}/admin/attendance`;

describe('the attendance gateway', () => {
	it('keys everything under attendance: the person’s own, their month, the stores, a store’s month, the waiting', () => {
		expect(ATTENDANCE_KEYS.all).toEqual(['attendance']);
		expect(ATTENDANCE_KEYS.me).toEqual(['attendance', 'me']);
		expect(ATTENDANCE_KEYS.myMonth('2026-11')).toEqual(['attendance', 'me', '2026-11']);
		expect(ATTENDANCE_KEYS.stores).toEqual(['attendance', 'stores']);
		expect(ATTENDANCE_KEYS.grid('2026-11', 'loc_b')).toEqual(['attendance', 'grid', '2026-11', 'loc_b']);
		expect(ATTENDANCE_KEYS.pending).toEqual(['attendance', 'pending']);
	});

	it('reads the person’s own day and month, marks them in and out, and asks for leave', () => {
		const { gateway, http } = setUp();
		gateway.me().subscribe();
		http.expectOne((req) => req.method === 'GET' && req.urlWithParams === `${api}/me`).flush({});
		gateway.markIn().subscribe();
		const markIn = http.expectOne((req) => req.method === 'POST' && req.urlWithParams === `${api}/me/in`);
		expect(markIn.request.body).toEqual({});
		markIn.flush({});
		gateway.markOut().subscribe();
		const markOut = http.expectOne((req) => req.method === 'POST' && req.urlWithParams === `${api}/me/out`);
		expect(markOut.request.body).toEqual({});
		markOut.flush({});
		gateway.myMonth('2026-11').subscribe();
		http.expectOne((req) => req.method === 'GET' && req.urlWithParams === `${api}/me/2026-11`).flush([]);
		const ask = { leaveKey: 'CL', from: '2026-12-01', to: '2026-12-02', half: false, reason: 'Wedding' };
		gateway.askLeave(ask).subscribe();
		const leave = http.expectOne((req) => req.method === 'POST' && req.urlWithParams === `${api}/me/leave`);
		expect(leave.request.body).toEqual(ask);
		leave.flush([]);
		http.verify();
	});

	it('reads the stores in charge and a store’s month', () => {
		const { gateway, http } = setUp();
		gateway.stores().subscribe();
		http.expectOne((req) => req.method === 'GET' && req.urlWithParams === `${api}/stores`).flush([]);
		gateway.grid('2026-11', 'loc b').subscribe();
		http.expectOne(
			(req) => req.method === 'GET' && req.urlWithParams === `${api}/grid?month=2026-11&locationId=loc%20b`,
		).flush({});
		http.verify();
	});

	it('changes a day, lists and decides the waiting changes, and locks a month', () => {
		const { gateway, http } = setUp();
		const change = {
			status: 'present' as const,
			leaveKey: null,
			inAt: '2026-11-25T04:35:00.000Z',
			outAt: null,
			reason: 'Forgot to mark in',
		};
		gateway.change('emp/1', '2026-11-25', change).subscribe();
		const put = http.expectOne(
			(req) => req.method === 'PUT' && req.urlWithParams === `${api}/days/emp%2F1/2026-11-25`,
		);
		expect(put.request.body).toEqual(change);
		put.flush({});
		gateway.pending().subscribe();
		http.expectOne((req) => req.method === 'GET' && req.urlWithParams === `${api}/pending`).flush([]);
		gateway.decide('emp_1', '2026-11-25', true).subscribe();
		const yes = http.expectOne(
			(req) => req.method === 'POST' && req.urlWithParams === `${api}/days/emp_1/2026-11-25/approve`,
		);
		expect(yes.request.body).toEqual({});
		yes.flush({});
		gateway.decide('emp_1', '2026-11-25', false).subscribe();
		http.expectOne(
			(req) => req.method === 'POST' && req.urlWithParams === `${api}/days/emp_1/2026-11-25/reject`,
		).flush({});
		gateway.lock('2026-11').subscribe();
		const lock = http.expectOne((req) => req.method === 'POST' && req.urlWithParams === `${api}/lock/2026-11`);
		expect(lock.request.body).toEqual({});
		lock.flush({});
		http.verify();
	});

	it('reads a store’s penalties for a month, and corrects a person’s month', () => {
		const { gateway, http } = setUp();
		expect(ATTENDANCE_KEYS.penalties('2026-11', 'loc_b')).toEqual(['attendance', 'penalties', '2026-11', 'loc_b']);
		gateway.penalties('2026-11', 'loc b').subscribe();
		http.expectOne(
			(req) => req.method === 'GET' && req.urlWithParams === `${api}/penalties?month=2026-11&locationId=loc%20b`,
		).flush({});
		const write = { kind: 'cancel' as const, penaltyId: 'f1', reason: 'Doctor’s note' };
		gateway.correctPenalty('emp/1', '2026-11', write).subscribe();
		const post = http.expectOne(
			(req) => req.method === 'POST' && req.urlWithParams === `${api}/penalties/emp%2F1/2026-11`,
		);
		expect(post.request.body).toEqual(write);
		post.flush({});
		http.verify();
	});

	it('marks a day closed or extra, takes the mark off, and marks everyone not yet marked', () => {
		const { gateway, http } = setUp();
		const closed = { kind: 'closed' as const, locationIds: ['loc_b'], reason: 'Flooded', paid: true };
		gateway.markDay('2026-11-15', closed).subscribe();
		const mark = http.expectOne(
			(req) => req.method === 'POST' && req.urlWithParams === `${api}/calendar/2026-11-15`,
		);
		expect(mark.request.body).toEqual(closed);
		mark.flush([]);
		gateway.unmarkDay('loc/b', '2026-11-15').subscribe();
		http.expectOne(
			(req) => req.method === 'DELETE' && req.urlWithParams === `${api}/calendar/loc%2Fb/2026-11-15`,
		).flush({ done: true });
		const everyone = { status: 'present' as const, reason: 'Stock-taking' };
		gateway.markEveryone('loc/b', '2026-11-27', everyone).subscribe();
		const all = http.expectOne(
			(req) => req.method === 'POST' && req.urlWithParams === `${api}/everyone/loc%2Fb/2026-11-27`,
		);
		expect(all.request.body).toEqual(everyone);
		all.flush({ marked: 2 });
		http.verify();
	});

	it('applies leave for someone, the person named', () => {
		const { gateway, http } = setUp();
		const ask = { leaveKey: 'CL', from: '2026-11-10', to: '2026-11-10', half: true, reason: 'Fever' };
		gateway.leaveFor('emp/2', ask).subscribe();
		const post = http.expectOne((req) => req.method === 'POST' && req.urlWithParams === `${api}/leave/emp%2F2`);
		expect(post.request.body).toEqual(ask);
		post.flush([]);
		http.verify();
	});

	it('previews or marks a month from the biometric machine’s report (B1)', () => {
		const { gateway, http } = setUp();
		const write = {
			locationId: 'loc_b',
			month: '2026-11',
			fileName: 'november.csv',
			fileBase64: 'eA==',
			columns: null,
			replaceHand: false,
			confirm: false,
		};
		gateway.biometric(write).subscribe();
		const post = http.expectOne((req) => req.method === 'POST' && req.urlWithParams === `${api}/biometric`);
		expect(post.request.body).toEqual(write);
		post.flush({});
		http.verify();
	});
});

describe('the attendance gateway’s refusals and someone’s leave (payfix)', () => {
	it('keeps the global error message out of every call whose page explains a refusal (bug 5)', () => {
		const { gateway, http } = setUp();
		const ask = { leaveKey: 'CL', from: '2026-12-01', to: '2026-12-01', half: false, reason: '' };
		const calls: (() => Observable<unknown>)[] = [
			() => gateway.me(),
			() => gateway.markIn(),
			() => gateway.markOut(),
			() => gateway.askLeave(ask),
			() => gateway.change('amit', '2026-11-07', { status: 'present' } as never),
			() => gateway.lock('2026-11'),
			() => gateway.leaveFor('amit', ask),
			() => gateway.markDay('2026-11-26', { kind: 'closed' } as never),
			() => gateway.unmarkDay('loc_b', '2026-11-26'),
			() => gateway.biometric({} as never),
		];
		for (const call of calls) {
			call().subscribe();
			const [req] = http.match(() => true);
			expect(req?.request.context.get(QUIET_ERRORS)).toBe(true);
			req?.flush({});
		}
		http.verify();
	});

	it('reads someone’s leave left by type, keyed by the person', () => {
		expect(ATTENDANCE_KEYS.personLeave('emp_a')).toEqual(['attendance', 'person-leave', 'emp_a']);
		const { gateway, http } = setUp();
		gateway.personLeave('emp a').subscribe();
		http.expectOne((req) => req.method === 'GET' && req.urlWithParams === `${api}/leave/emp%20a`).flush({});
		http.verify();
	});

	it('reads the calendars (K A): the organisation’s days, a person’s, my own; asks and withdraws my change', () => {
		const { gateway, http } = setUp();
		expect(ATTENDANCE_KEYS.overview({ from: 'a', to: 'b', locationIds: [], department: '' })).toEqual([
			'attendance',
			'overview',
			{ from: 'a', to: 'b', locationIds: [], department: '' },
		]);
		expect(ATTENDANCE_KEYS.person('emp', 'a', 'b')).toEqual(['attendance', 'person', 'emp', 'a', 'b']);
		expect(ATTENDANCE_KEYS.myCalendar('a', 'b')).toEqual(['attendance', 'me', 'calendar', 'a', 'b']);
		gateway.overview({ from: '2026-10-01', to: '2026-10-31', locationIds: [], department: '' }).subscribe();
		http.expectOne(`${api}/calendars/org?from=2026-10-01&to=2026-10-31`).flush({});
		gateway
			.overview({ from: '2026-10-01', to: '2026-10-31', locationIds: ['l1', 'l2'], department: 'Sales' })
			.subscribe();
		http.expectOne(`${api}/calendars/org?from=2026-10-01&to=2026-10-31&locationIds=l1,l2&department=Sales`).flush(
			{},
		);
		gateway.personCalendar('emp a', '2026-11-01', '2026-11-30').subscribe();
		http.expectOne(`${api}/calendars/person/emp%20a?from=2026-11-01&to=2026-11-30`).flush({});
		gateway.myCalendar('2026-11-01', '2026-11-30').subscribe();
		http.expectOne(`${api}/me/calendar?from=2026-11-01&to=2026-11-30`).flush({});
		const change = { status: 'present' as const, leaveKey: null, inAt: null, outAt: null, reason: 'Missed' };
		gateway.askMyChange('2026-12-01', change).subscribe();
		const asked = http.expectOne((req) => req.method === 'POST' && req.url === `${api}/me/days/2026-12-01/ask`);
		expect(asked.request.body).toEqual(change);
		expect(asked.request.context.get(QUIET_ERRORS)).toBe(true);
		asked.flush({});
		gateway.withdrawMine('2026-12-01').subscribe();
		const gone = http.expectOne((req) => req.method === 'DELETE' && req.url === `${api}/me/days/2026-12-01/ask`);
		expect(gone.request.context.get(QUIET_ERRORS)).toBe(true);
		gone.flush({});
		http.verify();
	});

	it('reads the leave forms (L A), asks for leave and withdraws a request, mine or someone’s', () => {
		const { gateway, http } = setUp();
		expect(ATTENDANCE_KEYS.leaveForm('')).toEqual(['attendance', 'leave-form', '']);
		gateway.leaveForm(null).subscribe();
		http.expectOne(`${api}/me/leave/form`).flush({});
		gateway.leaveForm('emp a').subscribe();
		http.expectOne(`${api}/leave/emp%20a/form`).flush({});
		const write = { leaveKey: 'CL', days: [{ day: '2026-12-14', part: 'full' as const }], reason: '' };
		gateway.requestLeave(null, write).subscribe();
		const mine = http.expectOne((req) => req.method === 'POST' && req.url === `${api}/me/leave/requests`);
		expect([mine.request.body, mine.request.context.get(QUIET_ERRORS)]).toEqual([write, true]);
		mine.flush([]);
		gateway.requestLeave('emp a', write).subscribe();
		http.expectOne((req) => req.method === 'POST' && req.url === `${api}/leave/emp%20a/requests`).flush([]);
		gateway.withdrawLeave(null, '2026-12-14').subscribe();
		const gone = http.expectOne(
			(req) => req.method === 'DELETE' && req.url === `${api}/me/leave/requests/2026-12-14`,
		);
		expect(gone.request.context.get(QUIET_ERRORS)).toBe(true);
		gone.flush({});
		gateway.withdrawLeave('emp a', '2026-12-14').subscribe();
		http.expectOne(
			(req) => req.method === 'DELETE' && req.url === `${api}/leave/emp%20a/requests/2026-12-14`,
		).flush({});
		http.verify();
	});
});
