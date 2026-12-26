import { indiaDay, type DomainsView } from '@saha-textile/release-console-contracts';

import type { RingCard } from './ring-cards';

/**
 * The figures of the R2 pictures G-13 to G-24 (round of 7 December), worked out from what the console read: nothing
 * here is drawn that was not measured, and a figure nothing measured is the kit's empty state.
 */

const DAY = 86_400_000;
/** A certificate lasts 90 days at most here (Google's and Let's Encrypt's edge certificates). */
export const CERT_DAYS = 90;

/** The months as the pictures write them ("Sep", not the en-GB "Sept"). */
export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "7 Dec", the day in India. */
export const dayMonth = (at: string | number) => {
	const [, month, day] = indiaDay(at).split('-').map(Number) as [number, number, number];
	return `${day} ${MONTHS[month - 1] as string}`;
};
/** "28 Jan 2027". */
export const dayMonthYear = (iso: string) => `${dayMonth(iso)} ${indiaDay(iso).slice(0, 4)}`;

/** A certificate's tone: red under a week, amber under 30 days, green otherwise. */
export const certTone = (days: number) => (days < 7 ? 'r' : days < 30 ? 'a' : 'g');

/**
 * G-15, Certificates · days left of 90: a ring for each edge certificate (days left in the middle, the ring filled by
 * its share of 90), then one for each server domain that did not answer (red, "—", NONE).
 */
export function certRings(view: DomainsView, now: number): RingCard[] {
	const certs = view.certificates.map((c, i): RingCard => {
		const status = c.status.replace(/_issued$/, '');
		const at = c.expiresOn ? Date.parse(c.expiresOn) : Number.NaN;
		if (Number.isNaN(at))
			return {
				key: `c${i}`,
				pct: 0,
				tone: 'm',
				label: 'NONE',
				text: '—',
				name: c.hosts.join(', '),
				sub: `${c.issuer || '—'} · ${status} · no expiry date`,
			};
		const days = Math.max(0, Math.floor((at - now) / DAY));
		return {
			key: `c${i}`,
			pct: (days / CERT_DAYS) * 100,
			tone: certTone(days),
			label: 'LEFT',
			text: `${days}d`,
			name: c.hosts.join(', '),
			sub: `${c.issuer || '—'} · ${status} · ${dayMonthYear(c.expiresOn as string)}`,
		};
	});
	const silent = view.hosts
		.filter((h) => !h.ok)
		.map((h): RingCard => ({
			key: `h:${h.host}`,
			pct: 0,
			tone: 'r',
			label: 'NONE',
			text: '—',
			name: h.host,
			// "getaddrinfo ENOTFOUND staging.sahatextile.com" says the host twice; the card names it once.
			sub: `not answering · ${h.error.replace(` ${h.host}`, '') || 'no answer'}`,
		}));
	return [...certs, ...silent];
}
