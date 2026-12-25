import { DatePipe } from '@angular/common';
import { NO_ERRORS_SCHEMA, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap } from '@angular/router';

import { TranslocoService, TranslocoTestingModule } from '@jsverse/transloco';
import { NgbNavModule } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { BehaviorSubject, of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { YouTubeGateway } from '@core/media/content-blocks.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { SearchTermService } from '@data-access/services/search-term.service';

import { HasPermissionDirective } from '@shared/directives/has-permission.directive';

import { StorefrontSetting } from './storefront-setting';

vi.mock('@data-access/queries/search-term.queries', () => ({
	injectStorefrontSearchSettingsQuery: () => ({ data: () => undefined }),
}));
vi.mock('@data-access/queries/category.queries', () => ({
	injectCategoriesQuery: (params: () => unknown) => (params(), { data: () => undefined }),
}));

function render(open: { template: true; held: string[] } | null = null) {
	const query = new BehaviorSubject(convertToParamMap({}));
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: open ? [TranslocoTestingModule.forRoot({ langs: { en: {} } })] : [],
		providers: [
			{ provide: ActivatedRoute, useValue: { queryParamMap: query } },
			{
				provide: SearchTermService,
				useValue: { getShareSettings: () => of({ xHandle: '', hashtags: true, apps: ['whatsapp'] }) },
			},
			{
				provide: YouTubeGateway,
				useValue: {
					settings: () =>
						of({
							channelHandle: '',
							channelId: null,
							uploadsPlaylistId: null,
							displayCount: 8,
							railPlacements: [],
						}),
					status: () => of(null),
				},
			},
			{ provide: NotificationService, useValue: { showSuccess: vi.fn(), showError: vi.fn() } },
			...(open ? [] : [{ provide: TranslocoService, useValue: { translate: (key: string) => key } }]),
			{ provide: QueryClient, useValue: { invalidateQueries: vi.fn() } },
			{ provide: AuthStore, useValue: { permissions: signal(open?.held ?? []) } },
		],
	});
	TestBed.overrideComponent(StorefrontSetting, {
		set: open
			? {
					imports: [DatePipe, HasPermissionDirective, NgbNavModule, TranslocoTestingModule],
					schemas: [NO_ERRORS_SCHEMA],
				}
			: { imports: [], template: '' },
	});
	const fixture = TestBed.createComponent(StorefrontSetting);
	return { fixture, page: fixture.componentInstance, query };
}

describe('Storefront settings: the tab from the address, and no categories yet', () => {
	it('opens only a tab it has, and offers no categories before they load', () => {
		const { page, query } = render();
		expect(page.active).toBe('search');
		query.next(convertToParamMap({ tab: 'secret' }));
		expect(page.active).toBe('search');
		query.next(convertToParamMap({ tab: 'share' }));
		expect(page.active).toBe('share');
		expect(page.categories()).toEqual([]);
		page.selectShowFirst(null as never);
		expect(page.showFirst()).toEqual([]);
	});

	it('offers Refresh now and Save to the person who may save the page, and to nobody else', () => {
		const shown = (held: string[]) => {
			const { fixture, page } = render({ template: true, held });
			page.active = 'youtube';
			fixture.detectChanges();
			return [...(fixture.nativeElement as HTMLElement).querySelectorAll('app-button')].length;
		};
		expect(shown(['theme_option.index', 'theme_option.edit'])).toBe(2);
		expect(shown(['theme_option.index'])).toBe(0);
	});
});
