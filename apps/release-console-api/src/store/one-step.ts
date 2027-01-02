import type { DatabaseSync } from 'node:sqlite';

/** What a step may answer: anything but a promise, whose work would go on after the step has ended. */
export type Now<T> = T extends PromiseLike<unknown> ? never : T;

/**
 * Everything one press, one timer's turn or one frame from a server saves, as one step: all of it is kept, or none of
 * it. It joins a step that is open already. `BEGIN IMMEDIATE` takes the database's one pen first, so what the step
 * reads is still true when it writes (the command for a forgotten PIN runs beside the console's API).
 *
 * Only the database is part of it. What a step changes in memory comes last in it or after it, and a file, a push or
 * another company's service is never touched inside one. An error ends the whole step, so none is caught inside it.
 */
export function oneStep<T>(db: DatabaseSync, work: () => Now<T>): Now<T> {
	if (db.isTransaction) return work();
	db.exec('BEGIN IMMEDIATE');
	try {
		const done = work();
		db.exec('COMMIT');
		return done;
	} catch (err) {
		// A full disk can end the step by itself: then nothing of it is left to take back.
		if (db.isTransaction) db.exec('ROLLBACK');
		throw err;
	}
}
