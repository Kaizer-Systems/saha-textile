import type { NotificationPlanPeriod } from '@saha-textile/contracts';

import { addDays, istDay, istDayBounds } from '../purchasing/fiscal-year';

/**
 * When a message plan's count starts again (Settings › Notification settings): at the first moment, in India's calendar,
 * of the next day, the next Monday or the next month after a moment. Counted from the last start when that is given, so
 * the start just passed never comes back however the clocks of two API copies differ.
 */
export function planPeriodAfter(period: NotificationPlanPeriod, after: Date): Date {
	const day = istDay(after);
	const [firstMoment] = istDayBounds(nextStart(period, day), day);
	return new Date(firstMoment);
}

/** The first day of the period after the one a day falls in. */
function nextStart(period: NotificationPlanPeriod, day: string): string {
	if (period === 'day') return addDays(day, 1);
	if (period === 'week') {
		// Monday is 1; a Sunday (0) is the last day of its week.
		const weekday = new Date(`${day}T00:00:00Z`).getUTCDay() || 7;
		return addDays(day, 8 - weekday);
	}
	const [year, month] = day.split('-').map(Number) as [number, number];
	return new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10);
}
