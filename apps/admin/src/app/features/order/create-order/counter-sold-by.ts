import { Component, computed, inject, input, model, signal } from '@angular/core';

import { TranslocoModule } from '@jsverse/transloco';
import { injectQuery } from '@tanstack/angular-query-experimental';
import { Select2, Select2Data, Select2SearchEvent, Select2UpdateEvent } from 'ng-select2-component';
import { firstValueFrom } from 'rxjs';

import { COUNTER_KEYS, CounterGateway } from '@core/counter/counter.gateway';

import type { CounterSalesman } from '@saha-textile/contracts';

/** A salesman as the Sold by list shows them: "Sohini Pal · E015 · Sales". */
export function salesmanLabel(row: Pick<CounterSalesman, 'name' | 'code' | 'designation'>): string {
	return [row.name, row.code, row.designation].filter((part) => !!part).join(' · ');
}

/**
 * "Sold by" on a counter sale (Salesman and commission brief, pictures a1, a2 and f2; owner 23 Dec 2026): required on
 * every counter sale at every shop, whether Sales commission is on or off. The theme dropdown with its search box on,
 * searched on the server as staff type a name or an employee code, and listing only this shop's own staff (S4). The
 * help line names the shop's rule set and version in force today, or says no commission is worked out; it never shows
 * an amount (S11). Used on Create order's counter and for an exchange's new bill.
 */
@Component({
	selector: 'app-counter-sold-by',
	templateUrl: './counter-sold-by.html',
	imports: [Select2, TranslocoModule],
})
export class CounterSoldBy {
	private readonly gateway = inject(CounterGateway);

	/** The counter's shop; none yet lists nobody. */
	readonly locationId = input<string | null>(null);
	readonly storeName = input('');
	readonly salesman = model<CounterSalesman | null>(null);
	/** The help line about commission beside the list; off where the screen says its own (a bill's change of salesman). */
	readonly help = input(true);

	private readonly term = signal('');
	private timer: ReturnType<typeof setTimeout> | null = null;

	readonly found = injectQuery(() => ({
		queryKey: COUNTER_KEYS.salesmen(this.locationId(), this.term()),
		queryFn: () => firstValueFrom(this.gateway.salesmen(this.locationId() as string, this.term())),
		enabled: !!this.locationId(),
		placeholderData: (previous: CounterSalesman[] | undefined) => previous,
	}));
	readonly status = injectQuery(() => ({
		queryKey: COUNTER_KEYS.commission(this.locationId()),
		queryFn: () => firstValueFrom(this.gateway.commission(this.locationId() as string)),
		enabled: !!this.locationId() && this.help(),
	}));

	/** The list's rows: the person chosen first, so they stay shown, then what the search found. */
	readonly options = computed<Select2Data>(() => {
		const chosen = this.salesman();
		const rows: Select2Data = chosen ? [{ value: chosen.employeeId, label: salesmanLabel(chosen) }] : [];
		for (const row of this.found.data() ?? []) {
			if (row.employeeId !== chosen?.employeeId) rows.push({ value: row.employeeId, label: salesmanLabel(row) });
		}
		return rows;
	});
	/** Commission is worked out here now: both switches on and a version in force today. */
	readonly ruleSet = computed(() => {
		const status = this.status.data();
		return status?.businessOn && status.shopOn ? status.ruleSet : null;
	});
	/** Why no commission is worked out: a switch is off, or the shop has no rule set in force today. */
	readonly off = computed<'off' | 'noRuleSet' | null>(() => {
		const status = this.status.data();
		if (!status) return null;
		if (!status.businessOn || !status.shopOn) return 'off';
		return status.ruleSet ? null : 'noRuleSet';
	});

	search(event: Select2SearchEvent): void {
		const q = event.search.trim();
		if (this.timer) clearTimeout(this.timer);
		this.timer = setTimeout(() => this.term.set(q), 300);
	}

	pick(event: Select2UpdateEvent): void {
		const id = event.value === null || event.value === undefined ? '' : String(event.value);
		if (id === (this.salesman()?.employeeId ?? '')) return;
		this.salesman.set((this.found.data() ?? []).find((row) => row.employeeId === id) ?? null);
	}
}
