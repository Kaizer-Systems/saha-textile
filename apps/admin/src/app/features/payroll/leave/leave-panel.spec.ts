import { CUSTOM_ELEMENTS_SCHEMA } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveOffcanvas } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { NEVER, of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { AttendanceGateway } from '@core/accounts/attendance.gateway';
import { NotificationService } from '@data-access/services/notification.service';

import { LeaveForm } from './leave-form';
import { LeavePanel, openLeavePanel, type LeavePanelOpen } from './leave-panel';

/** Section 15 (L A): the leave form in a panel from the right (P14, P14b). */

const OPEN: LeavePanelOpen = {
	title: 'lv_panel_ask',
	titleDirect: 'lv_panel_apply',
	titleParams: { name: 'Rina Das' },
	note: 'lv_from_calendar',
	mode: 'someone',
	employeeId: 'rina',
	picker: false,
	days: [{ day: '2026-12-14', part: 'full' }],
	withReason: true,
};

function make() {
	TestBed.resetTestingModule();
	const active = { dismiss: vi.fn(), close: vi.fn() };
	TestBed.configureTestingModule({
		imports: [
			LeavePanel,
			TranslocoTestingModule.forRoot({
				langs: { en: {} },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
			}),
		],
		providers: [{ provide: NgbActiveOffcanvas, useValue: active }],
	});
	TestBed.overrideComponent(LeavePanel, {
		remove: { imports: [LeaveForm] },
		add: { schemas: [CUSTOM_ELEMENTS_SCHEMA] },
	});
	const fixture = TestBed.createComponent(LeavePanel);
	fixture.detectChanges();
	return { fixture, p: fixture.componentInstance, active };
}

describe('the leave panel (L A)', () => {
	it('opens from the right, filled in, and hands back its result', () => {
		const show = vi.fn();
		const ref = { componentInstance: { show }, result: Promise.resolve() };
		const offcanvas = { open: vi.fn(() => ref) };
		expect(openLeavePanel(offcanvas as never, OPEN)).toBe(ref);
		expect(offcanvas.open).toHaveBeenCalledWith(LeavePanel, {
			position: 'end',
			panelClass: 'cal-leave-panel',
			ariaLabelledBy: 'lv_panel_title',
		});
		expect(show).toHaveBeenCalledWith(OPEN);
	});

	it('titles itself by what Save does, and closes or dismisses itself', () => {
		const { p, fixture, active } = make();
		expect(p.title()).toBe('');
		expect(fixture.nativeElement.querySelector('.offcanvas-header')).toBeNull();
		p.show(OPEN);
		fixture.detectChanges();
		expect([p.title(), p.employeeId()]).toEqual(['lv_panel_ask', 'rina']);
		const header = fixture.nativeElement.querySelector('#lv_panel_title') as HTMLElement;
		expect(header.textContent?.trim()).toBe('lv_panel_ask');
		(fixture.nativeElement.querySelector('.btn-close') as HTMLButtonElement).click();
		expect(active.dismiss).toHaveBeenCalled();
		p.show({ ...OPEN, titleDirect: undefined, title: 'att_leave_for' });
		expect(p.title()).toBe('att_leave_for');
	});

	it('reads Apply leave when the form applies at once', async () => {
		TestBed.resetTestingModule();
		const active = { dismiss: vi.fn(), close: vi.fn() };
		TestBed.configureTestingModule({
			imports: [
				LeavePanel,
				TranslocoTestingModule.forRoot({
					langs: { en: {} },
					translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				}),
			],
			providers: [
				{ provide: NgbActiveOffcanvas, useValue: active },
				{
					provide: AttendanceGateway,
					useValue: {
						leaveForm: () =>
							of({
								outcome: 'direct',
								approvers: [],
								open: { first: null, last: null },
								types: [],
								requests: [],
								employee: { locationName: '' },
							}),
						personCalendar: () => NEVER,
					},
				},
				{ provide: NotificationService, useValue: {} },
				provideTanStackQuery(new QueryClient()),
			],
		});
		// The real form (its own spec reads the data), told its outcome.
		TestBed.overrideComponent(LeaveForm, { set: { template: '', imports: [] } });
		const fixture = TestBed.createComponent(LeavePanel);
		const p = fixture.componentInstance;
		p.show(OPEN);
		fixture.detectChanges();
		for (let i = 0; i < 4; i++) {
			await new Promise((resolve) => setTimeout(resolve, 0));
			fixture.detectChanges();
		}
		const form = fixture.debugElement.query((d) => d.componentInstance instanceof LeaveForm)
			?.componentInstance as LeaveForm;
		expect(p.title()).toBe('lv_panel_apply');
		form.done.emit();
		form.cancelled.emit();
		expect([active.close.mock.calls.length, active.dismiss.mock.calls.length]).toEqual([1, 1]);
	});
});
