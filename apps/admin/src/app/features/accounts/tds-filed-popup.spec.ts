// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';
import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { TDS_KEYS, TdsGateway } from '@core/accounts/tds.gateway';
import { pickDay } from '@core/date-rules/day-limits.testing';
import { dayRules } from '@core/date-rules/day-rules.testing';
import { NotificationService } from '@data-access/services/notification.service';
import { FmPicker } from '@features/media/file-manager/fm-picker';

import { TdsFiledPopup, type TdsFiledStart } from './tds-filed-popup';

import type { TdsFilingState } from '@saha-textile/contracts';

/**
 * Marking a quarter's TDS return as filed, on its approved example: October to December 2026, 3 deductions of ₹8,000,
 * filed on 25 January 2027; then the correction of it after a payment entered on 3 February.
 */

const ABOUT: TdsFiledStart = { quarter: '2026-Q3', to: '2026-12-31', filed: 0, lastFiledOn: null };
const CORRECTION: TdsFiledStart = { ...ABOUT, filed: 1, lastFiledOn: '2027-01-25' };
const held = (count: number, amountINR: number): TdsFilingState => ({
	mayFile: true,
	count,
	amountINR,
	filed: 0,
	filing: null,
});
const WORDS = {
	tds_mark_filed_title: 'Mark the TDS return of {{quarter}} as filed',
	tds_mark_corrected_title: 'Mark a correction of the TDS return of {{quarter}} as filed',
	tds_change_kept_body: '{{count}} deductions, {{amount}}.',
	tds_change_kept_body_one: '{{count}} deduction, {{amount}}.',
	tds_problem_tds_earlier_quarter_unfiled: 'Mark {{quarter}} as filed first.',
};

afterEach(() => {
	vi.useRealTimers();
});

async function mount(
	options: {
		about?: TdsFiledStart | null;
		today?: string;
		markFiled?: () => unknown;
		filing?: (quarter: string, on: string) => unknown;
	} = {},
) {
	TestBed.resetTestingModule();
	const today = options.today ?? '2027-01-25';
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(new Date(`${today}T06:00:00.000Z`));
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	const active = { close: vi.fn(), dismiss: vi.fn() };
	const gateway = {
		filing: vi.fn(options.filing ?? ((_quarter: string, _on: string) => of(held(3, 8_000)))),
		markFiled: vi.fn(options.markFiled ?? (() => of(held(3, 8_000)))),
	};
	const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const invalidate = vi.spyOn(queries, 'invalidateQueries');
	const pickers: { content: unknown; componentInstance: { start: ReturnType<typeof vi.fn> } }[] = [];
	let picked: Promise<unknown> = Promise.resolve(null);
	TestBed.configureTestingModule({
		imports: [
			TdsFiledPopup,
			TranslocoTestingModule.forRoot({
				langs: { en: WORDS },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			dayRules(today).provider,
			provideTanStackQuery(queries),
			{ provide: TdsGateway, useValue: gateway },
			{ provide: NotificationService, useValue: notifier },
			{ provide: NgbActiveModal, useValue: active },
			{
				provide: NgbModal,
				useValue: {
					open: vi.fn((content: unknown) => {
						const ref = { content, componentInstance: { start: vi.fn() }, result: picked };
						pickers.push(ref);
						return ref;
					}),
				},
			},
		],
	});
	const fixture = TestBed.createComponent(TdsFiledPopup);
	const popup = fixture.componentInstance;
	const settle = async () => {
		for (let i = 0; i < 6; i++) {
			await new Promise((resolve) => setTimeout(resolve, 0));
			fixture.detectChanges();
		}
	};
	const about = options.about === undefined ? ABOUT : options.about;
	if (about) popup.start(about);
	fixture.detectChanges();
	await settle();
	const page = fixture.nativeElement as HTMLElement;
	const el = <T extends HTMLElement = HTMLElement>(selector: string) => page.querySelector(selector) as T | null;
	const type = async (value: string) => {
		const box = el<HTMLInputElement>('#tds_receipt_number') as HTMLInputElement;
		box.value = value;
		box.dispatchEvent(new Event('input'));
		await settle();
	};
	return {
		popup,
		page,
		el,
		type,
		settle,
		save: () => el<HTMLButtonElement>('#tds_filed_save') as HTMLButtonElement,
		figures: () => el('#tds_filed_figures')?.textContent?.trim(),
		notifier,
		active,
		gateway,
		invalidate,
		pickers,
		pickWith: (value: Promise<unknown>): void => {
			picked = value;
		},
	};
}

describe('the window that marks a TDS return filed', () => {
	it('shows, reads and saves nothing until it is told which quarter', async () => {
		const { popup, el, gateway } = await mount({ about: null });
		expect(el('.modal-body')).toBeNull();
		expect(popup.after()).toEqual([{ event: 'period_over', on: null }]);
		await popup.save();
		expect(gateway.filing).not.toHaveBeenCalled();
		expect(gateway.markFiled).not.toHaveBeenCalled();
	});

	it('names the quarter, and says what the return held by the day it was filed', async () => {
		const { el, figures, gateway, settle } = await mount({
			filing: (_quarter, on) => of(on === '2027-01-20' ? held(1, 3_000) : held(3, 8_000)),
		});
		expect(el('.modal-title')?.textContent?.trim()).toBe('Mark the TDS return of 2026-Q3 as filed');
		expect(figures()).toBe('3 deductions, ₹8,000.00.');
		// The day opens on today; another day reads what had been entered by then.
		expect(gateway.filing).toHaveBeenLastCalledWith('2026-Q3', '2027-01-25');
		pickDay(el('#tds_filed_on'), '2027-01-20');
		await settle();
		expect(gateway.filing).toHaveBeenLastCalledWith('2026-Q3', '2027-01-20');
		expect(figures()).toBe('1 deduction, ₹3,000.00.');
	});

	it('is filed with a receipt number of ten characters or more and a day after the quarter, then closes', async () => {
		const { popup, el, type, save, settle, gateway, invalidate, notifier, active } = await mount();
		popup.acknowledgement.set({ assetId: 'ma_1', name: 'receipt.pdf' });
		expect(save().disabled).toBe(true);
		await type('  123456789  ');
		expect(save().disabled).toBe(true);
		await type(' 123456789012345 ');
		expect(save().disabled).toBe(false);
		// The quarter runs to 31 December: its return is filed from 1 January on, and not after today.
		for (const wrong of ['2026-12-31', '2027-01-26']) {
			pickDay(el('#tds_filed_on'), wrong);
			await settle();
			expect(save().disabled).toBe(true);
		}
		pickDay(el('#tds_filed_on'), '2027-01-25');
		await settle();
		expect(save().disabled).toBe(false);
		save().click();
		await vi.waitFor(() => expect(active.close).toHaveBeenCalledWith(true));
		expect(gateway.markFiled).toHaveBeenCalledExactlyOnceWith({
			quarter: '2026-Q3',
			filed: 0,
			receipt: '123456789012345',
			filedOn: '2027-01-25',
			acknowledgement: { assetId: 'ma_1', name: 'receipt.pdf' },
			count: 3,
			amountINR: 8_000,
		});
		expect(invalidate).toHaveBeenCalledWith({ queryKey: TDS_KEYS.all });
		expect(notifier.showSuccess).toHaveBeenCalledWith('accounts_gst_filed_saved');
		// A success message dismisses every open pop-up: the page hears the answer only when this one is closed before it.
		expect(active.close.mock.invocationCallOrder[0]).toBeLessThan(
			notifier.showSuccess.mock.invocationCallOrder[0] ?? 0,
		);
		expect(popup.busy()).toBe(false);
	});

	it('marks a correction in the same window, from the day of the last filing on', async () => {
		const { el, type, save, settle, gateway } = await mount({
			about: CORRECTION,
			today: '2027-02-03',
			filing: () => of(held(4, 9_000)),
		});
		expect(el('.modal-title')?.textContent?.trim()).toBe('Mark a correction of the TDS return of 2026-Q3 as filed');
		await type('543210987654321');
		pickDay(el('#tds_filed_on'), '2027-01-24');
		await settle();
		expect(save().disabled).toBe(true);
		pickDay(el('#tds_filed_on'), '2027-02-03');
		await settle();
		save().click();
		await vi.waitFor(() =>
			expect(gateway.markFiled).toHaveBeenCalledWith(
				expect.objectContaining({ filed: 1, filedOn: '2027-02-03', count: 4, amountINR: 9_000 }),
			),
		);
	});

	it('stays open when refused, says why in words, and reads the quarter again', async () => {
		const code = 'tds_earlier_quarter_unfiled';
		const issues = [{ path: ['quarter'], code, message: code, params: { quarter: '2026-Q2' } }];
		const { type, save, gateway, notifier, active, invalidate, popup } = await mount({
			markFiled: () => throwError(() => ({ error: { error: { message: code, issues } } })),
		});
		await type('123456789012345');
		save().click();
		await vi.waitFor(() => expect(notifier.showError).toHaveBeenCalledWith('Mark 2026-Q2 as filed first.'));
		expect(active.close).not.toHaveBeenCalled();
		expect(invalidate).toHaveBeenCalledWith({ queryKey: TDS_KEYS.all });
		await vi.waitFor(() => expect(popup.busy()).toBe(false));
		expect(gateway.filing.mock.calls.length).toBeGreaterThan(1);
	});

	it('can’t be saved while the figures are not read, however it is asked', async () => {
		const { type, save, popup, gateway, figures } = await mount({
			filing: () => throwError(() => new Error('offline')),
		});
		await type('123456789012345');
		expect(figures()).toBeUndefined();
		expect(save().disabled).toBe(true);
		await popup.save();
		expect(gateway.markFiled).not.toHaveBeenCalled();
		const early = await mount();
		await early.popup.save();
		expect(early.gateway.markFiled).not.toHaveBeenCalled();
	});

	it('takes the acknowledgement from the media library, removes it, and keeps none when nothing is picked', async () => {
		const harness = await mount();
		const { popup, el, page, pickers, settle } = harness;
		harness.pickWith(
			Promise.resolve([{ assetId: 'ma_1', versionId: null, name: 'receipt.pdf', thumbnailUrl: null }]),
		);
		el('#tds_ack')?.click();
		await vi.waitFor(() => expect(popup.acknowledgement()).toEqual({ assetId: 'ma_1', name: 'receipt.pdf' }));
		expect(pickers[0]?.content).toBe(FmPicker);
		expect(pickers[0]?.componentInstance.start).toHaveBeenCalledWith({
			title: 'accounts_ack_file',
			accept: 'any',
			max: 1,
			already: 0,
			profile: null,
		});
		await settle();
		expect(page.textContent).toContain('receipt.pdf');
		expect(el('#tds_ack')).toBeNull();
		el('a[title="accounts_remove_attachment"]')?.click();
		await settle();
		expect(popup.acknowledgement()).toBeNull();
		expect(el('#tds_ack')).not.toBeNull();

		const closed = Promise.reject(new Error('closed'));
		void closed.catch(() => undefined);
		harness.pickWith(closed);
		await popup.attachAck();
		harness.pickWith(Promise.resolve([]));
		await popup.attachAck();
		expect(popup.acknowledgement()).toBeNull();
	});

	it('closes with nothing changed from its two buttons', async () => {
		const { page, active, gateway } = await mount();
		page.querySelector<HTMLButtonElement>('.btn-close')?.click();
		page.querySelector<HTMLButtonElement>('.modal-footer .btn-outline')?.click();
		expect(active.dismiss).toHaveBeenCalledTimes(2);
		expect(gateway.markFiled).not.toHaveBeenCalled();
	});
});
