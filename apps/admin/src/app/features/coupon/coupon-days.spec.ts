import { NO_ERRORS_SCHEMA } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbNavModule } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { expect, it, vi } from 'vitest';

import { CouponsGateway } from '@core/coupons/coupons.gateway';
import { dayLimits, pickDay, refusedDay, saidBy, writeInto } from '@core/date-rules/day-limits.testing';
import { OrdersGateway } from '@core/orders/orders.gateway';
import { NotificationService } from '@data-access/services/notification.service';
import { ProductService } from '@data-access/services/product.service';
import { DateBox } from '@shared/ui/date-box/date-box';

import { CouponBuilder, blankCoupon } from './coupon-builder';
import en from '../../../../public/assets/i18n/en.json';

import type { Coupon, CouponWrite } from '@saha-textile/contracts';

/** When a coupon starts and ends (date rules, Part 9): picked, from now on, the end after the start. */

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
			{ provide: OrdersGateway, useValue: {} },
			{ provide: ProductService, useValue: { getCatalogProducts: () => of({ items: [] }) } },
			{ provide: NotificationService, useValue: { showSuccess: vi.fn(), showError: vi.fn() } },
			{ provide: QueryClient, useValue: { invalidateQueries: vi.fn(async () => undefined) } },
		],
	});
	TestBed.overrideComponent(CouponBuilder, {
		set: { imports: [TranslocoTestingModule, NgbNavModule, DateBox], schemas: [NO_ERRORS_SCHEMA] },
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
	const box = (end: 'from' | 'until') =>
		(fixture.nativeElement as HTMLElement).querySelector(`#cpn_${end}`) as HTMLInputElement;
	const pick = async (end: 'from' | 'until', at: string) => {
		pickDay(box(end), at);
		await shown();
	};
	const sent = () => gateway.save.mock.lastCall?.[1];
	return { form, gateway, box, pick, sent, shown };
}

it('keeps the days it was saved with, and a day written into the page changes nothing', async () => {
	const { form, box, sent, shown } = await open('cpn_1');
	expect(saidBy(box('from'))).toEqual({ day: 'Sun, 1 Nov 2026 · 12:00 am', why: undefined });
	expect(saidBy(box('until'))).toEqual({ day: 'Thu, 31 Dec 2026 · 11:59 pm', why: undefined });
	for (const end of ['from', 'until'] as const) {
		expect([box(end).type, box(end).readOnly]).toEqual(['text', true]);
		writeInto(box(end), '2099-01-01T00:00');
	}
	await shown();
	await form.save(true);
	expect(sent()).toMatchObject({ validFrom: PUJO.validFrom, validUntil: PUJO.validUntil });
});

it('starts from now on and ends after its start, or it can’t be saved', async () => {
	const { form, gateway, box, pick, sent } = await open(null);
	form.patch({ code: 'NEW10', title: 'New year' });
	await pick('from', '2026-12-01T00:00');
	expect(saidBy(box('from')).why).toContain('Coupon starts 1 Dec 2026, 12:00 am has already passed.');
	expect(form.canSave()).toBe(false);
	await form.save(true);
	expect(gateway.save).not.toHaveBeenCalled();
	await pick('from', '2027-01-01T00:00');
	await pick('until', '2026-12-31T23:59');
	expect(saidBy(box('until')).why).toContain('Coupon ends 31 Dec 2026, 11:59 pm is not after the start');
	expect(form.canSave()).toBe(false);
	await pick('until', '2027-01-31T23:59');
	expect(form.canSave()).toBe(true);
	await form.save(true);
	expect(sent()).toMatchObject({ validFrom: '2026-12-31T18:30:00.000Z', validUntil: '2027-01-31T18:29:00.000Z' });
});

it('a copy has no days: it doesn’t end with the old one', async () => {
	const { form, box } = await open(null, 'cpn_1');
	expect([box('from').value, box('until').value]).toEqual(['', '']);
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
