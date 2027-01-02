import { ApplicationRef, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MediaLibraryGateway } from '@core/media-library/media-library.gateway';
import { MediaUploads } from '@core/media-library/media-uploads';
import { NotificationService } from '@data-access/services/notification.service';
import { NarrowScreen } from '@shared/util/narrow-screen';

import { FmUploadFlow } from './fm-upload-flow';
import { type FmUploadRow, planUpload } from './fm-upload-plan';
import { FmUploadPopups } from './fm-upload-popups';

/**
 * A photo's profile list in the upload popup, as redrawn on 19 Dec and approved on 22 Dec 2026 (dd-u_fm_upload): one
 * list with a search box, every profile with its fills under it, and the chips folded after four.
 */

/** A profile as the server lists it. */
const item = (key: string, name: string, shape: { width: number; height: number }) => ({
	profile: {
		key,
		name,
		builtIn: false,
		shape,
		roles: ['card'],
		widths: { card: [400] },
		quality: null,
		fills: ['white', 'blur', 'crop'],
		minSize: { edge: 'short', px: 400, mode: 'warn' },
		maxBytes: 25 * 1024 * 1024,
		accepts: ['image/jpeg'],
		mainPhotoOnly: false,
		enabled: true,
		version: 1,
	},
});
vi.mock('@data-access/queries/media-profiles.queries', async (original) => ({
	...(await original<object>()),
	injectMediaProfilesQuery: () => ({
		data: () => [
			item('product', 'Product 3:4', { width: 3, height: 4 }),
			item('square', 'Square 1:1', { width: 1, height: 1 }),
			item('wide', 'Banner 2:1', { width: 2, height: 1 }),
		],
	}),
}));
vi.mock('@data-access/queries/media-library.queries', async (original) => ({
	...(await original<object>()),
	injectMediaStorageQuery: () => ({ data: () => undefined }),
}));

const photo = (name: string, picks: FmUploadRow['picks'] = []): FmUploadRow => ({
	...(planUpload([{ file: new File([new Uint8Array(4)], name, { type: 'image/jpeg' }), path: [] }])
		.rows[0] as FmUploadRow),
	key: name,
	size: { width: 3000, height: 4000 },
	sizeRead: true,
	picks,
});

let drawn: HTMLElement;
afterEach(() => drawn.remove());

async function review(rows: FmUploadRow[]) {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			FmUploadPopups,
			TranslocoTestingModule.forRoot({
				langs: { en: {} },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			FmUploadFlow,
			{ provide: NarrowScreen, useValue: { is: signal(false) } },
			{ provide: MediaLibraryGateway, useValue: {} },
			{ provide: NgbModal, useValue: {} },
			{ provide: NotificationService, useValue: {} },
			{ provide: MediaUploads, useValue: {} },
		],
	});
	const fixture = TestBed.createComponent(FmUploadPopups);
	fixture.detectChanges();
	const flow = TestBed.inject(FmUploadFlow);
	flow.review.set({
		plan: planUpload([]),
		place: 'My files',
		rows,
		skipped: new Set<string>(),
	} as never);
	// The popup, drawn where the modal service would put it.
	const view = fixture.componentInstance.reviewTemplate()?.createEmbeddedView({ $implicit: {} });
	if (!view) throw new Error('no review popup');
	TestBed.inject(ApplicationRef).attachView(view);
	drawn = document.createElement('div');
	document.body.append(drawn);
	drawn.append(...(view.rootNodes as Node[]));
	const settle = async () => {
		fixture.detectChanges();
		view.detectChanges();
		await fixture.whenStable();
		view.detectChanges();
	};
	await settle();
	const picksOf = (key: string) => flow.review()?.rows.find((row) => row.key === key)?.picks;
	return { flow, settle, picksOf };
}

const words = (root: Element | null | undefined, selector: string) =>
	[...(root?.querySelectorAll(selector) ?? [])].map((one) => one.textContent?.trim());
const rowOf = (name: string) => drawn.querySelector(`tr[data-row="${name}"]`) as HTMLElement;
const openList = async (name: string, settle: () => Promise<void>) => {
	(rowOf(name).querySelector('.fm-pick') as HTMLButtonElement).click();
	await settle();
	return document.querySelector('.fm-profile-menu.show') as HTMLElement;
};

describe('a photo’s profile list in the upload popup (dd-u_fm_upload)', () => {
	it('shows every profile with its fills under it, whether it is chosen or not, and counts what is chosen', async () => {
		const { settle } = await review([photo('a.jpg', [{ profileKey: 'product', fills: ['as_is'] }])]);
		const menu = await openList('a.jpg', settle);
		expect(words(menu, '.fw-semibold')).toEqual(['Product 3:4', 'Square 1:1', 'Banner 2:1']);
		// The photo's own shape needs no fill; each of the other two offers its three.
		expect(menu.querySelectorAll('.fm-subfills')).toHaveLength(2);
		expect(menu.querySelectorAll('.fm-subfills input')).toHaveLength(6);
		expect(menu.textContent).toContain('fm_profiles_foot_other');
	});

	it('keeps the chips and their arrow as they are while the list is open, without the theme’s filled button', async () => {
		const { settle } = await review([photo('a.jpg')]);
		const plain = () => rowOf('a.jpg').querySelector('.fm-pick')?.classList.contains('bg-transparent');
		expect(plain()).toBe(false);
		await openList('a.jpg', settle);
		expect(plain()).toBe(true);
	});

	it('ticks a profile with its first fill, and a fill with its profile', async () => {
		const { settle, picksOf } = await review([photo('a.jpg')]);
		expect(words(rowOf('a.jpg'), '.fm-pchip')).toEqual(['fm_choose_profile']);
		const menu = await openList('a.jpg', settle);
		const boxes = () => [...menu.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
		// Product, then Square and its three fills, then Banner and its three.
		boxes()[1]?.click();
		await settle();
		expect(picksOf('a.jpg')).toEqual([{ profileKey: 'square', fills: ['white'] }]);
		expect(boxes().map((box) => box.checked)).toEqual([
			false,
			true,
			true,
			false,
			false,
			false,
			false,
			false,
			false,
		]);
		boxes()[8]?.click();
		await settle();
		expect(picksOf('a.jpg')?.[1]).toEqual({ profileKey: 'wide', fills: ['crop'] });
		expect([boxes()[5]?.checked, boxes()[8]?.checked]).toEqual([true, true]);
	});

	it('finds a profile by its name, in the list of the photo that was opened, and starts again at each opening', async () => {
		const { settle } = await review([photo('a.jpg'), photo('b.jpg')]);
		const menu = await openList('b.jpg', settle);
		const find = menu.querySelector('input[type="search"]') as HTMLInputElement;
		expect(document.activeElement).toBe(find);
		const type = async (text: string) => {
			find.value = text;
			find.dispatchEvent(new Event('input'));
			await settle();
		};
		await type(' SQUARE ');
		expect(words(menu, '.fw-semibold')).toEqual(['Square 1:1']);
		await type('nothing like it');
		expect(words(menu, '.fw-semibold')).toEqual([]);
		expect(menu.textContent).toContain('no_data_found');
		(rowOf('b.jpg').querySelector('.fm-pick') as HTMLButtonElement).click();
		await settle();
		const again = await openList('b.jpg', settle);
		expect(words(again, '.fw-semibold')).toHaveLength(3);
	});

	it('folds the chips after four into how many more there are, with their names on hover', async () => {
		const { settle, flow } = await review([
			photo('a.jpg', [
				{ profileKey: 'product', fills: ['as_is'] },
				{ profileKey: 'square', fills: ['white', 'blur', 'crop'] },
			]),
		]);
		expect(words(rowOf('a.jpg'), '.fm-pchip')).toHaveLength(4);
		flow.toggleFill('a.jpg', 'wide', 'white');
		flow.toggleFill('a.jpg', 'wide', 'crop');
		await settle();
		expect(words(rowOf('a.jpg'), '.fm-pchip')).toEqual([
			'Product 3:4',
			'Square 1:1 · profile_fill_white',
			'Square 1:1 · profile_fill_blur',
			'Square 1:1 · profile_fill_crop',
			'fm_more_profiles',
		]);
		expect((rowOf('a.jpg').querySelector('.fm-pchip.new') as HTMLElement).title).toBe(
			'Banner 2:1 · profile_fill_white, Banner 2:1 · profile_fill_crop',
		);
	});
});
