import type { AlertRule, PushLevel } from '@saha-textile/release-console-contracts';

/**
 * Everything the console pushes, in one place: each kind's level and its words in Devices and alerts › What gets
 * pushed (brief D2.8). The push service takes each notification's level from here, and the screen lists exactly these,
 * so the panel always says what is really sent. D2.8's own words are used wherever the console has that source; a
 * kind it pushes beyond them is listed too, in the same plain words.
 */
export interface PushKind {
	id: string;
	level: PushLevel;
	words: string;
	/**
	 * The title's second half when it is not the level: "Staging · move put back" (round-7 brief C-D2), "Cloudflare ·
	 * change made" (A-P2).
	 */
	title?: string;
}

export const PUSH_KINDS = [
	// Critical: always comes through, quiet hours or not.
	{ id: 'server-down', level: 'critical', words: 'server not answering' },
	{ id: 'container-down', level: 'critical', words: 'container down or restarting in a loop' },
	{ id: 'deploy-failed', level: 'critical', words: 'deploy failed' },
	{ id: 'backup-failed', level: 'critical', words: 'backup failed' },
	{ id: 'new-device', level: 'critical', words: 'sign-in from a new device' },
	{ id: 'disk-full', level: 'critical', words: 'disk over 95%' },
	{ id: 'memory-full', level: 'critical', words: 'memory over 97%' },
	{ id: 'key-failing', level: 'critical', words: 'a key expired or failing its check' },
	{ id: 'errors-high', level: 'critical', words: 'errors over 20% of requests' },
	{ id: 'helper-silent', level: 'critical', words: 'the Mac helper silent over 1 min' },
	{
		id: 'move-put-back',
		level: 'critical',
		words: 'a data move put back by its 30-minute watch',
		title: 'move put back',
	},
	// Review R6: a move kept as its watch found it worse (too late to stop safely), and a put back that failed.
	{
		id: 'move-watch-late',
		level: 'critical',
		words: 'a data move kept as its watch found it worse',
		title: 'move kept, watch found it worse',
	},
	{
		id: 'move-put-back-failed',
		level: 'critical',
		words: 'a data move’s put back failed',
		title: 'put back failed',
	},
	// Round 7 Dec part A (Q2 A): a change made on the console's server, to every device but the one that made it.
	{
		id: 'change-made',
		level: 'critical',
		words: 'a change to servers, DNS, Cloudflare or secrets made from another device',
		title: 'change made',
	},
	// Review R5 F12: this device's push changed or turned off from another device.
	{
		id: 'device-changed',
		level: 'critical',
		words: 'this device’s push changed or turned off from another device',
		title: 'device changed',
	},
	// Warning: waits for the end of quiet hours.
	{ id: 'memory', level: 'warning', words: 'memory over 90%' },
	{ id: 'disk', level: 'warning', words: 'disk over 85%' },
	{ id: 'unhealthy', level: 'warning', words: 'unhealthy over 1 min' },
	{ id: 'agent-silent', level: 'warning', words: 'agent silent over 2 min' },
	{ id: 'clock', level: 'warning', words: 'a server’s clock over 500 ms off, or not known' },
	{ id: 'server-out', level: 'warning', words: 'a server taken out of Cloudflare’s rotation by its watchers' },
	{ id: 'server-kept', level: 'warning', words: 'an unwell server kept in the rotation as a name’s last address' },
	{ id: 'certificate', level: 'warning', words: 'certificate within 14 days' },
	{ id: 'key-expiring', level: 'warning', words: 'a key within 14 days' },
	{ id: 'errors', level: 'warning', words: 'errors over 5% of requests' },
	{ id: 'run-failed', level: 'warning', words: 'a local run failed' },
	{ id: 'layout-failed', level: 'warning', words: 'a layout’s firewall or DNS change failed after its deploy' },
	// Info: waits for the end of quiet hours too.
	{ id: 'deploy-waiting', level: 'info', words: 'deploy waiting for approval' },
	{ id: 'deploy-finished', level: 'info', words: 'deploy finished' },
	{ id: 'rollback-done', level: 'info', words: 'rollback done' },
	{ id: 'accepted-warnings', level: 'info', words: 'weekly accepted-warnings list' },
	{ id: 'layout-settled', level: 'info', words: 'a layout’s old firewall allowances removed after its deploy' },
] as const satisfies readonly PushKind[];

export type PushKindId = (typeof PUSH_KINDS)[number]['id'];

/** One kind by its id. */
export const pushKind = (id: PushKindId): PushKind => PUSH_KINDS.find((k) => k.id === id) as PushKind;

/** Each alert rule's push kind, by the alert's colour (a rule that never turns red names one kind for both). */
const ALERT_KINDS: Record<AlertRule, { amber: PushKindId; red: PushKindId }> = {
	disk: { amber: 'disk', red: 'disk-full' },
	'server-disk': { amber: 'disk', red: 'disk-full' },
	'container-memory': { amber: 'memory', red: 'memory-full' },
	'container-down': { amber: 'container-down', red: 'container-down' },
	'container-restarting': { amber: 'container-down', red: 'container-down' },
	'container-unhealthy': { amber: 'unhealthy', red: 'unhealthy' },
	'agent-silent': { amber: 'agent-silent', red: 'agent-silent' },
	'server-clock': { amber: 'clock', red: 'clock' },
	'server-out': { amber: 'server-out', red: 'server-out' },
	'server-kept': { amber: 'server-kept', red: 'server-kept' },
	'helper-down': { amber: 'helper-silent', red: 'helper-silent' },
	'run-failed': { amber: 'run-failed', red: 'run-failed' },
	'key-expiring': { amber: 'key-expiring', red: 'key-failing' },
	'errors-rising': { amber: 'errors', red: 'errors-high' },
};

/** An alert's push kind: by its rule and colour; a rule the console does not know is pushed by its colour alone. */
export function kindOfAlert(a: { rule: string; level: string }): PushKind {
	const kinds = ALERT_KINDS[a.rule as AlertRule] as { amber: PushKindId; red: PushKindId } | undefined;
	if (kinds) return pushKind(a.level === 'red' ? kinds.red : kinds.amber);
	return { id: a.rule, level: a.level === 'red' ? 'critical' : 'warning', words: a.rule };
}

/** What gets pushed, as D2.8 lists it: critical, then warning, then info, each with its kinds' words. */
export function pushedList(): { level: PushLevel; items: string[] }[] {
	return (['critical', 'warning', 'info'] as const).map((level) => ({
		level,
		items: PUSH_KINDS.filter((k) => k.level === level).map((k) => k.words),
	}));
}
