import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { CUSTOM_ELEMENTS_SCHEMA } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { WorklistGateway } from '@core/worklist/worklist.gateway';
import { NotificationService } from '@data-access/services/notification.service';
import { ExportMenu } from '@shared/ui/export-menu/export-menu';

import { WorklistPage } from './worklist-page';

import type { WorklistRow } from '@saha-textile/contracts';

/**
 * The worklist's page layouts and document releases (brief 26 N2): a layout asked for review or waiting for its
 * pictures names its page, and a release names the kind of document, in the reader's own words.
 */

const words = (lang: string) =>
	JSON.parse(readFileSync(resolve(__dirname, `../../../../public/assets/i18n/${lang}.json`), 'utf8')) as Record<
		string,
		string
	>;
const row = (id: string, over: Partial<WorklistRow>): WorklistRow => ({
	id,
	kind: 'layout_review',
	needs: 'check',
	area: 'content',
	params: {},
	askedBy: 'Mitali Sen',
	since: '2026-11-28T05:30:00.000Z',
	open: { path: ['/page-builder'], query: {} },
	answerable: false,
	...over,
});
const ROWS: WorklistRow[] = [
	row('layout_review:pl1', {
		kind: 'layout_review',
		needs: 'approve',
		params: { name: 'Diwali home', page: 'home' },
	}),
	row('layout_waiting:pl2', { kind: 'layout_waiting', params: { name: 'Pujo product page', page: 'product' } }),
	row('document_release:cn1', {
		kind: 'document_release',
		area: 'access',
		params: { askedBy: 'Rina Paul', document: 'creditNote' },
	}),
	row('document_release:pe1', {
		kind: 'document_release',
		area: 'access',
		params: { askedBy: 'Rina Paul', document: 'purchaseEntry' },
	}),
	row('leave_asked:la1', { kind: 'leave_asked', area: 'payroll', needs: 'approve', answerable: true }),
];

async function worklist(lang: 'en' | 'bn') {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			WorklistPage,
			TranslocoTestingModule.forRoot({
				langs: { [lang]: words(lang) },
				translocoConfig: { availableLangs: [lang], defaultLang: lang },
				preloadLangs: true,
			}),
		],
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			provideRouter([]),
			{ provide: WorklistGateway, useValue: { rows: vi.fn(() => of(ROWS)), mine: vi.fn(() => of([])) } },
			{ provide: NotificationService, useValue: { showSuccess: vi.fn(), showError: vi.fn() } },
			{ provide: NgbModal, useValue: { open: vi.fn() } },
		],
	});
	TestBed.overrideComponent(WorklistPage, {
		remove: { imports: [ExportMenu] },
		add: { schemas: [CUSTOM_ELEMENTS_SCHEMA] },
	});
	const fixture = TestBed.createComponent(WorklistPage);
	fixture.detectChanges();
	await vi.waitFor(() => {
		fixture.detectChanges();
		expect(fixture.componentInstance.countIn('')).toBe(ROWS.length);
	});
	fixture.detectChanges();
	const el = fixture.nativeElement as HTMLElement;
	const find = (selector: string) => el.querySelector(selector) as HTMLElement | null;
	const said = (id: string) =>
		[...el.querySelectorAll('tbody tr')]
			.find((tr) => tr.querySelector(`#wl_open_${CSS.escape(id)}`))
			// What the row says is its third cell, after the need and the area.
			?.querySelectorAll('td')[2]
			?.textContent?.trim();
	return { page: fixture.componentInstance, el, find, said };
}

describe('page layouts and document releases on the worklist (N2)', () => {
	it('names the layout’s page, and the kind of document asked for, in English', async () => {
		const { page, said } = await worklist('en');
		expect(said('layout_review:pl1')).toBe(page.what(ROWS[0] as WorklistRow));
		expect(ROWS.slice(0, 4).map((r) => page.what(r))).toEqual([
			'Page layout "Diwali home" (Home) asked for review',
			'Page layout "Pujo product page" (Product page) waits to go live until its pictures are ready',
			'Rina Paul asks you to let go of a credit note you have open',
			'Rina Paul asks you to let go of a document you have open',
		]);
	});

	it('says the same in Bengali, every word filled in', async () => {
		const bn = words('bn');
		const { page } = await worklist('bn');
		const said = ROWS.slice(0, 4).map((r) => page.what(r));
		expect(said.every((sentence) => !sentence.includes('{{'))).toBe(true);
		expect([
			said[0]?.includes('Diwali home') && said[0].includes(bn['pb_page_home'] as string),
			said[1]?.includes('Pujo product page') && said[1].includes(bn['pb_page_product'] as string),
			said[2]?.includes('Rina Paul') && said[2].includes(bn['wl_doc_credit_note'] as string),
			said[3]?.includes(bn['wl_doc_other'] as string),
		]).toEqual([true, true, true, true]);
	});

	it('counts them in the content and access tabs, and offers Open but no ✓ or ✕ on them', async () => {
		const { page, find } = await worklist('en');
		expect([page.countIn('content'), page.countIn('access'), page.countIn('payroll')]).toEqual([2, 2, 1]);
		expect([
			find('#wl_area_content b')?.textContent?.trim(),
			find('#wl_area_access b')?.textContent?.trim(),
		]).toEqual(['2', '2']);
		for (const r of ROWS.slice(0, 4)) {
			const id = CSS.escape(r.id);
			expect([find(`#wl_open_${id}`) !== null, find(`#wl_yes_${id}`), find(`#wl_no_${id}`)]).toEqual([
				true,
				null,
				null,
			]);
		}
	});
});
