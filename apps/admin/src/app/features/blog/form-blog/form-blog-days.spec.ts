import { AsyncPipe } from '@angular/common';
import { NO_ERRORS_SCHEMA, PLATFORM_ID, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ReactiveFormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { BehaviorSubject, of, throwError } from 'rxjs';
import { expect, it, vi } from 'vitest';

import { dayLimits, pickDay, refusedDay, saidBy, writeInto } from '@core/date-rules/day-limits.testing';
import { BlogService } from '@data-access/services/blog.service';
import { NotificationService } from '@data-access/services/notification.service';
import { DateBox } from '@shared/ui/date-box/date-box';

import { FormBlog } from './form-blog';
import en from '../../../../../public/assets/i18n/en.json';

/** The day a blog post appears on (date rules, Part 9): picked; an old post may carry its old day. */

vi.mock('@data-access/queries/category.queries', () => ({
	injectCategoriesQuery: (p: () => unknown) => (p(), { data: signal(undefined) }),
}));
vi.mock('@data-access/queries/tag.queries', () => ({
	injectTagsQuery: (p: () => unknown) => (p(), { data: signal(undefined) }),
}));

const TODAY = '2026-12-26';
const row = {
	post: {
		id: 'blg_1',
		slug: 'real-banarasi',
		title: { en: 'Real Banarasi' },
		excerpt: {},
		content: { en: '<p>Checks</p>' },
		coverAssetId: null,
		shareImageAssetId: null,
		categoryIds: [],
		tagIds: [],
		featured: false,
		sticky: false,
		author: {},
		publishedAt: '2026-11-07T18:30:00.000Z',
		seoTitle: {},
		seoDescription: {},
		status: 'draft',
	},
	cover: null,
	shareImage: null,
};

async function open() {
	const blogs = {
		getPost: vi.fn(() => of(row)),
		savePost: vi.fn((_id: string | null, _body: Record<string, unknown>) => of(row)),
		goLive: vi.fn((_id: string) => of({ live: true, gaps: [] })),
	};
	const toasts = { showSuccess: vi.fn(), showError: vi.fn() };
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
			dayLimits(TODAY, { last: { on: '2027-12-26', why: 'beyond_horizon' } }).provider,
			{ provide: BlogService, useValue: blogs },
			{ provide: NotificationService, useValue: toasts },
			{ provide: QueryClient, useValue: { invalidateQueries: vi.fn() } },
			{ provide: Router, useValue: { navigateByUrl: vi.fn() } },
			{ provide: ActivatedRoute, useValue: { params: new BehaviorSubject({ id: 'blg_1' }) } },
			// The text's editor is the browser's own; the form and its boxes are the same without it.
			{ provide: PLATFORM_ID, useValue: 'server' },
		],
	});
	TestBed.overrideComponent(FormBlog, {
		set: {
			imports: [TranslocoTestingModule, ReactiveFormsModule, AsyncPipe, DateBox],
			schemas: [NO_ERRORS_SCHEMA],
		},
	});
	const fixture = TestBed.createComponent(FormBlog);
	const shown = async () => {
		fixture.detectChanges();
		await fixture.whenStable();
		fixture.detectChanges();
	};
	await shown();
	const box = () => (fixture.nativeElement as HTMLElement).querySelector('#published_at') as HTMLInputElement;
	const pick = async (day: string) => {
		pickDay(box(), day);
		await shown();
	};
	return { page: fixture.componentInstance, blogs, toasts, box, pick, shown };
}

it('keeps the day it was saved with; a day written into the page is not sent', async () => {
	const { page, blogs, box, shown } = await open();
	expect(saidBy(box())).toEqual({ day: 'Sun, 8 Nov 2026', why: undefined });
	expect([box().type, box().readOnly]).toEqual(['text', true]);
	writeInto(box(), '2099-01-01');
	await shown();
	page.submit();
	expect(blogs.savePost).toHaveBeenCalledTimes(1);
	expect(blogs.savePost.mock.lastCall?.[1]).not.toHaveProperty('publishedAt');
});

it('takes an earlier day and a planned one, and neither saves nor goes live beyond how far plans go', async () => {
	const { page, blogs, box, pick } = await open();
	await pick('2028-01-01');
	expect(saidBy(box()).why).toContain('Publish date 1 Jan 2028 is further ahead than your planning horizon');
	page.submit();
	page.goLive();
	expect(blogs.savePost).not.toHaveBeenCalled();
	await pick('2019-03-02');
	expect(saidBy(box()).why).toBeUndefined();
	page.submit();
	expect(blogs.savePost.mock.lastCall?.[1]).toMatchObject({ publishedAt: '2019-03-01T18:30:00.000Z' });
	await pick('2027-01-15');
	page.goLive();
	expect(blogs.savePost.mock.lastCall?.[1]).toMatchObject({ publishedAt: '2027-01-14T18:30:00.000Z' });
	expect(blogs.goLive).toHaveBeenCalledWith('blg_1');
});

it('says the API’s refusal of the day in the same words', async () => {
	const { page, blogs, toasts } = await open();
	blogs.savePost.mockReturnValueOnce(
		throwError(() => refusedDay('blogPost.publishedAt', '2028-01-01', 'beyond_horizon')) as never,
	);
	page.submit();
	expect(toasts.showError).toHaveBeenCalledWith(expect.stringContaining('Publish date 1 Jan 2028'));
});
