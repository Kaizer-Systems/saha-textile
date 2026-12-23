/** Minutes since midnight in `zone` (the layout's quiet-hours zone), from the system's time zone data. */
export function minutesIn(at: Date, zone: string): number {
	const parts = new Intl.DateTimeFormat('en-GB', {
		timeZone: zone,
		hour: '2-digit',
		minute: '2-digit',
		hourCycle: 'h23',
	}).formatToParts(at);
	const value = Object.fromEntries(parts.map((part) => [part.type, part.value]));
	return Number(value['hour']) * 60 + Number(value['minute']);
}

/** `HH:MM` as minutes since midnight. */
export const minutesOf = (time: string): number => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

/** True when `minutes` falls in [from, until), a window that may run past midnight (01:30 to 06:30, 22:00 to 02:00). */
export function inWindow(minutes: number, from: string, until: string): boolean {
	const start = minutesOf(from);
	const end = minutesOf(until);
	return start <= end ? minutes >= start && minutes < end : minutes >= start || minutes < end;
}

/** A clock time in `zone` for people to read (cool-down ends at 14:05). */
export function clockTime(at: Date, zone: string): string {
	const minutes = minutesIn(at, zone);
	return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}
