import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit, Optional } from '@nestjs/common';
import { indiaDay, TOOLS_VOLUME } from '@saha-textile/release-console-contracts';

import { ServerSettings } from './server-env.js';
import { KeySourceService } from '../keys/key-source.js';
import { PushEvents } from '../push/push-events.js';
import { ConsoleStore } from '../store/console-store.js';
import { doWrites } from '../vendors/do-writes.js';
import { VendorError } from '../vendors/http.js';

/** How often the console looks whether today's snapshot is due. */
export const SNAPSHOT_CHECK_MS = 3_600_000;
/** A snapshot is due once the newest is this old: a day, less the hour between looks so it never slips a day. */
export const SNAPSHOT_EVERY_MS = 23 * 3_600_000;
/** How many of the console's own snapshots are kept; older ones are deleted. */
export const SNAPSHOTS_KEPT = 7;
/** The tag the console puts on each of its own snapshots. */
export const SNAPSHOT_TAG = 'saha-textile-release-console';
/** The console's own snapshots are named after its volume and the moment, in UTC: `<volume>-20261207-0400`. */
const PREFIX = `${TOOLS_VOLUME}-`;
const OWN_NAME = new RegExp(`^${TOOLS_VOLUME}-\\d{8}-\\d{4}$`);
const stamp = (now: number) => new Date(now).toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-');
/**
 * One of the console's own snapshots: its exact name format and its tag. Anything else of the volume, such as a
 * hand-made `…-before-move` or one DigitalOcean named, is never counted or deleted.
 */
export const isOwnSnapshot = (x: { name: string; tags: string[] }): boolean =>
	OWN_NAME.test(x.name) && x.tags.includes(SNAPSHOT_TAG);

/**
 * The console's volume snapshots (docker/release-console/README.md: "a DigitalOcean volume of its own, with a daily
 * snapshot"; first-boot.yaml, receive-console.sh): on its own server, once a day, the console snapshots its volume
 * (saha-textile-release-console-data) with its full-access DigitalOcean key, and keeps the newest seven of its own,
 * deleting older ones; any other snapshot of the volume is left alone (isOwnSnapshot: its name format and its tag).
 * Each snapshot and each deletion is in the audit log; a failure, a missing key included, once a day, also pushed as
 * "backup failed". Off on the Mac, whose console has no such volume.
 */
@Injectable()
export class ConsoleSnapshots implements OnModuleInit, OnModuleDestroy {
	/** DigitalOcean's calls; tests stand in for them. */
	do: Pick<typeof doWrites, 'volumesNamed' | 'volumeSnapshots' | 'snapshotVolume' | 'deleteSnapshot'> = doWrites;
	private timer: ReturnType<typeof setInterval> | null = null;
	private running = false;
	private failedAt = 0;

	constructor(
		private readonly settings: ServerSettings,
		private readonly keys: KeySourceService,
		private readonly store: ConsoleStore,
		// A failure is also pushed as "backup failed", so it is never silent.
		@Optional() @Inject(PushEvents) private readonly events?: PushEvents,
	) {}

	onModuleInit(): void {
		if (this.settings.mode !== 'server') return;
		this.timer = setInterval(() => void this.tick(), SNAPSHOT_CHECK_MS);
		this.timer.unref();
	}

	onModuleDestroy(): void {
		if (this.timer) clearInterval(this.timer);
		this.timer = null;
	}

	/** One look: a snapshot when the newest of the console's own is a day old, then the oldest past seven deleted. */
	async tick(now = Date.now()): Promise<'made' | 'kept' | 'busy' | 'failed'> {
		if (this.running) return 'busy';
		this.running = true;
		try {
			const key = this.keys.get('CONSOLE_DO_WRITE_TOKEN');
			if (!key)
				throw new VendorError(
					'The console has no DigitalOcean full-access key (CONSOLE_DO_WRITE_TOKEN), so it cannot snapshot its volume.',
					0,
				);
			const [volume] = await this.do.volumesNamed(key, TOOLS_VOLUME);
			if (!volume) throw new VendorError(`DigitalOcean lists no volume named ${TOOLS_VOLUME}.`, 404);
			const own = (await this.do.volumeSnapshots(key, volume.id))
				.filter(isOwnSnapshot)
				.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
			const newest = own[0] ? Date.parse(own[0].createdAt) : 0;
			const due = now - newest >= SNAPSHOT_EVERY_MS;
			if (due) {
				const name = `${PREFIX}${stamp(now)}`;
				const id = await this.do.snapshotVolume(key, volume.id, name, [SNAPSHOT_TAG]);
				own.unshift({ id, name, createdAt: new Date(now).toISOString(), tags: [SNAPSHOT_TAG] });
				this.store.audit(null, 'console-snapshot', `${name} of the console's volume`);
			}
			// Each one deleted is in the audit log at once, so a prune that stops halfway still names what it deleted.
			for (const x of own.slice(SNAPSHOTS_KEPT)) {
				await this.do.deleteSnapshot(key, x.id);
				this.store.audit(
					null,
					'console-snapshot-pruned',
					`${x.name} deleted; the newest ${SNAPSHOTS_KEPT} are kept`,
				);
			}
			return due ? 'made' : 'kept';
		} catch (err) {
			if (now - this.failedAt >= SNAPSHOT_EVERY_MS) {
				const words = err instanceof VendorError ? err.message : 'DigitalOcean could not be reached.';
				this.store.step(() => {
					this.store.audit(null, 'console-snapshot-failed', words);
					this.events?.note(
						{
							id: `console-snapshot-${indiaDay(now)}`,
							kind: 'backup-failed',
							where: 'Release Console',
							body: 'The console’s daily snapshot failed.',
							named: `The console’s daily snapshot failed: ${words}`.slice(0, 240),
							url: '/',
						},
						now,
					);
				});
				this.failedAt = now;
			}
			return 'failed';
		} finally {
			this.running = false;
		}
	}
}
