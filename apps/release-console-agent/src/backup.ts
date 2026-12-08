import type { AgentBackup } from '@saha-textile/release-console-contracts';

/**
 * The server's nightly backup, as its status files say (docker/production/first-boot.yaml, part `backup`):
 * `last-backup` holds backup.sh's stamp of the last one that worked; `last-backup-failed` holds the stamp of a failure
 * and its one line of why, until the next backup that works removes it. The agent reads them through a read-only
 * mount of /opt/saha-textile/status and sends what they say, nothing else.
 */

/** backup.sh's stamp (`2026-12-07T21-05-03Z`) as an ISO time, or null. */
export function stampTime(stamp: string): string | null {
	const m = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})Z$/.exec(stamp.trim());
	return m ? `${m[1]}T${m[2]}:${m[3]}:${m[4]}Z` : null;
}

/** The backup's state from the two files' text (null for a file that is not there); none when neither is. */
export function backupOf(last: string | null, failed: string | null): AgentBackup | null {
	if (last === null && failed === null) return null;
	const first = (text: string | null) => (text ?? '').split('\n', 1).join('').trim();
	const line = first(failed);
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
	return { lastAt: stampTime(first(last)), failedAt, reason };
}
