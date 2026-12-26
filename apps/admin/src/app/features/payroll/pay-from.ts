import { computed, inject, linkedSignal, type WritableSignal } from '@angular/core';

import { injectQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { PAYROLL_KEYS } from '@core/accounts/payroll.gateway';
import { DateRulesGateway } from '@core/date-rules/date-rules.gateway';

/**
 * The day a pay change starts, offered before anybody picks one: worked out from India's today as the API's clock has it,
 * and empty until that is read. A day already there stays, also when India's day turns while the page is open.
 */
export function injectPayFrom(offered: (today: string) => string): WritableSignal<string> {
	const dates = inject(DateRulesGateway);
	const rules = injectQuery(() => ({
		queryKey: PAYROLL_KEYS.employeeDayRules,
		queryFn: () => firstValueFrom(dates.employeeDayRules()),
	}));
	const today = computed(() => rules.data()?.today ?? '');
	return linkedSignal<string, string>({
		source: today,
		computation: (day, before) => before?.value || (day && offered(day)),
	});
}
