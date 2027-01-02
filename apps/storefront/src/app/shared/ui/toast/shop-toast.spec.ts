import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';

import { ToastrService, provideToastr } from '@damjantonkli/ngx-toastr';
import { TranslocoTestingModule } from '@jsverse/transloco';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SAME_STEP_MS, ShopToast, pathOf } from './shop-toast';

@Component({ template: '' })
class Blank {}

/** A real toastr with the shop's toast, on a router with two pages. */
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
			]),
			provideToastr({
				positionClass: 'toast-top-center',
				toastComponent: ShopToast,
				timeOut: 5000,
				preventDuplicates: true,
				resetTimeoutOnDuplicate: true,
			}),
		],
	});
	return { toastr: TestBed.inject(ToastrService), router: TestBed.inject(Router) };
}

/** Shows one toast and lets it open (the library opens it on the next tick). */
function show(toastr: ToastrService, message = 'Added to compare') {
	const active = toastr.success(message);
	if (!active) throw new Error('the same words are on screen already');
	vi.advanceTimersByTime(1);
	const toast = active.toastRef.componentInstance as ShopToast;
	const host = active.portal.location.nativeElement as HTMLElement;
	active.portal.changeDetectorRef.detectChanges();
	return { active, toast, host };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
	vi.useRealTimers();
	document.body.querySelector('.overlay-container')?.remove();
});

describe('ShopToast', () => {
	it('reads the page address without its filters or anchor', () => {
		expect(pathOf('/en/collections/sarees?sort=new#top')).toBe('/en/collections/sarees');
		expect(pathOf('/en/cart')).toBe('/en/cart');
	});

	it('draws its words as text with a translated ×, and closes after 5 seconds', () => {
		const { toastr } = setup();
		const { host, toast } = show(toastr, 'Added <b>Tant</b>');
		const close = host.querySelector('.toast-close-button') as HTMLButtonElement;
		expect([close.title, close.getAttribute('aria-label')]).toEqual(['Close', 'Close']);
		const words = host.querySelector('.toast-message') as HTMLElement;
		expect([words.textContent?.trim(), words.getAttribute('role')]).toEqual(['Added <b>Tant</b>', 'alert']);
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

	it('closes by its × and by a click anywhere on it', () => {
		const { toastr } = setup();
		const first = show(toastr, 'One');
		const tapped = vi.fn();
		first.active.onTap.subscribe(tapped);
		first.host.click();
		expect(first.toast.state()).toBe('removed');
		first.host.click();
		expect(tapped).toHaveBeenCalledOnce();
		const second = show(toastr, 'Two');
		(second.host.querySelector('.toast-close-button') as HTMLButtonElement).click();
		expect(second.toast.state()).toBe('removed');
	});

	it('the same words again start its clock anew instead of a second toast', () => {
		const { toastr } = setup();
		const { toast } = show(toastr, 'Could not load');
		vi.advanceTimersByTime(4000);
		toastr.success('Could not load');
		vi.advanceTimersByTime(4000);
		expect([toast.state(), toastr.toasts.length]).toEqual(['active', 1]);
	});

	it('another page closes what was on screen; the step that opens the page keeps its toast', async () => {
		const { toastr, router } = setup();
		await router.navigateByUrl('/one');
		const old = show(toastr, 'Old news');
		vi.advanceTimersByTime(SAME_STEP_MS);
		// Signed in, then sent to the account: the toast raised by the sign-in goes along.
		const fresh = show(toastr, 'Signed in');
		const moved = router.navigateByUrl('/two');
		await vi.advanceTimersByTimeAsync(5);
		await moved;
		expect([old.toast.state(), fresh.toast.state()]).toEqual(['removed', 'active']);
		// A filter change is not another page.
		fresh.host.dispatchEvent(new Event('mouseenter'));
		vi.advanceTimersByTime(SAME_STEP_MS);
		await router.navigateByUrl('/two?page=2');
		expect(fresh.toast.state()).toBe('active');
		// The next page the shopper opens closes it.
		const away = router.navigateByUrl('/one');
		await vi.advanceTimersByTimeAsync(5);
		await away;
		expect(fresh.toast.state()).toBe('removed');
	});
});
