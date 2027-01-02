import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';

import { TranslocoService } from '@jsverse/transloco';
import { of, Subject, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { BrandGateway } from '@core/brand/brand.gateway';
import { NotificationService } from '@data-access/services/notification.service';

import { BrandLoaders, readAsBase64 } from './brand-loaders';

import type { BrandLoader } from '@saha-textile/contracts';

const key = (name: string) => `brand/loaders/${name.padEnd(16, '0')}.svg`;
const loader = (id: string, over: Partial<BrandLoader> = {}): BrandLoader => ({
	id: `ldr_${id}`,
	name: id,
	lightKey: key(`${id}l`),
	darkKey: key(`${id}d`),
	active: false,
	screens: [],
	isDefault: false,
	...over,
});

const setup = (upload: () => unknown = () => of({ key: key('new'), url: 'https://cdn.test/new.svg' })) => {
	const gateway = { uploadLoaderFile: vi.fn(upload) };
	const notifier = { showError: vi.fn() };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			{ provide: BrandGateway, useValue: gateway },
			{ provide: NotificationService, useValue: notifier },
			{ provide: TranslocoService, useValue: { translate: (k: string) => `t:${k}` } },
		],
	});
	TestBed.overrideComponent(BrandLoaders, { set: { imports: [], template: '' } });
	const box = TestBed.createComponent(BrandLoaders).componentInstance;
	return { box, gateway, notifier };
};

const pick = (file?: File) => {
	const input = { files: file ? [file] : [], value: 'C:\\fakepath\\x' };
	return { input, event: { target: input } as unknown as Event };
};
const svgFile = () => new File(['<svg/>'], 'drape-light.svg', { type: 'image/svg+xml' });

afterEach(() => vi.restoreAllMocks());

describe('BrandLoaders (loader brief version 3, owner 1 Dec 2026)', () => {
	it('lists the four screens in the reader’s words', () => {
		expect(setup().box.screenOptions()).toEqual([
			{ value: 'currency_change', label: 't:loader_screen_currency_change' },
			{ value: 'page_change', label: 't:loader_screen_page_change' },
			{ value: 'account', label: 't:loader_screen_account' },
			{ value: 'cart', label: 't:loader_screen_cart' },
		]);
	});

	it('uploads each side at once, shows it, and adds an inactive loader once it has a name and both files', async () => {
		const { box, gateway } = setup();
		expect(box.canAdd()).toBe(false);
		box.add();
		expect(box.loaders()).toEqual([]);
		const { input, event } = pick(svgFile());
		await box.choose('light', event);
		expect(input.value).toBe('');
		expect(gateway.uploadLoaderFile).toHaveBeenCalledWith({ type: 'image/svg+xml', data: 'PHN2Zy8+' });
		expect(box.files.light()).toBe(key('new'));
		expect(box.urlOf(key('new'))).toBe('https://cdn.test/new.svg');
		expect(box.urlOf(key('nothing'))).toBeNull();
		await box.choose('dark', pick(new File(['RIFF'], 'd.webp', { type: 'image/webp' })).event);
		box.name.set('  Drape ');
		expect(box.canAdd()).toBe(true);
		box.add();
		expect(box.loaders()).toEqual([
			expect.objectContaining({
				name: 'Drape',
				lightKey: key('new'),
				darkKey: key('new'),
				active: false,
				screens: [],
				isDefault: false,
			}),
		]);
		expect(box.loaders()[0]?.id).toMatch(/^ldr_[0-9a-f]{12}$/);
		expect(box.name()).toBe('');
		expect(box.files.light()).toBeNull();
		expect(box.files.dark()).toBeNull();
	});

	it('cannot add while a file is still on its way', async () => {
		const answer = new Subject<{ key: string; url: string }>();
		const { box } = setup(() => answer);
		box.name.set('Loom');
		box.files.light.set(key('a'));
		box.files.dark.set(key('b'));
		const busy = box.choose('dark', pick(svgFile()).event);
		await vi.waitFor(() => expect(box.uploading()).toBe('dark'));
		expect(box.canAdd()).toBe(false);
		answer.next({ key: key('c'), url: 'u' });
		answer.complete();
		await busy;
		expect(box.uploading()).toBeNull();
	});

	it('takes nothing when no file was chosen, and says so for another kind of file', async () => {
		const { box, gateway, notifier } = setup();
		await box.choose('light', pick().event);
		await box.choose('light', pick(new File(['GIF89a'], 'x.gif', { type: 'image/gif' })).event);
		expect(gateway.uploadLoaderFile).not.toHaveBeenCalled();
		expect(notifier.showError).toHaveBeenCalledExactlyOnceWith('t:loader_file_type');
	});

	it('gives the API’s own reason for a refused file, else a general one', async () => {
		const refused = (code: unknown) =>
			new HttpErrorResponse({ status: 400, error: { error: { issues: [{ path: ['data'], code }] } } });
		for (const [error, words] of [
			[refused('loader_file_not_svg'), 't:loader_file_not_svg'],
			[refused('not_a_brand_image'), 't:loader_upload_failed'],
			[refused(7), 't:loader_upload_failed'],
			[new HttpErrorResponse({ status: 0, error: null }), 't:loader_upload_failed'],
			[new Error('offline'), 't:loader_upload_failed'],
		] as const) {
			const { box, notifier } = setup(() => throwError(() => error));
			await box.choose('dark', pick(svgFile()).event);
			expect(notifier.showError).toHaveBeenCalledExactlyOnceWith(words);
			expect(box.files.dark()).toBeNull();
			expect(box.uploading()).toBeNull();
		}
	});

	it('keeps a screen on one active loader at a time: switching on or choosing it takes it off the others', () => {
		const { box } = setup();
		box.loaders.set([
			loader('drape01', { active: true, isDefault: true }),
			loader('loom001', { active: true, screens: ['cart', 'account'] }),
			loader('paisley', { screens: ['cart'] }),
		]);
		box.setActive('ldr_paisley', true);
		expect(box.loaders().map((l) => [l.id, l.active, l.screens])).toEqual([
			['ldr_drape01', true, []],
			['ldr_loom001', true, ['account']],
			['ldr_paisley', true, ['cart']],
		]);
		box.setScreens('ldr_drape01', { value: ['account'] } as never);
		expect(box.loaders().map((l) => l.screens)).toEqual([['account'], [], ['cart']]);
		// An inactive loader may hold screens; it takes them from nobody.
		box.setActive('ldr_loom001', false);
		box.setScreens('ldr_loom001', { value: ['account', 'cart'] } as never);
		expect(box.loaders().map((l) => l.screens)).toEqual([['account'], ['account', 'cart'], ['cart']]);
		box.setScreens('ldr_loom001', { value: 'cart' } as never);
		expect(box.loaders()[1]?.screens).toEqual([]);
		box.setActive('ldr_nobody', true);
		box.setScreens('ldr_nobody', { value: [] } as never);
		expect(box.loaders()).toHaveLength(3);
	});

	it('switching a loader off ends it being the default; only an active loader can be the default', () => {
		const { box } = setup();
		box.loaders.set([loader('drape01', { active: true, isDefault: true }), loader('loom001')]);
		box.setDefault('ldr_loom001');
		expect(box.loaders().map((l) => l.isDefault)).toEqual([false, false]);
		box.setDefault('ldr_drape01');
		box.setActive('ldr_drape01', false);
		expect(box.loaders()[0]).toMatchObject({ active: false, isDefault: false });
		box.setActive('ldr_drape01', true);
		expect(box.loaders()[0]).toMatchObject({ active: true, isDefault: false });
		box.remove('ldr_loom001');
		expect(box.loaders().map((l) => l.id)).toEqual(['ldr_drape01']);
	});
});

describe('readAsBase64', () => {
	it('gives the file’s bytes as base64, and fails with the reader', async () => {
		expect(await readAsBase64(new Blob(['hi']))).toBe('aGk=');
		const failing = vi.spyOn(FileReader.prototype, 'readAsDataURL').mockImplementation(function (this: FileReader) {
			this.onerror?.(new ProgressEvent('error') as ProgressEvent<FileReader>);
		});
		await expect(readAsBase64(new Blob(['x']))).rejects.toBeNull();
		failing.mockImplementation(function (this: FileReader) {
			Object.defineProperty(this, 'result', { value: 'no-comma' });
			this.onload?.(new ProgressEvent('load') as ProgressEvent<FileReader>);
		});
		expect(await readAsBase64(new Blob(['x']))).toBe('');
	});
});
