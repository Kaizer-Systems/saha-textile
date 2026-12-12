import { Component, effect, signal } from '@angular/core';

import { TranslocoModule } from '@jsverse/transloco';

import { injectJobsPausedQuery } from '@core/jobs-paused/jobs-paused.gateway';

/**
 * The admin's own Bootstrap alert at the top of every admin page while background jobs are paused for a Redis move
 * (round-7 brief part F, F-D1 and F-P1, Q4 A). It goes by itself when the API says they resume, and on this
 * device's own timer once the seconds the API gave run out, even if the API is not heard from again.
 */
@Component({
	selector: 'app-jobs-paused',
	templateUrl: './jobs-paused.html',
	imports: [TranslocoModule],
})
export class JobsPausedBanner {
	private readonly notice = injectJobsPausedQuery();
	readonly shown = signal(false);

	constructor() {
		effect((onCleanup) => {
			const left = this.notice.data()?.secondsLeft ?? 0;
			this.shown.set(left > 0);
			if (left <= 0) return;
			const timer = setTimeout(() => this.shown.set(false), left * 1000);
			onCleanup(() => clearTimeout(timer));
		});
	}
}
