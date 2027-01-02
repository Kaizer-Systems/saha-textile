import { Component, computed, inject } from '@angular/core';

import { todayInIndia } from '@saha-textile/core-domain/days';

import { SettingStore } from '@core/state/setting.store';

@Component({
	selector: 'app-footer',
	templateUrl: './footer.html',
	styleUrls: ['./footer.scss'],
})
export class Footer {
	private readonly setting = inject(SettingStore).setting;
	/** The settings' line. `{{year}}` in it is the running year, India's. */
	readonly copyright = computed(() =>
		(this.setting()?.general?.copyright || '© Pixelstrap').replace('{{year}}', todayInIndia().slice(0, 4)),
	);
}
