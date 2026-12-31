import type { CashRepository, TransactionContext, TransactionManagerPort } from '@saha-textile/core-domain';

/** How often something is worked out again when what it rests on was saved anew meanwhile. */
const TRIES = 3;

/**
 * Saves what takes too long to judge for a transaction. `work` judges it and gives the save; the save is then written in
 * the turns named (`CashRepository.takeTurns`), unless one of them was taken since before the work began: then `work`
 * judges again on what the others saved. Null when one was taken every time, with nothing saved.
 *
 * The turns are taken before the save, so whoever comes meanwhile waits for all of it. A long save that others needn't
 * wait for takes them last: one taken since the step began then stops the taking, the step starts over and finds it.
 */
export async function savedUnlessMoved<T>(
	turns: Pick<CashRepository, 'takeTurns' | 'turnsTaken'>,
	transactions: TransactionManagerPort,
	names: readonly string[],
	work: () => Promise<(context: TransactionContext) => Promise<T>>,
	when: 'first' | 'last' = 'first',
): Promise<{ saved: T } | null> {
	// A turn's count only ever rises, so the sum tells whether any of them was taken.
	const taken = async (context?: TransactionContext) => {
		let sum = 0;
		for (const name of names) sum += await turns.turnsTaken(name, context);
		return sum;
	};
	for (let tried = 0; tried < TRIES; tried += 1) {
		const before = await taken();
		const save = await work();
		const done = await transactions.withTransaction(async (context) => {
			if ((await taken(context)) !== before) return null;
			if (when === 'first') await turns.takeTurns(names, null, context);
			const saved = await save(context);
			if (when === 'last') await turns.takeTurns(names, null, context);
			return { saved };
		});
		if (done) return done;
	}
	return null;
}
