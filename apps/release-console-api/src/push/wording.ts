import { kindOfAlert } from './push-kinds.js';

import type { AlertRule, PushLevel, PushMessage, QuietHours } from '@saha-textile/release-console-contracts';

/**
 * What a push says. Lock screens can be read by anyone nearby, so the words stay generic (brief D5, Q4 A): the
 * environment, how loud, and what kind of trouble, never a server or container name unless the owner turns names on
 * in Devices and alerts. Detail is only shown inside the console, after sign-in.
 */

/** One alert row, as the push watcher reads it. */
export interface AlertFacts {
	id: number;
	rule: string;
	subject: string;
	level: string;
	title: string;
	firedAt: string;
	resolvedAt: string | null;
	acknowledgedAt: string | null;
	snoozedUntil: string | null;
}

/** An alert's push level, from its kind in the one list of what gets pushed (push-kinds.ts, brief D2.8). */
export const levelOf = (a: Pick<AlertFacts, 'level' | 'rule'>): PushLevel => kindOfAlert(a).level;

/** One generic sentence per rule (D5: "A container is near its memory limit."). */
const SENTENCES: Record<AlertRule, string> = {
	disk: 'The start-up disk is filling up.',
	'container-down': 'A container has stopped.',
	'helper-down': 'The Mac helper is not answering.',
	'run-failed': 'A local run failed.',
	'key-expiring': 'A key is expiring or failing its check.',
	'errors-rising': 'Errors are rising.',
	'container-restarting': 'A container is restarting in a loop.',
	'container-unhealthy': 'A container is failing its health check.',
	'container-memory': 'A container is near its memory limit.',
	'server-disk': 'A server’s disk is filling up.',
	'agent-silent': 'A server has stopped sending its figures.',
	'server-clock': 'A server’s clock is off, or not known.',
	'server-out': 'A server is out of the rotation.',
	'server-kept': 'An unwell server is kept in the rotation.',
};

/**
 * Where an alert is: a server's alerts name `<environment>/<server>[/<container>]`; this computer's (the local
 * stack) name a container, a key or the Mac, and count as Local.
 */
export function placeOf(subject: string): { environment: string; server: string | null; container: string | null } {
	const [environment, server, container] = subject.split('/');
	if (!server) return { environment: 'Local', server: null, container: null };
	const env = environment as string;
	return { environment: env.charAt(0).toUpperCase() + env.slice(1), server, container: container ?? null };
}

/** A container's short name: `saha-textile-production-worker-1` → `worker`. */
export const shortName = (name: string): string =>
	name.replace(/^saha-textile-(?:[a-z]+-)?/, '').replace(/-\d+$/, '') || name;

export interface MessageParts {
	url: string;
	token: string | null;
	badge: number;
	showNames: boolean;
}

/** The notification for an open alert: "Production · warning" / "A container is near its memory limit." */
export function alertMessage(a: AlertFacts, parts: MessageParts): PushMessage {
	const where = placeOf(a.subject);
	const sentence = SENTENCES[a.rule as AlertRule] ?? 'Something needs a look.';
	const named = where.container ? `${shortName(where.container)} on ${where.server}` : (where.server ?? a.subject);
	return {
		v: 1,
		kind: 'show',
		tag: `alert-${a.id}`,
		title: `${where.environment} · ${levelOf(a)}`,
		body: parts.showNames ? `${a.title} · ${named}` : sentence,
		level: levelOf(a),
		url: parts.url,
		actions: ['acknowledge', 'open', 'snooze'],
		token: parts.token,
		badge: parts.badge,
		quiet: false,
	};
}

/**
 * Removes an ended alert's notification. A device whose system must show something for every push (Safari's push,
 * on iPhone, iPad and Mac) gets a quiet replacement saying it ended instead.
 */
export function clearMessage(
	a: AlertFacts,
	parts: Omit<MessageParts, 'showNames' | 'token'>,
	replace: boolean,
): PushMessage {
	return {
		v: 1,
		kind: 'clear',
		tag: `alert-${a.id}`,
		title: `${placeOf(a.subject).environment} · resolved`,
		body: 'It has ended. Nothing to do.',
		level: levelOf(a),
		url: parts.url,
		actions: [],
		token: null,
		badge: parts.badge,
		quiet: replace,
	};
}

/** Minutes since midnight of `hh:mm`. */
const minutes = (hhmm: string): number => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));

/** True while it is quiet hours in the owner's time zone (a window may cross midnight, as 23:00 – 07:00 does). */
export function inQuietHours(q: QuietHours, now: number): boolean {
	const parts = new Intl.DateTimeFormat('en-GB', {
		timeZone: q.timeZone,
		hour: '2-digit',
		minute: '2-digit',
		hourCycle: 'h23',
	}).format(new Date(now));
	const at = minutes(parts);
	const from = minutes(q.from);
	const to = minutes(q.to);
	if (from === to) return false;
	return from < to ? at >= from && at < to : at >= from || at < to;
}

/** Whether a device set to `mode` receives a push of `level`. */
export function wants(mode: 'all' | 'critical' | 'none', level: PushLevel): boolean {
	return mode === 'all' || (mode === 'critical' && level === 'critical');
}
