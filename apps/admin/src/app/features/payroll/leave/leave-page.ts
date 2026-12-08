import { Location } from '@angular/common';
import { Component, computed, inject, linkedSignal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute } from '@angular/router';

import { TranslocoModule } from '@jsverse/transloco';

import { AuthStore } from '@core/state/auth.store';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';

import { LeaveForm } from './leave-form';

import type { LeavePick } from '@saha-textile/contracts';

/** "2026-12-14,2026-12-15": the days a link fills in, each a whole day; anything else left out. */
export function daysOf(list: string | null): LeavePick[] {
	return (list ?? '')
		.split(',')
		.filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
		.map((day) => ({ day, part: 'full' as const }));
}

/**
 * The leave forms as pages (Portal Animation Brief section 15, L A): Ask for leave for yourself (Payroll › My
 * attendance › Ask for leave, P11) and Apply leave for someone (Payroll › Attendance › Apply leave, P12), the form
 * beside the person's balance and waiting requests. A link may name the person and the days to fill in; Cancel and
 * Save go back where the page was opened from.
 */
@Component({
	selector: 'app-leave-page',
	imports: [PageWrapper, TranslocoModule, LeaveForm],
	templateUrl: './leave-page.html',
})
export class LeavePage {
	private readonly route = inject(ActivatedRoute);
	private readonly location = inject(Location);
	private readonly data = toSignal(this.route.data, { initialValue: {} as Record<string, unknown> });
	private readonly query = toSignal(this.route.queryParamMap, { initialValue: this.route.snapshot.queryParamMap });

	readonly mode = computed(() => (this.data()['mode'] === 'someone' ? 'someone' : 'self'));
	readonly employeeId = linkedSignal(() => this.query().get('employeeId') ?? '');
	readonly start = computed(() => daysOf(this.query().get('days')));
	private readonly auth = inject(AuthStore);
	/** Yours for anyone who marks their own days; someone's for those in charge of a store (never read-only). */
	readonly mayView = computed(() =>
		this.auth.permissions().includes(this.mode() === 'self' ? 'attendance.use' : 'attendance.index'),
	);

	/** Back where the page was opened from (My attendance, Attendance, a person's calendar). */
	back(): void {
		this.location.back();
	}
}
