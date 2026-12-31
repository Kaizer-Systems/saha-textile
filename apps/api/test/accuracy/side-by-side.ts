import { getMongoose } from '@saha-textile/adapters-db-mongo';
import { vi } from 'vitest';

/**
 * Every read or update that began on a transaction's session while another of the same session was still running, as
 * "Model.operation", from now until the spies are restored. A session takes one operation at a time (MC-04): MongoDB
 * mostly takes two one after the other, so nothing fails there and only a count shows it.
 */
export function sideBySide(): string[] {
	const { Aggregate, Query } = getMongoose();
	const running = new Map<unknown, number>();
	const found: string[] = [];
	const watched = async <Answer>(session: unknown, name: string, run: () => Promise<Answer>): Promise<Answer> => {
		if (!session) return run();
		const now = running.get(session) ?? 0;
		if (now) found.push(name);
		running.set(session, now + 1);
		try {
			return await run();
		} finally {
			running.set(session, (running.get(session) as number) - 1);
		}
	};
	const query = Query.prototype.exec;
	vi.spyOn(Query.prototype, 'exec').mockImplementation(function (this: InstanceType<typeof Query>) {
		const { op, model } = this as unknown as { op: string; model: { modelName: string } };
		return watched(this.getOptions().session, `${model.modelName}.${op}`, () => query.call(this));
	});
	const aggregate = Aggregate.prototype.exec;
	vi.spyOn(Aggregate.prototype, 'exec').mockImplementation(function (this: InstanceType<typeof Aggregate>) {
		const { session } = this.options as { session?: unknown };
		return watched(session, `${this.model().modelName}.aggregate`, () => aggregate.call(this));
	});
	return found;
}
