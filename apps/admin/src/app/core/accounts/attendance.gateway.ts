import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';

import { runtimeConfig } from '@core/config/runtime-config';
import { QUIET } from '@core/purchasing/purchasing.gateway';

import type {
	Attendance,
	AttendanceDay,
	AttendanceMonthGrid,
	BiometricPreview,
	BiometricUploadWrite,
	CalendarDay,
	CalendarDayWrite,
	DayChange,
	LeaveAsk,
	MarkEveryone,
	MyAttendance,
	PenaltyCorrectionWrite,
	PenaltyMonth,
	PenaltyMonthView,
	PersonLeave,
} from '@saha-textile/contracts';
import type { Observable } from 'rxjs';

export const ATTENDANCE_KEYS = {
	all: ['attendance'] as const,
	me: ['attendance', 'me'] as const,
	myMonth: (month: string) => ['attendance', 'me', month] as const,
	stores: ['attendance', 'stores'] as const,
	grid: (month: string, locationId: string) => ['attendance', 'grid', month, locationId] as const,
	pending: ['attendance', 'pending'] as const,
	personLeave: (employeeId: string) => ['attendance', 'person-leave', employeeId] as const,
	penalties: (month: string, locationId: string) => ['attendance', 'penalties', month, locationId] as const,
};

/**
 * Attendance day by day (brief 26 AT1-AT3). Payfix (T A, bug 5): every page here explains a refusal in its own words,
 * so these calls keep the global error message out (it showed a second message with the raw code).
 */
@Injectable({ providedIn: 'root' })
export class AttendanceGateway {
	private readonly http = inject(HttpClient);
	private readonly api = (path: string) => `${runtimeConfig.apiUrl}/admin/attendance/${path}`;
	private readonly dayPath = (employeeId: string, day: string) =>
		`days/${encodeURIComponent(employeeId)}/${encodeURIComponent(day)}`;

	me(): Observable<MyAttendance> {
		return this.http.get<MyAttendance>(this.api('me'), QUIET);
	}

	markIn(): Observable<AttendanceDay> {
		return this.http.post<AttendanceDay>(this.api('me/in'), {}, QUIET);
	}

	markOut(): Observable<AttendanceDay> {
		return this.http.post<AttendanceDay>(this.api('me/out'), {}, QUIET);
	}

	myMonth(month: string): Observable<AttendanceDay[]> {
		return this.http.get<AttendanceDay[]>(this.api(`me/${month}`));
	}

	askLeave(ask: LeaveAsk): Observable<AttendanceDay[]> {
		return this.http.post<AttendanceDay[]>(this.api('me/leave'), ask, QUIET);
	}

	stores(): Observable<{ id: string; name: string }[]> {
		return this.http.get<{ id: string; name: string }[]>(this.api('stores'));
	}

	grid(month: string, locationId: string): Observable<AttendanceMonthGrid> {
		return this.http.get<AttendanceMonthGrid>(this.api('grid'), { params: { month, locationId } });
	}

	change(employeeId: string, day: string, change: DayChange): Observable<AttendanceDay> {
		return this.http.put<AttendanceDay>(this.api(this.dayPath(employeeId, day)), change, QUIET);
	}

	pending(): Observable<AttendanceDay[]> {
		return this.http.get<AttendanceDay[]>(this.api('pending'));
	}

	decide(employeeId: string, day: string, approve: boolean): Observable<AttendanceDay> {
		return this.http.post<AttendanceDay>(
			this.api(`${this.dayPath(employeeId, day)}/${approve ? 'approve' : 'reject'}`),
			{},
		);
	}

	lock(month: string): Observable<Attendance> {
		return this.http.post<Attendance>(this.api(`lock/${month}`), {}, QUIET);
	}

	/** Payfix (REQUEST-23): someone's leave left by type, for the "Apply leave for someone" pop-up. */
	personLeave(employeeId: string): Observable<PersonLeave> {
		return this.http.get<PersonLeave>(this.api(`leave/${encodeURIComponent(employeeId)}`));
	}

	/** Brief 26 N3: leave applied for someone else (at once with attendance.edit, else asked for). */
	leaveFor(employeeId: string, ask: LeaveAsk): Observable<AttendanceDay[]> {
		return this.http.post<AttendanceDay[]>(this.api(`leave/${encodeURIComponent(employeeId)}`), ask, QUIET);
	}

	/** Brief 26 N6, N7: mark a day an extra working day or closed by the company. */
	markDay(day: string, write: CalendarDayWrite): Observable<CalendarDay[]> {
		return this.http.post<CalendarDay[]>(this.api(`calendar/${day}`), write, QUIET);
	}

	unmarkDay(locationId: string, day: string): Observable<{ done: true }> {
		return this.http.delete<{ done: true }>(this.api(`calendar/${encodeURIComponent(locationId)}/${day}`), QUIET);
	}

	/** Brief 26 B1: preview, then mark, a month from the biometric machine's report. */
	biometric(write: BiometricUploadWrite): Observable<BiometricPreview> {
		return this.http.post<BiometricPreview>(this.api('biometric'), write, QUIET);
	}

	/** N8: everyone not yet marked that day gets the status. */
	markEveryone(locationId: string, day: string, write: MarkEveryone): Observable<{ marked: number }> {
		return this.http.post<{ marked: number }>(this.api(`everyone/${encodeURIComponent(locationId)}/${day}`), write);
	}

	/** Brief 26 PN3: a store's penalties for a month. */
	penalties(month: string, locationId: string): Observable<PenaltyMonthView> {
		return this.http.get<PenaltyMonthView>(this.api('penalties'), { params: { month, locationId } });
	}

	/** PN3: correct a month's penalties (applied at once, or asked for). */
	correctPenalty(employeeId: string, month: string, write: PenaltyCorrectionWrite): Observable<PenaltyMonth> {
		return this.http.post<PenaltyMonth>(this.api(`penalties/${encodeURIComponent(employeeId)}/${month}`), write);
	}
}
