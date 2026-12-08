import ExcelJS from 'exceljs';

/**
 * Brief 26 B1: a biometric machine's report as rows of cells: an Excel workbook's first sheet, or a CSV. A cell keeps
 * Excel's own value (a date or a time stays a Date); a formula gives its result and rich text its words.
 */
export async function readReport(fileName: string, base64: string): Promise<unknown[][] | 'biometric_file_kind'> {
	const buffer = Buffer.from(base64, 'base64');
	if (/\.(csv|txt)$/i.test(fileName)) return csvRows(buffer.toString('utf8'));
	if (!/\.xlsx$/i.test(fileName)) return 'biometric_file_kind';
	const book = new ExcelJS.Workbook();
	try {
		await book.xlsx.load(buffer as unknown as ArrayBuffer);
	} catch {
		return 'biometric_file_kind';
	}
	const [sheet] = book.worksheets;
	const rows: unknown[][] = [];
	sheet?.eachRow({ includeEmpty: false }, (row) => {
		// Every cell up to the row's last, a blank one as '' (row.values leaves holes that map skips; brief 26 B1).
		rows.push(Array.from({ length: row.cellCount }, (_, i) => cellValue(row.getCell(i + 1).value)));
	});
	return rows;
}

/** An Excel cell's value as the report shows it. */
export function cellValue(value: unknown): unknown {
	if (value === null || value === undefined || value instanceof Date || typeof value !== 'object') return value ?? '';
	if ('result' in value) return cellValue((value as { result: unknown }).result);
	if ('richText' in value)
		return ((value as { richText: { text: string }[] }).richText ?? []).map((part) => part.text).join('');
	if ('text' in value) return (value as { text: unknown }).text;
	return '';
}

/** A CSV's rows: commas, quoted cells with "" for a quote, and lines ended by \n or \r\n. */
export function csvRows(text: string): string[][] {
	const rows: string[][] = [];
	let row: string[] = [];
	let cell = '';
	let quoted = false;
	for (let i = 0; i < text.length; i += 1) {
		const ch = text[i];
		if (quoted) {
			if (ch === '"' && text[i + 1] === '"') {
				cell += '"';
				i += 1;
			} else if (ch === '"') quoted = false;
			else cell += ch;
		} else if (ch === '"') quoted = true;
		else if (ch === ',') {
			row.push(cell);
			cell = '';
		} else if (ch === '\n') {
			rows.push([...row, cell.replace(/\r$/, '')]);
			row = [];
			cell = '';
		} else cell += ch;
	}
	if (cell || row.length) rows.push([...row, cell.replace(/\r$/, '')]);
	return rows.filter((r) => r.some((c) => c.trim()));
}
