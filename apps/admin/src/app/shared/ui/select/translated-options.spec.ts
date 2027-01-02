import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { TranslocoService, TranslocoTestingModule } from '@jsverse/transloco';
import { describe, expect, it } from 'vitest';

import { translatedOptions } from './translated-options';

@Component({ template: '' })
class Host {
	readonly withDraft = signal(true);
	readonly options = translatedOptions(() => [
		...(this.withDraft() ? [{ value: 'draft', key: 'banner_status_draft' }] : []),
		{ value: 3, key: 'n_more', params: { count: 3 }, suffix: ' · 12' },
		{ value: 'own', label: 'Banner 1600 wide', disabled: this.withDraft() },
	]);
}

describe('translatedOptions', () => {
	const setUp = () => {
		TestBed.configureTestingModule({
			imports: [
				Host,
				TranslocoTestingModule.forRoot({
					langs: {
						en: { banner_status_draft: 'Draft', n_more: '{{ count }} more' },
						bn: { banner_status_draft: 'খসড়া', n_more: 'আরও {{ count }}' },
					},
					translocoConfig: { availableLangs: ['en', 'bn'], defaultLang: 'en' },
					preloadLangs: true,
				}),
			],
		});
		return TestBed.createComponent(Host).componentInstance;
	};

	it('gives each option its words, with params, and follows the option list', () => {
		const host = setUp();
		expect(host.options()).toEqual([
			{ value: 'draft', label: 'Draft' },
			{ value: 3, label: '3 more · 12' },
			{ value: 'own', label: 'Banner 1600 wide', disabled: true },
		]);
		host.withDraft.set(false);
		expect(host.options()[1]).toEqual({ value: 'own', label: 'Banner 1600 wide' });
		expect(host.options().map((o) => o.label)).toEqual(['3 more · 12', 'Banner 1600 wide']);
	});

	it('changes its words when the language changes', () => {
		const host = setUp();
		TestBed.inject(TranslocoService).setActiveLang('bn');
		TestBed.tick();
		expect(host.options()[0]).toEqual({ value: 'draft', label: 'খসড়া' });
	});
});
