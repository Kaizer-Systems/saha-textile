/** How many rows are read at a time: the most any list hands over in one page. */
const ROWS = 200;

/**
 * Every row of a list that is handed over a page at a time, each once, in the list's own order. For a read that needs
 * them all (a record's whole trail, the work that waits, what a form chooses from): the first page alone leaves the rest
 * out without a word. A page that brings nothing new ends it, so it always ends.
 */
export async function everyPage<Row extends { id: string }>(
	read: (page: { page: number; pageSize: number }) => Promise<{ items: readonly Row[]; total: number }>,
): Promise<Row[]> {
	const met = new Map<string, Row>();
	for (let page = 1; ; page += 1) {
		const { items, total } = await read({ page, pageSize: ROWS });
		const known = met.size;
		for (const row of items) if (!met.has(row.id)) met.set(row.id, row);
		if (page * ROWS >= total || met.size === known) return [...met.values()];
	}
}
