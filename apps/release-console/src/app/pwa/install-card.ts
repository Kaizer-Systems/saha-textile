import { ChangeDetectionStrategy, Component, inject } from '@angular/core';

import { Pwa } from './pwa';
import { Viewport } from '../kit/viewport';

/**
 * P12's "Install once" card (approved phone carousel 9UNiHaRsoEvgnP2JUXDhm8, P12 · Installed): how to put the console
 * on this device's Home Screen, Dock or Start menu, while it is not there yet and this browser can do it. The P pictures
 * draw a 276-pixel D3 phone shown 1.41305 times; the phone app draws the card at that size too.
 */
@Component({
	selector: 'rc-install-card',
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (pwa.canInstall()) {
			<div
				class="xnoti"
				role="note"
				style="grid-column: 1 / -1; grid-template-columns: 1fr"
				[style.zoom]="vp.phone() && !vp.tablet() ? 1.41305 : null"
			>
				<b>Install once</b>
				<span>
					{{ pwa.how }} Then tap
					<i>Allow alerts</i>
					inside the app.
				</span>
			</div>
		}
	`,
})
export class InstallCard {
	protected readonly pwa = inject(Pwa);
	protected readonly vp = inject(Viewport);
}
