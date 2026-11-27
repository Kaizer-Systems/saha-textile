import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { Subject, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { AuthStore } from '@core/state/auth.store';
import { DocumentFormatService } from '@data-access/services/document-format.service';
import { NotificationService } from '@data-access/services/notification.service';

import { DocumentFormatsSettings } from './document-formats';

import type { DocumentFormat } from '@saha-textile/contracts';

/**
 * Deleting a document format (brief 26 N12): only a format not in use, and only while its document keeps another;
 * asked first, as it can't be undone.
 */

const settle = async (fixture: { whenStable: () => Promise<unknown>; detectChanges: () => void }) => {
	for (let i = 0; i < 6; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		await fixture.whenStable();
		fixture.detectChanges();
	}
};
const format = (id: string, extra: Partial<DocumentFormat> = {}) =>
	({
		id,
		doc: 'packingSlip',
		name: `Slip ${id}`,
		about: '',
		paper: 'a4',
		blocks: [],
		active: false,
		seeded: false,
		version: 1,
		updatedAt: null,
		updatedBy: null,
		...extra,
	}) as DocumentFormat;
const VIEW = {
	groups: [
		{
			group: 'parcels',
			documents: [
				{
					doc: 'packingSlip',
					numberExample: null,
					spec: { doc: 'packingSlip', group: 'parcels', gst: false, tree: false, blocks: [] },
					formats: [format('standard', { active: true }), format('compact')],
				},
				{
					doc: 'deliveryChallan',
					numberExample: null,
					spec: { doc: 'deliveryChallan', group: 'parcels', gst: false, tree: false, blocks: [] },
					formats: [format('only', { doc: 'deliveryChallan' })],
				},
			],
		},
	],
};

async function formats(options: { permissions?: string[]; answer?: boolean; remove?: () => unknown } = {}) {
	TestBed.resetTestingModule();
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	const asked: unknown[] = [];
	const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const invalidate = vi.spyOn(queries, 'invalidateQueries');
	const service = { list: vi.fn(() => of(VIEW)), remove: vi.fn(options.remove ?? (() => of({ done: true }))) };
	TestBed.configureTestingModule({
		imports: [
			DocumentFormatsSettings,
			TranslocoTestingModule.forRoot({
				langs: { en: {} },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideTanStackQuery(queries),
			provideRouter([]),
			{ provide: DocumentFormatService, useValue: service },
			{ provide: NotificationService, useValue: notifier },
			{
				provide: AuthStore,
				useValue: { permissions: signal(options.permissions ?? ['setting.index', 'setting.edit']) },
			},
			{
				provide: NgbModal,
				useValue: {
					open: vi.fn(() => ({
						componentInstance: { start: (ask: unknown) => asked.push(ask) },
						result: Promise.resolve(options.answer ?? true),
					})),
				},
			},
		],
	});
	const fixture = TestBed.createComponent(DocumentFormatsSettings);
	fixture.detectChanges();
	await settle(fixture);
	const find = (selector: string) => fixture.nativeElement.querySelector(selector) as HTMLAnchorElement | null;
	return { fixture, page: fixture.componentInstance, service, notifier, asked, invalidate, find };
}

describe('deleting a document format (N12)', () => {
	it('offers Delete only on a format not in use whose document keeps another, to someone who may edit', async () => {
		const { find } = await formats();
		const del = find('#docf_delete_compact') as HTMLAnchorElement;
		expect([del.title, del.getAttribute('aria-label')]).toEqual(['delete', 'delete']);
		// The active format, and a document's only format, are never offered.
		expect([find('#docf_delete_standard'), find('#docf_delete_only')]).toEqual([null, null]);
		const viewer = await formats({ permissions: ['setting.index'] });
		expect(viewer.find('#docf_delete_compact')).toBeNull();
	});

	it('asks first, then deletes it and reads the formats again, holding it meanwhile', async () => {
		const done = new Subject<{ done: true }>();
		const { page, find, service, notifier, asked, invalidate } = await formats({ remove: () => done });
		find('#docf_delete_compact')?.click();
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(asked).toEqual([
			{
				icon: 'ri-delete-bin-line',
				title: 'docf_delete_title',
				body: 'docf_delete_body',
				params: { name: 'Slip compact' },
				yes: 'delete',
			},
		]);
		expect([service.remove.mock.calls, page.busy()]).toEqual([[['compact']], 'delete:compact']);
		done.next({ done: true });
		done.complete();
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(invalidate).toHaveBeenCalled();
		expect([notifier.showSuccess.mock.calls, page.busy()]).toEqual([[['docf_deleted']], null]);
	});

	it('deletes nothing when the question is declined, and says so when the delete fails', async () => {
		const declined = await formats({ answer: false });
		await declined.page.remove(format('compact'));
		expect(declined.service.remove).not.toHaveBeenCalled();
		const failing = await formats({ remove: () => throwError(() => new Error('in use')) });
		await failing.page.remove(format('compact'));
		expect([failing.notifier.showError.mock.calls, failing.page.busy()]).toEqual([[['docf_delete_failed']], null]);
	});
});
