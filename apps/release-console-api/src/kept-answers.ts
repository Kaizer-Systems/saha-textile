/**
 * Answers kept in memory for a while, so a screen need not ask for them again. Every new one lets go of those past their
 * time and, beyond `most`, of the oldest: what is kept never grows with the number of looks.
 */
export class KeptAnswers<T> {
	private readonly kept = new Map<string, { at: number; answer: T }>();

	/** `ms`: how long an answer is good for; without it, for as long as there is room. */
	constructor(
		private readonly most: number,
		private readonly ms = Number.POSITIVE_INFINITY,
	) {}

	get size(): number {
		return this.kept.size;
	}

	/** The answer kept under this name, if it is younger than `ms`. */
	get(name: string, ms = this.ms): T | undefined {
		const hit = this.kept.get(name);
		return hit && Date.now() - hit.at < ms ? hit.answer : undefined;
	}

	set(name: string, answer: T): void {
		const at = Date.now();
		// Put in last, also when it replaces one: the map then stays in the order of age.
		this.kept.delete(name);
		this.kept.set(name, { at, answer });
		for (const [oldest, held] of this.kept) {
			if (at - held.at < this.ms && this.kept.size <= this.most) return;
			this.kept.delete(oldest);
		}
	}

	/** Lets go of this answer, unless another has taken its place. */
	drop(name: string, answer: T): void {
		if (this.kept.get(name)?.answer === answer) this.kept.delete(name);
	}

	/** Lets go of every answer whose name begins with this; without it, of all. */
	forget(beginning = ''): void {
		for (const name of this.kept.keys()) if (name.startsWith(beginning)) this.kept.delete(name);
	}
}
