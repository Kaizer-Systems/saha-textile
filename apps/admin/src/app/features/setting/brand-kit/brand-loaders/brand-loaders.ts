import { HttpErrorResponse } from '@angular/common/http';
import { Component, computed, inject, model, signal } from '@angular/core';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { Select2, type Select2Data, type Select2UpdateEvent } from 'ng-select2-component';
import { firstValueFrom } from 'rxjs';

import { BrandGateway } from '@core/brand/brand.gateway';
import { NotificationService } from '@data-access/services/notification.service';

import type { BrandLoader, BrandLoaderUpload, LoaderScreen } from '@saha-textile/contracts';

export type LoaderSide = 'light' | 'dark';

/** The contract's `LOADER_SCREENS`, in order (the admin may import only its types). */
const SCREENS = ['currency_change', 'page_change', 'account', 'cart'] as const satisfies readonly LoaderScreen[];

/** The files a loader may be: an animated SVG or WebP. */
const FILE_TYPES: Readonly<Record<string, BrandLoaderUpload['type']>> = {
	'image/svg+xml': 'image/svg+xml',
	'image/webp': 'image/webp',
};
/** The API's reasons for refusing a file, each with its own words. */
const REFUSALS = new Set(['loader_file_too_big', 'loader_file_not_svg', 'loader_file_not_webp']);

/** A chosen file as the API takes it: base64, without the data-URL prefix. */
export function readAsBase64(file: Blob): Promise<string> {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
		reader.onerror = () => reject(reader.error);
		reader.readAsDataURL(file);
	});
}

/** The API's own reason for refusing a file, when it gave one. */
function refusalOf(error: unknown): string | null {
	const code: unknown =
		error instanceof HttpErrorResponse
			? (error.error as { issues?: { code?: unknown }[] })?.issues?.[0]?.code
			: null;
	return typeof code === 'string' && REFUSALS.has(code) ? code : null;
}

/**
 * Brand Kit › Loading animations (loader brief version 3, approved 1 Dec 2026). Each loader is a light file and a
 * dark file, both required, uploaded as they are; several loaders may be active, and a screen plays one active
 * loader at a time (owner: "no same page or action can be in more than one loader style at the same time"): choosing
 * a screen on one loader takes it off the others. The kit's Save stores the list.
 */
@Component({
	selector: 'app-brand-loaders',
	templateUrl: './brand-loaders.html',
	imports: [TranslocoModule, Select2],
})
export class BrandLoaders {
	private readonly gateway = inject(BrandGateway);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);

	readonly loaders = model<BrandLoader[]>([]);
	/** File key → CDN address, for the previews. */
	readonly urls = model<Record<string, string>>({});

	readonly screenOptions = computed<Select2Data>(() =>
		SCREENS.map((screen) => ({ value: screen, label: this.transloco.translate(`loader_screen_${screen}`) })),
	);

	readonly name = signal('');
	readonly files = { light: signal<string | null>(null), dark: signal<string | null>(null) };
	readonly uploading = signal<LoaderSide | null>(null);
	readonly canAdd = computed(
		() => this.name().trim().length > 0 && !!this.files.light() && !!this.files.dark() && !this.uploading(),
	);

	/** Uploads one side's file at once, so its preview shows before the loader is added. */
	async choose(side: LoaderSide, event: Event): Promise<void> {
		const input = event.target as HTMLInputElement;
		const file = input.files?.[0];
		input.value = '';
		if (!file) return;
		const type = FILE_TYPES[file.type];
		if (!type) {
			this.notifier.showError(this.transloco.translate('loader_file_type'));
			return;
		}
		this.uploading.set(side);
		try {
			const saved = await firstValueFrom(this.gateway.uploadLoaderFile({ type, data: await readAsBase64(file) }));
			this.urls.update((urls) => ({ ...urls, [saved.key]: saved.url }));
			this.files[side].set(saved.key);
		} catch (error) {
			this.notifier.showError(this.transloco.translate(refusalOf(error) ?? 'loader_upload_failed'));
		} finally {
			this.uploading.set(null);
		}
	}

	/** A new loader starts inactive: it plays nowhere until switched on. */
	add(): void {
		const lightKey = this.files.light();
		const darkKey = this.files.dark();
		if (!this.canAdd() || !lightKey || !darkKey) return;
		const id = `ldr_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
		this.loaders.update((list) => [
			...list,
			{ id, name: this.name().trim(), lightKey, darkKey, active: false, screens: [], isDefault: false },
		]);
		this.name.set('');
		this.files.light.set(null);
		this.files.dark.set(null);
	}

	/** Switched on, a loader takes its screens from the other active ones; switched off, it is no longer the default. */
	setActive(id: string, active: boolean): void {
		const target = this.loaders().find((loader) => loader.id === id);
		if (!target) return;
		this.apply(id, { active, isDefault: active && target.isDefault }, active ? target.screens : []);
	}

	setScreens(id: string, event: Select2UpdateEvent): void {
		const screens = (Array.isArray(event.value) ? event.value : []) as LoaderScreen[];
		const target = this.loaders().find((loader) => loader.id === id);
		if (!target) return;
		this.apply(id, { screens }, target.active ? screens : []);
	}

	/** Only an active loader can be the default; there is one at most. */
	setDefault(id: string): void {
		this.loaders.update((list) =>
			list.map((loader) => ({ ...loader, isDefault: loader.id === id && loader.active })),
		);
	}

	remove(id: string): void {
		this.loaders.update((list) => list.filter((loader) => loader.id !== id));
	}

	urlOf(key: string): string | null {
		return this.urls()[key] ?? null;
	}

	/** Changes one loader, and takes the screens it now plays on off every other active loader. */
	private apply(id: string, change: Partial<BrandLoader>, claimed: readonly LoaderScreen[]): void {
		this.loaders.update((list) =>
			list.map((loader) => {
				if (loader.id === id) return { ...loader, ...change };
				if (!loader.active || !claimed.length) return loader;
				return { ...loader, screens: loader.screens.filter((screen) => !claimed.includes(screen)) };
			}),
		);
	}
}
