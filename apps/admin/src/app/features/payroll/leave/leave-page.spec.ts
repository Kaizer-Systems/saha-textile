import { Location } from '@angular/common';
import { CUSTOM_ELEMENTS_SCHEMA, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { BehaviorSubject } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { AuthStore } from '@core/state/auth.store';

import { LeaveForm } from './leave-form';
import { LeavePage, daysOf } from './leave-page';

/** Section 15 (L A): Ask for leave (P11) and Apply leave for someone (P12) as pages. */

function make(mode: string | undefined, query: Record<string, string>, permissions: string[]) {
	TestBed.resetTestingModule();
	const data = new BehaviorSubject<Record<string, unknown>>(mode ? { mode } : {});
	const queryParamMap = new BehaviorSubject(convertToParamMap(query));
	const location = { back: vi.fn() };
	TestBed.configureTestingModule({
		imports: [
			LeavePage,
			TranslocoTestingModule.forRoot({
				langs: { en: {} },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
			}),
		],
		providers: [
			{
				provide: ActivatedRoute,
				useValue: { data, queryParamMap, snapshot: { queryParamMap: queryParamMap.value } },
			},
			{ provide: Location, useValue: location },
			{ provide: AuthStore, useValue: { permissions: signal(permissions) } },
		],
	});
	// The form is its own component (leave-form.spec.ts).
	TestBed.overrideComponent(LeavePage, {
		remove: { imports: [LeaveForm] },
		add: { schemas: [CUSTOM_ELEMENTS_SCHEMA] },
	});
	const fixture = TestBed.createComponent(LeavePage);
	fixture.detectChanges();
	const find = (s: string) => fixture.nativeElement.querySelector(s) as HTMLElement | null;
	return { fixture, p: fixture.componentInstance, location, find, queryParamMap };
}

describe('the leave pages (L A)', () => {
	it('reads the days a link fills in, each a whole day, leaving out anything else', () => {
		expect(daysOf('2026-12-14,bad,2026-12-16,')).toEqual([
			{ day: '2026-12-14', part: 'full' },
			{ day: '2026-12-16', part: 'full' },
		]);
		expect(daysOf(null)).toEqual([]);
	});

	it('asks for leave for yourself, with the days the link names, and goes back after', () => {
		const { p, find, location } = make('self', { days: '2026-12-14' }, ['attendance.use']);
		expect([p.mode(), p.employeeId(), p.start()]).toEqual(['self', '', [{ day: '2026-12-14', part: 'full' }]]);
		expect(find('app-leave-form')).not.toBeNull();
		p.back();
		expect(location.back).toHaveBeenCalled();
	});

	it('applies leave for someone, with the person the link names; never for a read-only login', () => {
		const shown = make('someone', { employeeId: 'moumita' }, ['attendance.index']);
		expect([shown.p.mode(), shown.p.employeeId(), shown.p.mayView()]).toEqual(['someone', 'moumita', true]);
		shown.queryParamMap.next(convertToParamMap({}));
		expect(shown.p.employeeId()).toBe('');
		const refused = make('someone', {}, ['attendance.export', 'attendance.use']);
		expect(refused.find('#lv_no_access h4')?.textContent?.trim()).toBe('att_no_access');
		expect(make(undefined, {}, []).p.mode()).toBe('self');
	});
});
