import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { JobsPausedBanner } from './jobs-paused';

import type { JobsPausedNotice } from '@saha-textile/contracts';

const notice = signal<JobsPausedNotice | undefined>(undefined);
vi.mock('@core/jobs-paused/jobs-paused.gateway', () => ({ injectJobsPausedQuery: () => ({ data: notice }) }));

/** The banner's two keys, as the admin's own catalogues hold them. */
const words = (lang: 'en' | 'bn') => {
	const all = JSON.parse(readFileSync(resolve(process.cwd(), `public/assets/i18n/${lang}.json`), 'utf8')) as Record<
		string,
		string
	>;
	return { jobs_paused_title: all['jobs_paused_title'], jobs_paused_body: all['jobs_paused_body'] };
};

function render(lang: 'en' | 'bn' = 'en') {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			JobsPausedBanner,
			TranslocoTestingModule.forRoot({
				langs: { en: words('en'), bn: words('bn') },
				translocoConfig: { availableLangs: ['en', 'bn'], defaultLang: lang },
				preloadLangs: true,
			}),
		],
	});
	const fixture = TestBed.createComponent(JobsPausedBanner);
	fixture.detectChanges();
	const banner = () => {
		fixture.detectChanges();
		return (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>('.alert');
	};
	return { fixture, banner };
}

const paused = (secondsLeft: number): JobsPausedNotice => ({ pausedUntil: '2026-12-07T10:01:00.000Z', secondsLeft });

afterEach(() => {
	notice.set(undefined);
	vi.useRealTimers();
});

describe('the background-jobs-paused banner (F-D1, F-P1)', () => {
	it('shows nothing while the jobs run, or before the API has answered', () => {
		const { banner } = render();
		expect(banner()).toBeNull();
		notice.set({ pausedUntil: null, secondsLeft: 0 });
		expect(banner()).toBeNull();
	});

	it('is the admin’s own warning alert, in the words drawn, bold first sentence', () => {
		const { banner } = render();
		notice.set(paused(60));
		const alert = banner();
		// alert alert-warning py-2, as on the bank link pop-up, and the picture's 16 px below it.
		expect([...(alert?.classList ?? [])].sort()).toEqual(['alert', 'alert-warning', 'mb-3', 'py-2']);
		expect(alert?.getAttribute('role')).toBe('status');
		expect(alert?.querySelector('b')?.textContent).toBe('Background jobs paused for about a minute.');
		expect(alert?.textContent?.trim()).toBe(
			'Background jobs paused for about a minute. The server that runs them is being moved. Photo uploads, emails and search updates wait, then carry on by themselves; nothing is lost. Orders and the shop keep working.',
		);
	});

	it('speaks Bengali in the Bengali admin', () => {
		const { banner } = render('bn');
		notice.set(paused(60));
		expect(banner()?.querySelector('b')?.textContent).toBe(
			'ব্যাকগ্রাউন্ডে চলা কাজ প্রায় এক মিনিটের জন্য থেমে আছে।',
		);
		expect(banner()?.textContent).toContain('কিছু হারায় না। অর্ডার আর দোকান আগের মতোই চলছে।');
	});

	it('goes by itself when its seconds run out, even if the API is never heard from again', () => {
		vi.useFakeTimers();
		const { banner } = render();
		notice.set(paused(60));
		expect(banner()).not.toBeNull();
		vi.advanceTimersByTime(59_999);
		expect(banner()).not.toBeNull();
		vi.advanceTimersByTime(1);
		expect(banner()).toBeNull();
	});

	it('follows each new answer: a shorter time, a clear, and a pause again', () => {
		vi.useFakeTimers();
		const { banner } = render();
		notice.set(paused(60));
		expect(banner()).not.toBeNull();
		vi.advanceTimersByTime(50_000);
		notice.set(paused(30));
		expect(banner()).not.toBeNull();
		// The first answer's timer is gone: the banner stays past its 60 seconds, to the new answer's 30.
		vi.advanceTimersByTime(15_000);
		expect(banner()).not.toBeNull();
		vi.advanceTimersByTime(15_000);
		expect(banner()).toBeNull();
		notice.set(paused(45));
		expect(banner()).not.toBeNull();
		notice.set({ pausedUntil: null, secondsLeft: 0 });
		expect(banner()).toBeNull();
	});
});
