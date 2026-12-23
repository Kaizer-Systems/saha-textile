import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';

import { ToastrService, provideToastr } from '@damjantonkli/ngx-toastr';
import { TranslocoTestingModule } from '@jsverse/transloco';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AdminToast, AdminToastPayload, SAME_STEP_MS, pathOf } from './admin-toast';

@Component({ template: '' })
class Blank {}

/** A real toastr with the admin's toast, on a router with three pages. */
function setup() {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			TranslocoTestingModule.forRoot({
				langs: { en: { close: 'Close' } },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
			}),
		],
		providers: [
			provideRouter([
				{ path: 'one', component: Blank },
				{ path: 'two', component: Blank },
				{ path: 'setting/cash-boxes', component: Blank },
			]),
			provideToastr({
				positionClass: 'toast-top-center',
				toastComponent: AdminToast,
				timeOut: 5000,
				closeButton: true,
				preventDuplicates: true,
				includeTitleDuplicates: true,
				resetTimeoutOnDuplicate: true,
			}),
		],
	});
	return { toastr: TestBed.inject(ToastrService), router: TestBed.inject(Router) };
}

/** Shows one toast and lets it open (the library opens it on the next tick). */
function show(toastr: ToastrService, payload?: AdminToastPayload, message = 'Saved', title?: string) {
	const active = toastr.success(message, title, payload ? { payload } : {});
	vi.advanceTimersByTime(1);
	const toast = active.toastRef.componentInstance as AdminToast;
	const host = active.portal.location.nativeElement as HTMLElement;
	active.portal.changeDetectorRef.detectChanges();
	return { active, toast, host };
}

const open = (toastr: ToastrService) =>
	toastr.toasts.filter((t) => (t.toastRef.componentInstance as AdminToast).state() !== 'removed').length;

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
	vi.useRealTimers();
	document.body.querySelector('.overlay-container')?.remove();
});

describe('AdminToast', () => {
	it('reads the page address without its filters or anchor', () => {
		expect(pathOf('/insights/sales?preset=last_30_days#top')).toBe('/insights/sales');
		expect(pathOf('/cash/today')).toBe('/cash/today');
	});

	it('draws a translated × and closes after 5 seconds', () => {
		const { toastr } = setup();
		const { host, toast } = show(toastr, undefined, 'Saved', 'Done');
		const close = host.querySelector('.toast-close-button') as HTMLButtonElement;
		expect(close.title).toBe('Close');
		expect(close.getAttribute('aria-label')).toBe('Close');
		expect(host.querySelector('.toast-title')?.textContent?.trim()).toBe('Done');
		expect(host.querySelector('.toast-message')?.textContent?.trim()).toBe('Saved');
		expect(host.querySelector('.toast-fix')).toBeNull();
		expect(host.classList.contains('toast-has-action')).toBe(false);
		// It opened on the first tick, so it goes 5 seconds after that.
		vi.advanceTimersByTime(4998);
		expect(toast.state()).toBe('active');
		vi.advanceTimersByTime(1);
		expect(toast.state()).toBe('removed');
	});

	it('pauses while the pointer is on it and resumes from where it stopped', () => {
		const { toastr } = setup();
		const { host, toast } = show(toastr);
		vi.advanceTimersByTime(3000);
		host.dispatchEvent(new Event('mouseenter'));
		vi.advanceTimersByTime(60_000);
		expect(toast.state()).toBe('active');
		// A second visit while paused changes nothing.
		host.dispatchEvent(new Event('mouseenter'));
		host.dispatchEvent(new Event('mouseleave'));
		vi.advanceTimersByTime(1998);
		expect(toast.state()).toBe('active');
		vi.advanceTimersByTime(1);
		expect(toast.state()).toBe('removed');
		// Gone already: the pointer changes nothing.
		host.dispatchEvent(new Event('mouseenter'));
		host.dispatchEvent(new Event('mouseleave'));
		expect(toast.state()).toBe('removed');
	});

	it('leaving without having paused starts no second clock', () => {
		const { toastr } = setup();
		const { host, toast } = show(toastr);
		host.dispatchEvent(new Event('mouseleave'));
		vi.advanceTimersByTime(5000);
		expect(toast.state()).toBe('removed');
	});

	it('a click anywhere closes a toast without an action; × closes any toast', () => {
		const { toastr } = setup();
		const first = show(toastr, undefined, 'One');
		first.host.click();
		expect(first.toast.state()).toBe('removed');
		first.host.click();
		expect(first.toast.state()).toBe('removed');
		const second = show(toastr, { fix: { label: 'Add one', link: '/setting/cash-boxes' } }, 'Two');
		(second.host.querySelector('.toast-close-button') as HTMLButtonElement).click();
		expect(second.toast.state()).toBe('removed');
	});

	it('a toast with a fix stays until its × or its link, and the link opens the page', async () => {
		const { toastr, router } = setup();
		await router.navigateByUrl('/one');
		const { host, toast } = show(
			toastr,
			{
				fix: { label: 'Add one in Settings › Cash boxes', link: '/setting/cash-boxes', query: { add: '1' } },
				who: 'Ask the owner',
			},
			'No cash box yet',
		);
		expect(host.classList.contains('toast-has-action')).toBe(true);
		expect(host.querySelector('.toast-who')?.textContent?.trim()).toBe('Ask the owner');
		vi.advanceTimersByTime(60_000);
		host.click();
		host.dispatchEvent(new Event('mouseenter'));
		host.dispatchEvent(new Event('mouseleave'));
		vi.advanceTimersByTime(60_000);
		expect(toast.state()).toBe('active');
		const link = host.querySelector('.toast-fix a') as HTMLAnchorElement;
		expect(link.textContent?.trim()).toBe('Add one in Settings › Cash boxes →');
		link.click();
		expect(toast.state()).toBe('removed');
		await vi.runAllTimersAsync();
		expect(router.url).toBe('/setting/cash-boxes?add=1');
	});

	it('Undo reports its action, closes, and keeps its timer (it stops working when the time runs out)', () => {
		const { toastr } = setup();
		const active = toastr.info('Sending in 10 seconds.', undefined, {
			timeOut: 10_000,
			payload: { action: 'Undo', timed: true },
		});
		vi.advanceTimersByTime(1);
		active.portal.changeDetectorRef.detectChanges();
		const host = active.portal.location.nativeElement as HTMLElement;
		const acted = vi.fn();
		active.onAction.subscribe(acted);
		(host.querySelector('[data-action="undo"]') as HTMLAnchorElement).click();
		expect(acted).toHaveBeenCalledTimes(1);
		const second = toastr.info('Sending in 9 seconds.', undefined, {
			timeOut: 10_000,
			payload: { action: 'Undo', timed: true },
		});
		vi.advanceTimersByTime(10_001);
		expect((second.toastRef.componentInstance as AdminToast).state()).toBe('removed');
	});

	it('the same words again restart the clock instead of stacking; a sticky one has no clock to restart', () => {
		const { toastr } = setup();
		const { toast } = show(toastr, undefined, 'Could not load');
		vi.advanceTimersByTime(4000);
		toastr.success('Could not load');
		vi.advanceTimersByTime(4000);
		expect(toast.state()).toBe('active');
		expect(open(toastr)).toBe(1);
		const sticky = show(toastr, { fix: { label: 'Fix', link: '/two' } }, 'Needs a fix');
		toastr.success('Needs a fix');
		vi.advanceTimersByTime(60_000);
		expect(sticky.toast.state()).toBe('active');
	});

	it('moving to another page closes what was already on screen; the step that moves you keeps its toast', async () => {
		const { toastr, router } = setup();
		await router.navigateByUrl('/one');
		const old = show(toastr, { fix: { label: 'Fix', link: '/two' } }, 'Old news');
		vi.advanceTimersByTime(SAME_STEP_MS);
		// Saved, then sent to the list: the toast raised by the save goes along.
		const fresh = show(toastr, undefined, 'Saved and moved');
		const moved = router.navigateByUrl('/two');
		await vi.advanceTimersByTimeAsync(5);
		await moved;
		expect(old.toast.state()).toBe('removed');
		expect(fresh.toast.state()).toBe('active');
		// A filter change is not another page.
		fresh.host.dispatchEvent(new Event('mouseenter'));
		vi.advanceTimersByTime(SAME_STEP_MS);
		await router.navigateByUrl('/two?page=2');
		expect(fresh.toast.state()).toBe('active');
		// The next page the person opens closes it.
		const away = router.navigateByUrl('/one');
		await vi.advanceTimersByTimeAsync(5);
		await away;
		expect(fresh.toast.state()).toBe('removed');
	});
});
