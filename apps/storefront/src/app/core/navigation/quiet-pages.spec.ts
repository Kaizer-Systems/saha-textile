import { APP_BASE_HREF, Location, LocationStrategy, PathLocationStrategy, PlatformLocation } from '@angular/common';
import { MOCK_PLATFORM_LOCATION_CONFIG, MockPlatformLocation } from '@angular/common/testing';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';

import { describe, expect, it } from 'vitest';

import { injectPopupMustWait, isQuietPath } from './quiet-pages';

describe('isQuietPath (one list for the newsletter and event popups)', () => {
	it.each([
		'/auth/login?next=1',
		'/auth/register',
		'/auth/activate?token=a1',
		'/auth/verify-email?token=b2',
		'/offers',
		'/offers?stop=c3',
		'/offers?confirm=d4',
		'/cart',
		'/cart#gift',
		'/checkout',
		'/checkout/payment-return?order=e5',
		'/pay/aB3_x-9QwErTyUiOp',
		'/account/orders',
	])('%s is quiet', (path) => {
		expect(isQuietPath(path)).toBe(true);
	});

	it.each([
		'',
		'/',
		'/collections/sarees?page=2',
		'/product/tant-saree',
		'/offer',
		'/cartoons',
		'/authors',
		'/payment',
	])('%s is an ordinary page', (path) => {
		expect(isQuietPath(path)).toBe(false);
	});
});

describe('injectPopupMustWait', () => {
	const mustWait = (address: string, navigated: boolean) => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			providers: [
				{ provide: Router, useValue: { navigated, url: '/' } },
				{ provide: APP_BASE_HREF, useValue: '/bn' },
				{ provide: MOCK_PLATFORM_LOCATION_CONFIG, useValue: { startUrl: `https://shop.test${address}` } },
				{ provide: PlatformLocation, useClass: MockPlatformLocation },
				{ provide: LocationStrategy, useClass: PathLocationStrategy },
			],
		});
		const check = TestBed.runInInjectionContext(() => injectPopupMustWait());
		return { check, location: TestBed.inject(Location) };
	};

	it('reads the address shown without its language, not the router', () => {
		expect(mustWait('/bn/auth/login', true).check()).toBe(true);
		const { check, location } = mustWait('/bn/product/tant-saree', true);
		expect(check()).toBe(false);
		location.go('/offers?stop=c3');
		expect(check()).toBe(true);
	});

	it("waits on any page until the router's first navigation ends", () => {
		expect(mustWait('/bn/product/tant-saree', false).check()).toBe(true);
	});
});
