import {
	type OnceAdded,
	OnceKeyBusyError,
	type OnceKeyOf,
	type OnceKeyRepository,
	type OnceKeyRow,
	OnceKeyTakenError,
	type TransactionContext,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

const nameOf = ({ person, route, key }: OnceKeyOf) => `${person} ${route} ${key}`;

/**
 * The once-only keys in memory, with steps that save all or nothing as the database's do: a key written in a step is seen
 * by the others only once that step has ended well, and another step that writes it meanwhile is told it is busy. Two
 * copies of the API share one of these.
 */
export class OnceKeysInMemory implements OnceKeyRepository, TransactionManagerPort {
	readonly rows = new Map<string, OnceKeyRow>();
	private readonly writing = new Map<string, { row: OnceKeyRow; by: TransactionContext }>();
	/** How many steps have run, whether they ended well or not. */
	steps = 0;

	async withTransaction<T>(work: (context: TransactionContext) => Promise<T>): Promise<T> {
		const context: TransactionContext = { step: (this.steps += 1) };
		const mine = () => [...this.writing].filter(([, { by }]) => by === context);
		try {
			const done = await work(context);
			for (const [name, { row }] of mine()) this.rows.set(name, row);
			return done;
		} finally {
			for (const [name] of mine()) this.writing.delete(name);
		}
	}

	async find(of: OnceKeyOf): Promise<OnceKeyRow | null> {
		return this.rows.get(nameOf(of)) ?? null;
	}

	async keep(row: Omit<OnceKeyRow, 'added'>, by: TransactionContext): Promise<void> {
		const name = nameOf(row);
		if (this.rows.has(name)) throw new OnceKeyTakenError();
		if (this.writing.has(name)) throw new OnceKeyBusyError();
		this.writing.set(name, { row: { ...row, added: [] }, by });
	}

	async made(of: OnceKeyOf, added: readonly OnceAdded[], by: TransactionContext): Promise<void> {
		const written = this.writing.get(nameOf(of));
		if (written?.by !== by) throw new Error('the key is noted in another step than it was written in');
		written.row = { ...written.row, added };
	}

	async forget(of: OnceKeyOf): Promise<void> {
		this.rows.delete(nameOf(of));
	}
}
