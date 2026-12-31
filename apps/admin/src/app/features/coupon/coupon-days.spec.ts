import { NO_ERRORS_SCHEMA } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbNavModule } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { expect, it, vi } from 'vitest';

import { CouponsGateway } from '@core/coupons/coupons.gateway';
import { dayLimits, pickRange, rangeSaid, refusedDay } from '@core/date-rules/day-limits.testing';
import { NotificationService } from '@data-access/services/notification.service';
import { ProductService } from '@data-access/services/product.service';
import { RangeBox } from '@shared/ui/range-box/range-box';

import { CouponBuilder, blankCoupon } from './coupon-builder';
import en from '../../../../public/assets/i18n/en.json';

import type { Coupon, CouponWrite } from '@saha-textile/contracts';

/** When a coupon starts and ends (date rules, Part 9): picked, from now on, the end after the start, in one box. */

vi.mock('@data-access/queries/category.queries', () => ({ injectCategoriesQuery: () => ({ data: () => undefined }) }));
vi.mock('@data-access/queries/product-tag.queries', async (original) => ({
	...(await original<object>()),
	injectProductTagOptionsQuery: () => ({ data: () => [] }),
}));
vi.mock('@core/coupons/coupons.gateway', async (original) => ({
	...(await original<typeof import('@core/coupons/coupons.gateway')>()),
	injectSwitchedOnCouponsQuery: () => ({ data: () => undefined }),
	injectWelcomeCouponQuery: () => ({ data: () => null }),
}));

const TODAY = '2026-12-26';
/** On since 1 November, until the end of the year. */
const PUJO = {
	...blankCoupon(),
	id: 'cpn_1',
	code: 'PUJO10',
	title: 'Pujo',
	enabled: true,
	revision: 2,
	usedCount: 0,
	validFrom: '2026-10-31T18:30:00.000Z',
	validUntil: '2026-12-31T18:29:00.000Z',
} as unknown as Coupon;

async function open(id: string | null, from: string | null = null) {
	const gateway = { get: vi.fn(() => of(PUJO)), save: vi.fn((_id: string | null, _coupon: CouponWrite) => of(PUJO)) };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			TranslocoTestingModule.forRoot({
				langs: { en },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			dayLimits(TODAY, { first: { on: `${TODAY}T04:30:00.000Z`, why: 'before_now' }, last: null }).provider,
			{
				provide: ActivatedRoute,
				useValue: {
					snapshot: {
						paramMap: convertToParamMap(id ? { id } : {}),
						queryParamMap: convertToParamMap(from ? { from } : {}),
					},
				},
			},
			{ provide: Router, useValue: { navigate: vi.fn(async () => true) } },
			{ provide: CouponsGateway, useValue: gateway },
			{ provide: ProductService, useValue: { getCatalogProducts: () => of({ items: [] }) } },
			{ provide: NotificationService, useValue: { showSuccess: vi.fn(), showError: vi.fn() } },
			{ provide: QueryClient, useValue: { invalidateQueries: vi.fn(async () => undefined) } },
		],
	});
	TestBed.overrideComponent(CouponBuilder, {
		set: { imports: [TranslocoTestingModule, NgbNavModule, RangeBox], schemas: [NO_ERRORS_SCHEMA] },
	});
	const fixture = TestBed.createComponent(CouponBuilder);
	const form = fixture.componentInstance;
	form.active = 'dates';
	const shown = async () => {
		fixture.detectChanges();
		await fixture.whenStable();
		fixture.detectChanges();
	};
	await shown();
	const box = () => (fixture.nativeElement as HTMLElement).querySelector('#cpn_window') as HTMLElement;
	const pick = async (from: string, to = '') => {
		pickRange(box(), from, to);
		await shown();
	};
	const sent = () => gateway.save.mock.lastCall?.[1];
	return { form, gateway, box, pick, sent };
}

it('keeps the days and times it was saved with, and has nothing to write another into', async () => {
	const { form, box, sent } = await open('cpn_1');
	expect(rangeSaid(box())).toEqual({ days: '1 Nov – 31 Dec 2026', times: ['00:00', '23:59'], why: undefined });
	expect(box().tagName).toBe('A');
	await form.save(true);
	expect(sent()).toMatchObject({ validFrom: PUJO.validFrom, validUntil: PUJO.validUntil });
});

it('starts from now on and ends after its start, or it can’t be saved', async () => {
	const { form, gateway, box, pick, sent } = await open(null);
	form.patch({ code: 'NEW10', title: 'New year' });
	await pick('2026-12-01T00:00', '2027-01-31T23:59');
	expect(rangeSaid(box()).why).toContain('Coupon starts 1 Dec 2026, 12:00 am has already passed.');
	expect(form.canSave()).toBe(false);
	await form.save(true);
	expect(gateway.save).not.toHaveBeenCalled();
	await pick('2027-01-01T00:00', '2026-12-31T23:59');
	expect(rangeSaid(box()).why).toContain('Coupon starts 1 Jan 2027, 12:00 am is not before the end');
	expect(form.canSave()).toBe(false);
	await pick('2027-01-01T00:00', '2027-01-31T23:59');
	expect(form.canSave()).toBe(true);
	await form.save(true);
	expect(sent()).toMatchObject({ validFrom: '2026-12-31T18:30:00.000Z', validUntil: '2027-01-31T18:29:00.000Z' });
});

it('a copy has no days: it doesn’t end with the old one', async () => {
	const { form, box } = await open(null, 'cpn_1');
	expect(rangeSaid(box())).toEqual({ days: 'Start date → End date', times: ['', ''], why: undefined });
	expect(form.draft()).toMatchObject({ code: '', title: 'Pujo', validFrom: null, validUntil: null, enabled: false });
});

it('says the API’s refusal of a day in the same words', async () => {
	const { form, gateway } = await open('cpn_1');
	gateway.save.mockReturnValueOnce(
		throwError(() => refusedDay('coupon.validUntil', '2026-12-01T04:30:00.000Z', 'before_now')),
	);
	await form.save(true);
	expect(form.error()).toContain('Coupon ends 1 Dec 2026, 10:00 am has already passed.');
});
