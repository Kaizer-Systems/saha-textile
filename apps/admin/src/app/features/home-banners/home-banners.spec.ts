import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { speak } from '@core/accounts/cash-short.testing';
import { refusedStep } from '@core/accounts/refused-screen.testing';
import { ContentBlocksGateway } from '@core/media/content-blocks.gateway';
import { MediaGateway } from '@core/media/media.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { BannerSlotForm } from './banner-slot-form/banner-slot-form';
import { HomeBanners } from './home-banners';

/** The notices are words of the language files (24 Dec 2026); with none loaded, a sentence is its key. */
const setup = (permissions: string[] = ['theme_option.edit']) => {
	const gateway = {
		heroLayout: vi.fn(() => of('hero_main_side')),
		setHeroLayout: vi.fn((layout: string) => of(layout)),
		list: vi.fn((owner: string) =>
			of(
				owner === 'home'
					? [
							{ position: 'hero', slot: 'main' },
							{ position: 'strip', slot: 'x' },
						]
					: [{ position: 'newsletter_popup', slot: 'popup' }],
			),
		),
		save: vi.fn(() => of({})),
		remove: vi.fn(() => of({})),
	};
	const media = { get: vi.fn((id: string) => of({ id })) };
	const notifications = { showSuccess: vi.fn(), showError: vi.fn() };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [TranslocoTestingModule.forRoot({ langs: { en: {} } })],
		providers: [
			{ provide: ContentBlocksGateway, useValue: gateway },
			{ provide: MediaGateway, useValue: media },
			{ provide: NotificationService, useValue: notifications },
			{ provide: AuthStore, useValue: { permissions: signal(permissions) } },
		],
	});
	return { gateway, media, notifications };
};

describe('HomeBanners', () => {
	const render = (permissions?: string[]) => {
		const parts = setup(permissions);
		TestBed.overrideComponent(HomeBanners, { set: { imports: [], template: '' } });
		return { ...parts, page: TestBed.createComponent(HomeBanners).componentInstance };
	};

	it('loads the layout and its blocks', async () => {
		const { page } = render();
		await page.ngOnInit();
		expect(page.loaded()).toBe(true);
		expect(page.layout()).toBe('hero_main_side');
		expect(page.heroBlocks()).toHaveLength(1);
		expect(page.popupBlock()).toMatchObject({ slot: 'popup' });
		expect(page.slots().length).toBeGreaterThan(0);
		expect(page.block('main')).toMatchObject({ slot: 'main' });
		expect(page.block('none')).toBeNull();
	});

	it('offers a form per slide of the full hero, and both promo banners', async () => {
		const { page, gateway } = render();
		gateway.list.mockImplementation((owner: string) =>
			of(owner === 'home' ? [{ position: 'promo_wide', slot: 'item_1' }] : []),
		);
		await page.ngOnInit();
		page.layout.set('hero_full');
		expect(page.slots()).toEqual(['main', 'slide_2', 'slide_3']);
		expect(page.promoSlots).toEqual(['item_1', 'item_2']);
		expect(page.promoBlock('item_1')).toMatchObject({ slot: 'item_1' });
		expect(page.promoBlock('item_2')).toBeNull();
		expect(page.heroBlocks()).toEqual([]);
	});

	it('copes with no popup block', async () => {
		const { page, gateway } = render();
		gateway.list.mockReturnValue(of([]));
		await page.reload();
		expect(page.popupBlock()).toBeNull();
	});

	it('saves a layout and reports a failure', async () => {
		const { page, gateway, notifications } = render();
		await page.chooseLayout('hero_full');
		expect(page.layout()).toBe('hero_full');
		expect(notifications.showSuccess.mock.calls).toEqual([['en.hero_layout_saved']]);
		gateway.setHeroLayout.mockReturnValue(throwError(() => new Error('no')));
		await page.chooseLayout('hero_main_stack');
		expect(page.layout()).toBe('hero_full');
		expect(notifications.showError.mock.calls).toEqual([['en.hero_layout_not_saved']]);
	});

	it('lets only someone who may edit theme options choose the layout, which saves at once', () => {
		expect(render().page.mayEdit()).toBe(true);
		expect(render(['theme_option.index']).page.mayEdit()).toBe(false);
	});
});

const block = (overrides: Record<string, unknown> = {}) => ({
	key: 'k1',
	images: { desktop: 'd1', tablet: null, phone: 'p1' },
	containsText: false,
	localeImages: { bn: { desktop: 'f1' } },
	heading: { en: 'Hi', bn: '' },
	subheading: { en: '', bn: '' },
	ctaLabel: { en: '', bn: '' },
	alt: { en: 'Alt', bn: '' },
	link: { href: '/shop', external: true },
	status: 'active',
	startsAt: '2026-11-01T10:30:00.000Z',
	endsAt: null,
	...overrides,
});

describe('BannerSlotForm', () => {
	const render = async (existing: unknown = null, slot = 'main', position = 'hero') => {
		const parts = setup();
		TestBed.overrideComponent(BannerSlotForm, { set: { imports: [], template: '' } });
		const fixture = TestBed.createComponent(BannerSlotForm);
		fixture.componentRef.setInput('slot', slot);
		fixture.componentRef.setInput('position', position);
		fixture.componentRef.setInput('existing', existing);
		return { ...parts, fixture, page: fixture.componentInstance };
	};

	it('stays blank without a block', async () => {
		const { page, media } = await render();
		await page.ngOnInit();
		expect(page.form.value.desktop).toBeNull();
		expect(media.get).not.toHaveBeenCalled();
	});

	it('lists Status as a theme dropdown: draft, active, archived (dd-p1_033)', async () => {
		const { page } = await render();
		expect(page.statusOptions().map((o) => o.value)).toEqual(['draft', 'active', 'archived']);
	});

	it('fills from a block and loads its previews', async () => {
		const { page, media } = await render(block());
		await page.ngOnInit();
		expect(page.form.getRawValue()).toMatchObject({
			desktop: 'd1',
			linkHref: '/shop',
			linkExternal: true,
			startsAt: '2026-11-01T16:00',
			endsAt: '',
		});
		expect(media.get).toHaveBeenCalledTimes(2);
		expect(page.previews()).toEqual({ desktop: { id: 'd1' }, tablet: null, phone: { id: 'p1' } });
	});

	it('survives a block with no link and a preview that fails', async () => {
		const { page, media } = await render(block({ link: null }));
		media.get.mockReturnValue(throwError(() => new Error('gone')));
		await page.ngOnInit();
		expect(page.form.getRawValue()).toMatchObject({ linkHref: '', linkExternal: false });
		expect(page.previews().desktop).toBeNull();
	});

	it('takes a picked image from a single value or a list', async () => {
		const { page } = await render();
		page.pick('desktop', { id: 5 } as never);
		expect(page.form.value.desktop).toBe('5');
		page.pick('tablet', [{ id: 6 }] as never);
		expect(page.form.value.tablet).toBe('6');
		page.pick('tablet', [] as never);
		expect(page.form.value.tablet).toBeNull();
		page.pick('phone', null);
		expect(page.previews().phone).toBeNull();
	});

	it('keeps the version each picture was chosen with, and sends it on save (R4-1, media step 4d)', async () => {
		const { page, gateway } = await render();
		page.pick('desktop', { id: 'd1', versionId: 'banner_keep_shape.as_is' } as never);
		page.pick('phone', { id: 'p1', versionId: 'phone_banner_4x5.crop' } as never);
		expect(page.imageVersions()).toEqual({ d1: 'banner_keep_shape.as_is', p1: 'phone_banner_4x5.crop' });
		await page.save();
		const sent = (gateway.save.mock.lastCall as unknown[])[0];
		expect(sent).toMatchObject({ imageVersions: { d1: 'banner_keep_shape.as_is', p1: 'phone_banner_4x5.crop' } });
	});

	it('needs a desktop image', async () => {
		const { page, gateway, notifications } = await render();
		await page.save();
		expect(notifications.showError).toHaveBeenCalledWith('en.banner_need_desktop');
		expect(gateway.save).not.toHaveBeenCalled();
	});

	it('needs a phone image only for text art on a wide slot', async () => {
		const wide = await render();
		expect(wide.page.phoneRequired).toBe(false);
		wide.page.form.patchValue({ desktop: 'd', containsText: true });
		expect(wide.page.phoneRequired).toBe(true);
		await wide.page.save();
		expect(wide.notifications.showError).toHaveBeenCalledWith('en.banner_need_phone');
		wide.page.form.patchValue({ phone: 'p' });
		await wide.page.save();
		expect(wide.gateway.save).toHaveBeenCalledOnce();
		const narrow = await render(null, 'side');
		narrow.page.form.patchValue({ containsText: true });
		expect(narrow.page.phoneRequired).toBe(false);
	});

	it('saves plain art with cleaned text, a link and dates', async () => {
		const { page, gateway, notifications } = await render(block());
		const saved = vi.fn();
		page.saved.subscribe(saved);
		await page.ngOnInit();
		page.form.patchValue({ linkHref: ' /sale ', startsAt: '2026-11-01T10:30', endsAt: '' });
		await page.save();
		const sent = (gateway.save.mock.lastCall as unknown[])[0];
		expect(sent).toMatchObject({
			ownerType: 'home',
			position: 'hero',
			slot: 'main',
			heading: { en: 'Hi' },
			subheading: {},
			alt: { en: 'Alt' },
			link: { href: '/sale', external: true },
			localeImages: { bn: { desktop: 'f1' } },
			endsAt: null,
		});
		expect((sent as { startsAt: string }).startsAt).toContain('2026-11-01');
		expect(notifications.showSuccess).toHaveBeenCalledWith('en.banner_saved');
		expect(saved).toHaveBeenCalledOnce();
		expect(page.saving()).toBe(false);
	});

	it('drops text and link when the art holds the text', async () => {
		const { page, gateway } = await render(null, 'side');
		page.form.patchValue({ desktop: 'd', containsText: true, heading: { en: 'Hi', bn: '' } });
		await page.save();
		expect(gateway.save).toHaveBeenCalledWith(
			expect.objectContaining({ heading: {}, subheading: {}, ctaLabel: {}, link: null, localeImages: {} }),
		);
	});

	it('says why a save was refused, or that it was not saved', async () => {
		const { page, gateway, notifications } = await render();
		const words = speak('bn');
		page.form.patchValue({ desktop: 'd' });
		const refusal = { ...refusedStep('alt_missing', { languages: 'বাংলা' }), url: '/api/v1/admin/content-blocks' };
		gateway.save.mockReturnValue(throwError(() => refusal));
		await page.save();
		expect(notifications.showError).toHaveBeenLastCalledWith(
			words['media_refused_alt_missing']?.replace('{{languages}}', 'বাংলা'),
		);
		gateway.save.mockReturnValue(throwError(() => ({})));
		await page.save();
		expect(notifications.showError).toHaveBeenLastCalledWith(words['banner_not_saved']);
		expect(page.saving()).toBe(false);
	});

	it('removes a saved block only', async () => {
		const empty = await render();
		await empty.page.remove();
		expect(empty.gateway.remove).not.toHaveBeenCalled();
		const { page, gateway, notifications } = await render(block());
		const saved = vi.fn();
		page.saved.subscribe(saved);
		await page.remove();
		expect(gateway.remove).toHaveBeenCalledWith('k1');
		expect(notifications.showSuccess).toHaveBeenCalledWith('en.banner_removed');
		expect(saved).toHaveBeenCalledOnce();
	});
});
