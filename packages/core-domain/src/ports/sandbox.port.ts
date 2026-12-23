import type { SandboxOutboxEntry, SandboxOutboxKind } from '@saha-textile/contracts';

/** One thing the sandbox did not send, before it is stored (id and time are the store's). */
export interface SandboxOutboxRecord {
	kind: SandboxOutboxKind;
	to: string;
	subject: string;
	details: Record<string, unknown>;
}

/**
 * Every collection of a database as documents, in a form that survives JSON (dates and ids keep
 * their types). A full copy is the sandbox's saved demo data; a few documents per collection are
 * the catalogue's sample rows.
 */
export interface SandboxSnapshot {
	database: string;
	takenAt: string;
	collections: Record<string, unknown[]>;
}

export interface SandboxExportOptions {
	perCollection?: number;
	relaxed?: boolean;
	exclude?: readonly string[];
}

/**
 * The sandbox's own storage (sandbox brief S2–S4): the "Would have sent" outbox, and taking and
 * putting back the saved copy of the demo data. Only ever bound against a database whose name
 * ends in `_sandbox`; the adapter refuses any other.
 */
export interface SandboxStore {
	/** The database this store writes to. */
	databaseName(): string;
	recordOutbox(record: SandboxOutboxRecord): Promise<SandboxOutboxEntry>;
	/** Newest first. */
	listOutbox(limit: number): Promise<{ entries: SandboxOutboxEntry[]; total: number }>;
	/**
	 * Every collection, or at most `perCollection` documents of each (oldest first), leaving out the
	 * `exclude` ones. Canonical Extended JSON, which a restore needs, unless `relaxed` asks for the
	 * readable form.
	 */
	exportCollections(options?: SandboxExportOptions): Promise<SandboxSnapshot>;
	/** Empties every collection, then writes back the snapshot's documents. */
	restore(snapshot: SandboxSnapshot): Promise<{ collections: number; documents: number }>;
}
