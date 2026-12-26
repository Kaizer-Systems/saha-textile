/**
 * What a failed test run says went wrong: every failed test by name, each with the first error under it, and up to
 * twelve other errors. A list cut short by its length hid the rest of the red tests until the next run (26 Dec 2026).
 * The app's own log lines ([Nest] …: Error: …) are what tests provoke, never why the run failed.
 */
export function failures(output) {
	const told = new Set();
	let others = 0;
	let named = false;
	for (const line of output.split('\n')) {
		if (line.includes('[Nest]')) continue;
		if (line.includes('FAIL')) {
			told.add(line);
			named = true;
		} else if (line.includes('Error:') && (named || others < 12)) {
			if (!named) others += 1;
			told.add(line);
			named = false;
		}
	}
	return [...told].join('\n');
}
