import { INDIA_TIME_ZONE, indiaDay, indiaWords } from '@saha-textile/release-console-contracts';

/** “10 Nov, 14:05” in India's time; “—” when there is no time. */
export function when(iso: string | null | undefined): string {
	if (!iso) return '—';
	const t = new Date(iso);
	return Number.isNaN(t.getTime())
		? '—'
		: t.toLocaleString('en-IN', {
				day: 'numeric',
				month: 'short',
				hour: '2-digit',
				minute: '2-digit',
				hour12: false,
				timeZone: INDIA_TIME_ZONE,
			});
}

/** The day in India, “2026-12-01”, or “—”. */
export const day = (iso: string | null | undefined): string => (iso ? indiaDay(iso) : '—');

/** “02:05 pm”: the time of day in India. */
export const timeOf = (at: string | number): string => indiaWords(at, { hour: '2-digit', minute: '2-digit' }, 'en-IN');

/** “10 Nov, 02:05 pm”, in India's time. */
export const dayTimeOf = (at: string | number): string =>
	indiaWords(at, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }, 'en-IN');

/** When a screen's figures were read (“read 02:05 pm”), or that they are being read. */
export const readAt = (at: number): string => (at ? `read ${timeOf(at)}` : 'reading…');
