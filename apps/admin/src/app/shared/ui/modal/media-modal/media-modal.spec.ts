import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { ModalDismissReasons, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { describe, expect, it, vi } from 'vitest';

import { MediaUploadService } from '@core/media/media-upload.service';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { MediaModal } from './media-modal';

/** "Insert media": pictures from the library, or new ones uploaded in the admin's language. */

const words = {
	loader_upload_failed: 'The file could not be uploaded.',
	media_upload_limit: 'Up to 5 files at a time',
	media_upload_letterboxed: '{{name}} was given a white border',
	media_upload_unfinished: 'its processing did not finish',
	media_upload_ready: '{{count}} ready',
};
const picture = (name: string) => new File(['x'], name, { type: 'image/jpeg' });
const tabs = () => ({ select: vi.fn() });

function popup(result: Promise<unknown> = Promise.resolve('Insert')) {
	const open = vi.fn((..._args: unknown[]) => ({ result }));
	const dismissAll = vi.fn();
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	const upload = vi.fn();
	const invalidateQueries = vi.fn(async (..._args: unknown[]) => undefined);
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			TranslocoTestingModule.forRoot({
				langs: { en: words },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			{ provide: NgbModal, useValue: { open, dismissAll } },
			{ provide: NotificationService, useValue: notifier },
			{ provide: MediaUploadService, useValue: { upload } },
			{ provide: QueryClient, useValue: { invalidateQueries } },
			{ provide: AuthStore, useValue: { permissions: signal<string[]>([]) } },
		],
	});
	TestBed.overrideComponent(MediaModal, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(MediaModal);
	return { fixture, c: fixture.componentInstance, open, dismissAll, notifier, upload, invalidateQueries };
}
const settled = () => new Promise((done) => setTimeout(done));

describe('Insert media', () => {
	it('opens on the library, or on Upload where only new pictures are taken', async () => {
		const { fixture, c, open } = popup();
		await c.openModal();
		await settled();
		expect([c.active, c.closeResult]).toEqual(['select', 'Closed with: Insert']);
		expect(open.mock.calls[0]?.[1]).toMatchObject({ ariaLabelledBy: 'Media-Modal', centered: true });
		fixture.componentRef.setInput('selectMedia', false);
		await c.openModal();
		expect(c.active).toBe('upload');
	});

	it('starts again on its first tab after it was dismissed, whichever way', async () => {
		for (const [reason, said, library] of [
			[ModalDismissReasons.ESC, 'Dismissed by pressing ESC', true],
			[ModalDismissReasons.BACKDROP_CLICK, 'Dismissed by clicking on a backdrop', false],
			['Cross click', 'Dismissed with: Cross click', true],
		] as const) {
			const { fixture, c } = popup(new Promise((_, reject) => setTimeout(() => reject(reason))));
			fixture.componentRef.setInput('selectMedia', library);
			await c.openModal();
			c.active = 'other';
			await settled();
			expect([c.closeResult, c.active]).toEqual([said, library ? 'select' : 'upload']);
		}
	});

	it('takes five files at most and says so', () => {
		const { c, notifier } = popup();
		const five = ['a', 'b', 'c', 'd', 'e'].map(picture);
		c.onSelect({ addedFiles: five } as never);
		expect(c.files).toHaveLength(5);
		c.onSelect({ addedFiles: [picture('f')] } as never);
		expect(c.files).toHaveLength(5);
		expect(notifier.showError).toHaveBeenCalledExactlyOnceWith('Up to 5 files at a time');
		c.onRemove(five[1] as File);
		expect(c.files.map((file) => file.name)).toEqual(['a', 'c', 'd', 'e']);
	});

	it('uploads only from the Upload tab, with files, one batch at a time', async () => {
		const { c, upload } = popup();
		c.active = 'upload';
		await c.addMedia(tabs() as never);
		c.files = [picture('a')];
		c.active = 'select';
		await c.addMedia(tabs() as never);
		c.active = 'upload';
		c.uploading = true;
		await c.addMedia(tabs() as never);
		expect(upload).not.toHaveBeenCalled();
	});

	it('says what became of each file, reads the library again and shows it', async () => {
		const { fixture, c, upload, notifier, invalidateQueries, dismissAll } = popup();
		fixture.componentRef.setInput('purpose', 'banner');
		c.active = 'upload';
		c.files = ['saree', 'pallu', 'small', 'slow', 'refused', 'offline'].map(picture);
		upload
			.mockResolvedValueOnce({ state: 'ready', warnings: [] })
			.mockResolvedValueOnce({ state: 'ready', warnings: ['aspect_off_target'] })
			.mockResolvedValueOnce({ state: 'failed', error: 'too small', warnings: [] })
			.mockResolvedValueOnce({ state: 'processing', error: null, warnings: [] })
			.mockRejectedValueOnce({
				error: { error: { code: 'validation_failed', issues: [{ code: 'x', message: 'not a picture' }] } },
			})
			.mockRejectedValueOnce(new Error('no network'));
		const nav = tabs();
		await c.addMedia(nav as never);
		expect(upload.mock.calls.map(([file, purpose]) => [(file as File).name, purpose])).toEqual(
			['saree', 'pallu', 'small', 'slow', 'refused', 'offline'].map((name) => [name, 'banner']),
		);
		expect(notifier.showError.mock.calls.flat()).toEqual([
			'small: too small',
			'slow: its processing did not finish',
			'refused: not a picture',
			'offline: The file could not be uploaded.',
		]);
		expect(notifier.showSuccess.mock.calls.flat()).toEqual(['pallu was given a white border', '2 ready']);
		expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['attachments'] });
		expect(nav.select).toHaveBeenCalledWith('select');
		expect([c.uploading, c.files, dismissAll.mock.calls.length]).toEqual([false, [], 0]);
	});

	it('closes after an upload where there is no library to go back to, and claims nothing ready', async () => {
		const { fixture, c, upload, notifier, dismissAll } = popup();
		fixture.componentRef.setInput('selectMedia', false);
		c.active = 'upload';
		c.files = [picture('small')];
		upload.mockResolvedValueOnce({ state: 'failed', error: 'too small', warnings: [] });
		const nav = tabs();
		await c.addMedia(nav as never);
		expect(notifier.showSuccess).not.toHaveBeenCalled();
		expect([nav.select.mock.calls.length, dismissAll.mock.calls.length]).toEqual([0, 1]);
	});

	it('hands back the picture chosen and closes', () => {
		const { c } = popup();
		const chosen = vi.fn();
		c.selectImage.subscribe(chosen);
		c.setImage([{ id: 'med_1' }] as never);
		const modal = { dismiss: vi.fn() };
		c.selectedMedia(modal as never);
		expect(chosen).toHaveBeenCalledExactlyOnceWith([{ id: 'med_1' }]);
		expect(modal.dismiss).toHaveBeenCalledWith('close');
	});

	it('closes its pop-up when its page goes, and touches no other', async () => {
		const never = popup();
		never.fixture.destroy();
		expect(never.dismissAll).not.toHaveBeenCalled();
		const opened = popup();
		await opened.c.openModal();
		opened.fixture.destroy();
		expect(opened.dismissAll).toHaveBeenCalledTimes(1);
	});
});
