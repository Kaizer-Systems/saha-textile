/**
 * The servers' health watchers' shared record (droplet brief R3-E d): every server's watcher reports what it sees of
 * every server, and the rotation (each server's address in or out of Cloudflare) is kept beside the reports. Times are
 * the database's, so watchers on servers with different clocks agree how fresh a report is.
 */

export type ServerWatchPart = 'shop' | 'api' | 'admin';

/** What a watcher tells about its own server. */
export interface ServerWatchSelf {
	privateAddress: string | null;
	publicAddress: string | null;
	parts: ServerWatchPart[];
}

/** One watcher's view of one server, since when (the watcher's clock). */
export interface ServerWatchView {
	server: string;
	ok: boolean;
	since: string;
	detail: string;
}

export interface ServerWatchReport {
	watcher: string;
	/** The database's time of the report. */
	at: Date;
	self: ServerWatchSelf;
	views: ServerWatchView[];
}

export interface ServerWatchRotation {
	server: string;
	state: 'in' | 'out';
	by: string;
	at: Date;
}

export interface ServerWatchPort {
	/** Keeps a watcher's latest report, stamped with the database's time. */
	report(watcher: string, self: ServerWatchSelf, views: ServerWatchView[]): Promise<void>;
	/** The reports newer than `withinMs` (the database's clock), every rotation, and the database's time now. */
	read(withinMs: number): Promise<{ at: Date; reports: ServerWatchReport[]; rotations: ServerWatchRotation[] }>;
	/** Records a server's rotation as changed by `by`, stamped with the database's time. */
	setRotation(server: string, state: 'in' | 'out', by: string): Promise<void>;
}
