import { effect, inject } from '@angular/core';

import { getState, patchState, signalStore, withHooks, withMethods, withState } from '@ngrx/signals';
import { Observable, tap } from 'rxjs';

import { ISetting, IValues } from '@data-access/interfaces/setting.interface';
import { SettingService } from '@data-access/services/setting.service';

const STORAGE_KEY = 'setting_store';

interface SettingStateModel {
	setting: IValues | null;
}

const initialState: SettingStateModel = { setting: null };

/**
 * The settings saved on an earlier visit, or null. No storage, storage the browser blocks, text that is not JSON, or
 * JSON without a settings object all read as nothing saved, so the screen starts from the defaults until the fetch
 * lands; the store's next save writes over the bad copy.
 */
function savedSettings(): SettingStateModel | null {
	try {
		const saved: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');
		const setting =
			typeof saved === 'object' && saved !== null ? (saved as { setting?: unknown }).setting : undefined;
		return typeof setting === 'object' ? { setting: setting as IValues | null } : null;
	} catch {
		return null;
	}
}

/** Saves the settings for the next visit; storage that is missing, blocked or full only means they load fresh then. */
function saveSettings(state: SettingStateModel): void {
	try {
		localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
	} catch {
		// Nothing to keep: the next visit fetches the settings again.
	}
}

export const SettingStore = signalStore(
	{ providedIn: 'root' },
	withState(initialState),
	withMethods((store, settingService = inject(SettingService)) => ({
		loadSetting(): Observable<ISetting> {
			return settingService
				.getSettingOption()
				.pipe(tap((result) => patchState(store, { setting: result.values })));
		},
		update(_payload?: unknown) {
			// Update setting has no backend yet.
		},
	})),
	withHooks({
		onInit(store) {
			// Persist the app-wide settings (logo/title/mode/direction) so they render instantly on reload
			// instead of flashing until the fetch completes — this is what the NGXS 'setting' storage key did.
			const saved = savedSettings();
			if (saved) patchState(store, saved);
			effect(() => saveSettings(getState(store)));
		},
	}),
);
