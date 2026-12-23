import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';

import { injectQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { runtimeConfig } from '@core/config/runtime-config';

import type { JobsPausedNotice } from '@saha-textile/contracts';
import type { Observable } from 'rxjs';

export const JOBS_PAUSED_KEY = ['jobs-paused'] as const;
/** How often the banner asks while the jobs run: a pause of about a minute shows within these seconds. */
export const JOBS_PAUSED_IDLE_MS = 20_000;
/** How often it asks while they are paused, so the banner goes soon after the queues resume. */
export const JOBS_PAUSED_SHOWN_MS = 10_000;

/** The "background jobs paused" notice the Release Console sets during a Redis move (round-7 brief part F). */
@Injectable({ providedIn: 'root' })
export class JobsPausedGateway {
	private readonly http = inject(HttpClient);

	notice(): Observable<JobsPausedNotice> {
		return this.http.get<JobsPausedNotice>(`${runtimeConfig.apiUrl}/admin/jobs-paused`);
	}
}

/** The notice, asked again every 20 seconds, every 10 while paused; a tab in the background asks on its return. */
export function injectJobsPausedQuery() {
	const gateway = inject(JobsPausedGateway);
	return injectQuery(() => ({
		queryKey: JOBS_PAUSED_KEY,
		queryFn: () => firstValueFrom(gateway.notice()),
		refetchInterval: (query: { state: { data?: JobsPausedNotice } }) =>
			query.state.data?.secondsLeft ? JOBS_PAUSED_SHOWN_MS : JOBS_PAUSED_IDLE_MS,
		retry: false,
	}));
}
