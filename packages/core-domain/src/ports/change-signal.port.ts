/**
 * Change signals (owner pick R3-B d, 16 Dec 2026): a small record per topic in the database, whose version the saving
 * copy raises; every copy follows the records through a change stream, and re-reads them every 30 seconds so a dropped
 * stream never leaves a copy holding something stale. Copies keep caches only with a topic and a declared maximum age.
 */

/** Version per topic; a topic never raised reads 0, and reads 0 again if its record is deleted. */
export type ChangeVersions = Record<string, number>;

export interface ChangeSignalWatch {
	close(): Promise<void>;
}

export interface ChangeSignalPort {
	/** Adds 1 to the topic's version and returns the new version. */
	bump(topic: string): Promise<number>;
	/** Current versions of these topics, in one read. */
	versions(topics: readonly string[]): Promise<ChangeVersions>;
	/**
	 * Follows the change records: `onChange(topic, version)` for every raise, and version 0 for a deleted record.
	 * `onError` runs once when the stream fails; the stream is closed by then, and the caller may watch again.
	 */
	watch(onChange: (topic: string, version: number) => void, onError: (error: unknown) => void): ChangeSignalWatch;
}
