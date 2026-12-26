import type { AgentBackup, AgentBoot } from '@saha-textile/release-console-contracts';

/**
 * The server's nightly backup, as its status files say (docker/production/first-boot.yaml, part `backup`):
 * `last-backup` holds backup.sh's stamp of the last one that worked; `last-backup-failed` holds the stamp of a failure
 * and its one line of why, until the next backup that works removes it. The agent reads them through a read-only
 * mount of /opt/saha-textile/status and sends what they say, nothing else.
 */

/** backup.sh's stamp (`2026-12-07T21-05-03Z`) as an ISO time, or null when it is not one, or not a real moment. */
export function stampTime(stamp: string): string | null {
	const m = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})Z$/.exec(stamp.trim());
	if (!m) return null;
	const iso = `${m[1]}T${m[2]}:${m[3]}:${m[4]}Z`;
	// The shape alone lets month 13 or 30 February through. A month or minute out of range does not parse at all, and
	// a day past its month's end (or hour 24) rolls into the next, so only a real moment reads back as itself.
	const at = Date.parse(iso);
	return !Number.isNaN(at) && new Date(at).toISOString() === iso.replace('Z', '.000Z') ? iso : null;
}

/** A status file's first line, trimmed; empty when the file is not there. */
const first = (text: string | null) => (text ?? '').split('\n', 1).join('').trim();

/** A failure's status file, "<stamp> <one line of why>": when it failed (null for no real stamp) and why. */
function failureOf(text: string | null): { failedAt: string | null; reason: string | null } {
	const line = first(text);
	const space = line.indexOf(' ');
	const failedAt = stampTime(space < 0 ? line : line.slice(0, space));
	// The line is trimmed, so a space in it always has words after it.
	const reason =
		failedAt && space > 0
			? line
					.slice(space + 1)
					.trim()
					.slice(0, 200)
			: null;
	return { failedAt, reason };
}

/** The backup's state from the two files' text (null for a file that is not there); none when neither is. */
export function backupOf(last: string | null, failed: string | null): AgentBackup | null {
	if (last === null && failed === null) return null;
	return { lastAt: stampTime(first(last)), ...failureOf(failed) };
}

/**
 * Parts that did not come back after the server started, as `last-boot-failed` says (docker/production/bin/boot.sh);
 * none when the file is not there or holds no real stamp.
 */
export function bootOf(failed: string | null): AgentBoot | null {
	const { failedAt, reason } = failureOf(failed);
	return failedAt ? { failedAt, reason } : null;
}
