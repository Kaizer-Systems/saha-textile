/**
 * The once-only keys of an app's open forms (IETF draft "The Idempotency-Key HTTP Header Field").
 *
 * Whoever presses Save twice, or again after the answer got lost on the way, wants one record. So every try of one form
 * carries the same key, and the API keeps the key with the record it adds. This class decides which request carries which
 * key; each app's interceptor asks it for every POST, so no form has a line for it and none can forget it.
 *
 * A form is the page, until the person goes to another one, or a popup, until it closes. A popup over a form leaves the
 * form's key alone.
 */

/** Header the API reads the key from. Must match `ONCE_KEY_HEADER` in the contracts. */
export const ONCE_KEY_HEADER_NAME = 'idempotency-key';

/**
 * How long the same contents, sent again after an answer "done", still are the same press. Save pressed twice in a row is
 * the commonest case, and with a fast answer the second press comes after it. Later, the same contents are meant: a
 * second petty expense of the same amount, the same comment once more.
 */
const SAME_PRESS_MS = 3_000;

/** One POST, as its key depends on it. */
export interface OnceSave {
	/** The whole address, its query included. */
	readonly address: string;
	/** What is sent, as text; null for contents that can't be compared (a file): never "the same again". */
	readonly contents: string | null;
	/** What the page calls this item, when it saves a list one by one to one address: each item has a key of its own. */
	readonly item?: string;
	/**
	 * One step of a save that goes on after it (a new customer, then the addresses typed with it). Pressing Save again
	 * after a later step failed begins at the first one, so its key stays the same until the form is closed.
	 */
	readonly step?: boolean;
}

/** The key one try carries, and what its answer means for the next one. */
export interface OnceTry {
	/** The header's value: the key in double quotes, a string of the header standard (RFC 9651). */
	readonly header: string;
	/** The API answered "done": the next save is a new one. A refusal, or no answer, leaves the key as it is. */
	done(): void;
}

interface Slot {
	readonly key: string;
	doneAt: number | null;
	doneWith: string | null;
}

type Form = Map<string, Slot>;

export class OnceKeys {
	private page: Form = new Map();
	/** The open popups, the topmost last. */
	private popups: Array<{ readonly popup: object; readonly form: Form }> = [];

	constructor(
		private readonly makeKey: () => string,
		private readonly now: () => number = () => Date.now(),
	) {}

	/** The person went to another page: its forms are opened anew. */
	pageChanged(): void {
		this.page = new Map();
	}

	/** The popups open now, the topmost last. One that closed takes its keys with it. */
	popupsOpen(open: readonly object[]): void {
		const known = this.popups;
		this.popups = open.map((popup) => known.find((entry) => entry.popup === popup) ?? { popup, form: new Map() });
	}

	/** The key a POST of the form in front carries. */
	take(save: OnceSave): OnceTry {
		const form = this.popups.at(-1)?.form ?? this.page;
		const name = JSON.stringify([save.address, save.item ?? null]);
		const last = form.get(name);
		const slot = last && this.goesOn(last, save) ? last : this.open(form, name);
		return {
			header: `"${slot.key}"`,
			done: () => {
				if (save.step) return;
				slot.doneAt = this.now();
				slot.doneWith = save.contents;
			},
		};
	}

	private goesOn(slot: Slot, save: OnceSave): boolean {
		if (slot.doneAt === null) return true;
		return save.contents !== null && save.contents === slot.doneWith && this.now() - slot.doneAt < SAME_PRESS_MS;
	}

	private open(form: Form, name: string): Slot {
		const slot: Slot = { key: this.makeKey(), doneAt: null, doneWith: null };
		form.set(name, slot);
		return slot;
	}
}
