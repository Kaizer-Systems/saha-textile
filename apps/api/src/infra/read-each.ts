/**
 * Reads something for each row: side by side, or one after the other inside a step (`inStep`), whose session takes one
 * operation at a time (MC-04).
 */
export async function readEach<Row, Found>(
	rows: readonly Row[],
	read: (row: Row) => Promise<Found>,
	inStep: boolean,
): Promise<Found[]> {
	if (!inStep) return Promise.all(rows.map(read));
	const found: Found[] = [];
	for (const row of rows) found.push(await read(row));
	return found;
}
