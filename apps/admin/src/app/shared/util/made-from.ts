/** Two sets of a form's values, each built by the same function, so their fields stand in the same order. */
const same = (one: unknown, other: unknown): boolean => JSON.stringify(one) === JSON.stringify(other);

/**
 * The copy of a record that a form was made from, which its save names (`expectedUpdatedAt`): the API refuses an older one
 * (`refuseOlderCopy`), so nobody writes over what somebody else has saved meanwhile. The record is read again while the
 * form is open, after a save of another part of the page or when the window comes back to the front, and this decides what
 * that does to the form (docs/backend/adds-once.md, "A save that writes over a record"). A record that counts its saves
 * gives that number for `updatedAt`.
 */
export class MadeFrom<Values, Copy extends string | number = string> {
	private copy: { id: string; updatedAt: Copy | null; values: Values } | null = null;

	/** What the save sends. Null for a record nobody has saved yet. */
	get expectedUpdatedAt(): Copy | null {
		return this.copy?.updatedAt ?? null;
	}

	/**
	 * The values the form was last filled with. A record that says nothing of when it was saved (Gmail's settings) has no
	 * `updatedAt`: its save names these, as the form read them.
	 */
	get asRead(): Values | null {
		return this.copy?.values ?? null;
	}

	/**
	 * A copy of the record has arrived. `values` is what the form would show for it, `shown` what it shows now. True when
	 * the form is to be filled with it: it is another record, or nothing was changed since the form was last filled.
	 *
	 * Otherwise what was typed stays. The save names the new copy only when that hides nothing: the form would have been
	 * filled the same with it (another part of the record changed), or it holds what the form shows. In any other case the
	 * save names the old one, and is refused.
	 */
	fillsWith(record: { id: string; updatedAt?: Copy | null }, values: Values, shown: Values): boolean {
		const unchanged = this.copy?.id !== record.id || same(shown, this.copy.values);
		if (unchanged || same(values, this.copy?.values) || same(values, shown)) this.saved(record, values);
		return unchanged;
	}

	/**
	 * The form's own save went through, on a page that stays open: `record` is the answer, `sent` what the form showed when
	 * it was sent. The next save names this copy. What the record then reads as (an email in small letters) fills the form,
	 * unless something was typed since.
	 */
	saved(record: { id: string; updatedAt?: Copy | null }, sent: Values): void {
		this.copy = { id: record.id, updatedAt: record.updatedAt ?? null, values: sent };
	}

	/**
	 * A button of the page saved a `part` of the record itself, while the form may hold something typed. `record` is the
	 * answer and `values` what the form would show for it. The next save names this copy when nothing else of the record
	 * had changed. Otherwise somebody else saved too: it names the old one, and is refused.
	 */
	savedPart(record: { id: string; updatedAt?: Copy | null }, values: Values, part: Partial<Values>): void {
		if (same({ ...this.copy?.values, ...part }, values)) this.saved(record, values);
	}
}
