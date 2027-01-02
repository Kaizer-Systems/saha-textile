import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { BusinessesGateway } from '@core/business/businesses.gateway';
import { DateRulesGateway } from '@core/date-rules/date-rules.gateway';
import { dayLimits, pickDay } from '@core/date-rules/day-limits.testing';
import { PurchasingGateway } from '@core/purchasing/purchasing.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { BusinessForm } from './business-form';
import en from '../../../../public/assets/i18n/en.json';

import type { Business, BusinessWrite, DateBoundsQuery } from '@saha-textile/contracts';

/**
 * The two days of the agreement a business's set-offs stand on (date rules, Part 9): picked in the calendar only, the end
 * no earlier than the day it was signed, and nothing sent while one of them can't be used.
 */

vi.mock('@core/business/businesses.gateway', async (original) => ({
	...(await original<typeof import('@core/business/businesses.gateway')>()),
	injectZoneChoicesQuery: () => ({ data: () => [] }),
	injectSetOffSwitchQuery: () => ({ data: () => ({ on: true }) }),
}));
vi.mock('@core/purchasing/stock.gateway', async (original) => ({
	...(await original<typeof import('@core/purchasing/stock.gateway')>()),
	injectShopDetailsQuery: () => ({ data: () => ({ homeStateCode: '19' }) }),
}));

const TODAY = '2026-12-26';
const ROY = {
	id: 'biz_roy',
	legalName: 'Roy Textiles LLP',
	tradeName: '',
	businessType: 'llp',
	gstin: null,
	pan: null,
	stateCode: '19',
	registeredAddress: { line: '1 College Street', city: 'Kolkata', pin: '700073' },
	contacts: [],
	roles: {
		customer: { zoneId: 'zone_retail', creditLimitINR: 0, creditDays: 30, standing: 'active' },
		supplier: true,
	},
	kind: 'unregistered',
	supplier: { paymentTermsDays: 45, usesItemCodes: false },
	setOff: {
		mode: 'agreement',
		reference: 'STS/2025/04',
		signedOn: '2025-04-01',
		validUntil: '2026-03-31',
		mediaId: 'med_1',
	},
	addresses: [],
	notes: null,
	active: true,
	revision: 4,
} as unknown as Business;

async function mount(business = ROY) {
	const gateway = {
		get: vi.fn(() => of(business)),
		save: vi.fn((_id: string, _body: BusinessWrite) => of(ROY)),
	};
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	const upToToday = dayLimits(TODAY).provider.useValue;
	const anyDay = dayLimits(TODAY, { last: null }).provider.useValue;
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
			{ provide: BusinessesGateway, useValue: gateway },
			{ provide: PurchasingGateway, useValue: { states: () => of([]), checkGstin: vi.fn() } },
			{ provide: NotificationService, useValue: notifier },
			{ provide: Router, useValue: { navigate: vi.fn() } },
			{ provide: NgbModal, useValue: { open: vi.fn() } },
			{ provide: QueryClient, useValue: { invalidateQueries: vi.fn(async () => undefined) } },
			{ provide: AuthStore, useValue: { permissions: () => ['business.settle'] } },
			{ provide: ActivatedRoute, useValue: { snapshot: { paramMap: convertToParamMap({ id: ROY.id }) } } },
			{
				provide: DateRulesGateway,
				useValue: {
					bounds: (query: DateBoundsQuery) =>
						(query.field === 'businessAgreement.signedOn' ? upToToday : anyDay).bounds(query),
				},
			},
		],
	});
	const fixture = TestBed.createComponent(BusinessForm);
	// Without the page around it, whose links need a real router.
	fixture.componentRef.setInput('inPopup', true);
	const shown = async () => {
		fixture.detectChanges();
		await fixture.whenStable();
		fixture.detectChanges();
	};
	await shown();
	const page = fixture.nativeElement as HTMLElement;
	const box = (id: string) => page.querySelector(`#setoff_${id}`) as HTMLInputElement;
	const pick = async (id: string, day: string) => {
		pickDay(box(id), day);
		await shown();
	};
	const save = async () => {
		await fixture.componentInstance.save();
		return gateway.save.mock.lastCall?.[1].setOff;
	};
	const why = (id: string) => page.querySelector(`#setoff_${id}_note`)?.textContent?.trim();
	return { gateway, notifier, page, form: fixture.componentInstance, box, pick, save, why, shown };
}

describe('the days of a set-off agreement', () => {
	it('shows the saved days in words, and a day written into the page changes nothing', async () => {
		const { box, save, gateway, shown } = await mount();
		expect([box('signed_on').value, box('valid_until').value]).toEqual(['Tue, 1 Apr 2025', 'Tue, 31 Mar 2026']);
		for (const input of [box('signed_on'), box('valid_until')]) {
			expect([input.type, input.readOnly]).toEqual(['text', true]);
			input.removeAttribute('readonly');
			input.value = '2099-01-01';
			input.dispatchEvent(new Event('input', { bubbles: true }));
			input.dispatchEvent(new Event('change', { bubbles: true }));
		}
		await shown();
		expect(await save()).toBeUndefined();
		expect(gateway.save).toHaveBeenCalledTimes(1);
	});

	it('an agreement renewed: the old end can no longer stand, and the form is not sent until it moves too', async () => {
		const { box, pick, save, why, gateway } = await mount();
		await pick('signed_on', '2026-04-01');
		expect(why('valid_until')).toBe(
			'Valid until 31 Mar 2026 is before it was signed (1 Apr 2026). Choose a day from 1 Apr 2026 on.',
		);
		await save();
		expect(gateway.save).not.toHaveBeenCalled();
		await pick('valid_until', '2027-03-31');
		expect(box('valid_until').classList).not.toContain('is-invalid');
		expect(await save()).toMatchObject({ signedOn: '2026-04-01', validUntil: '2027-03-31' });
	});

	it('signed after today is not sent either; without a last day it holds until it is ended', async () => {
		const { pick, save, why, gateway } = await mount();
		await pick('valid_until', '');
		await pick('signed_on', '2026-12-27');
		expect(why('signed_on')).toContain('Signed on 27 Dec 2026 is after today.');
		await save();
		expect(gateway.save).not.toHaveBeenCalled();
		await pick('signed_on', TODAY);
		expect(await save()).toMatchObject({ signedOn: TODAY, validUntil: null });
	});

	it('an agreement that lacks a part is not saved, and each box says what is missing', async () => {
		const never = { ...ROY, setOff: { mode: 'never' } } as Business;
		const { page, form, pick, save, shown, gateway } = await mount(never);
		const said = () => [...page.querySelectorAll('.invalid-feedback')].map((at) => at.textContent?.trim());
		const [reference, signedOn, copy] = [
			'Type the agreement’s reference.',
			'Pick the day the agreement was signed.',
			'Choose the signed copy of the agreement.',
		];
		(page.querySelector('#setoff_agreement') as HTMLInputElement).click();
		await shown();
		// Nothing is blamed before Save was pressed.
		expect(said()).toEqual([]);
		await save();
		await shown();
		expect(said()).toEqual([reference, signedOn, copy]);
		await pick('signed_on', '2026-04-01');
		expect(said()).toEqual([reference, copy]);
		const typed = page.querySelector('#setoff_reference') as HTMLInputElement;
		typed.value = 'STS/2026/04';
		typed.dispatchEvent(new Event('input'));
		await save();
		await shown();
		expect(said()).toEqual([copy]);
		expect(gateway.save).not.toHaveBeenCalled();
		form.setOffCopy.set({ assetId: 'med_2', name: 'agreement.pdf' });
		expect(await save()).toEqual({
			mode: 'agreement',
			reference: 'STS/2026/04',
			signedOn: '2026-04-01',
			validUntil: null,
			mediaId: 'med_2',
		});
	});

	it('"Off" lacks nothing', async () => {
		const { page, save, shown, gateway } = await mount();
		(page.querySelector('#setoff_never') as HTMLInputElement).click();
		await shown();
		expect(await save()).toEqual({ mode: 'never' });
		expect(gateway.save).toHaveBeenCalledTimes(1);
	});

	it('says the API’s refusal in the same words, at its box until another day is picked', async () => {
		const { page, pick, save, shown, gateway, notifier } = await mount();
		await pick('signed_on', '2025-05-01');
		const params = {
			field: 'businessAgreement.signedOn',
			sent: '2025-05-01',
			why: 'after_today',
			last: '2025-04-30',
			today: '2025-04-30',
		};
		gateway.save.mockReturnValueOnce(
			throwError(
				() =>
					new HttpErrorResponse({
						status: 400,
						error: {
							error: {
								issues: [
									{ path: ['setOff', 'signedOn'], code: 'date_after_today', message: 'x', params },
								],
							},
						},
					}),
			),
		);
		await save();
		const why = 'Signed on 1 May 2025 is after today.';
		expect(notifier.showError).toHaveBeenCalledWith(expect.stringContaining(why));
		await shown();
		const said = () => [...page.querySelectorAll('.invalid-feedback')].map((at) => at.textContent?.trim());
		expect(said()).toEqual([expect.stringContaining(why)]);
		await pick('signed_on', '2025-04-15');
		expect(said()).toEqual([]);
	});
});
