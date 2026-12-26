/** How long a press waits between two looks, and how many it takes: 20 seconds in all, past a gateway's own 15. */
const LOOK_AGAIN_MS = 250;
const LOOKS = 80;

/**
 * Another press of the same Pay, on this API copy or another, is doing the work: looks at what it has saved until
 * `look` has an answer. Null when it still has none after 20 seconds.
 */
export async function lookAgain<T>(look: () => Promise<T | null>): Promise<T | null> {
	for (let looks = 0; looks < LOOKS; looks += 1) {
		const seen = await look();
		if (seen !== null) return seen;
		await new Promise((resolve) => setTimeout(resolve, LOOK_AGAIN_MS));
	}
	return null;
}
