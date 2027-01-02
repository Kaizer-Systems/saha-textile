import { crc32 } from 'node:zlib';

/** Some files in a zip as it is laid down, without packing any of them. */
function zipped(files: readonly (readonly [name: string, text: string])[]): Buffer {
	const parts: Buffer[] = [];
	const places: Buffer[] = [];
	let at = 0;
	for (const [name, text] of files) {
		const [path, body] = [Buffer.from(name), Buffer.from(text)];
		const sizes = Buffer.alloc(14);
		for (const [place, value] of [crc32(body), body.length, body.length].entries())
			sizes.writeUInt32LE(value, place * 4);
		sizes.writeUInt16LE(path.length, 12);
		// Version 2.0, no marks, not packed, no time.
		const about = Buffer.from([20, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
		const before = Buffer.concat([Buffer.from('PK\x03\x04'), about, sizes, Buffer.alloc(2), path]);
		const place = Buffer.alloc(16);
		place.writeUInt32LE(at, 12);
		places.push(Buffer.concat([Buffer.from('PK\x01\x02'), Buffer.from([20, 0]), about, sizes, place, path]));
		parts.push(before, body);
		at += before.length + body.length;
	}
	const list = Buffer.concat(places);
	const end = Buffer.alloc(18);
	end.writeUInt16LE(files.length, 4);
	end.writeUInt16LE(files.length, 6);
	end.writeUInt32LE(list.length, 8);
	end.writeUInt32LE(at, 12);
	return Buffer.concat([...parts, list, Buffer.from('PK\x05\x06'), end]);
}

const FIRST = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const SCHEMAS = 'http://schemas.openxmlformats.org';
const MAIN = `${SCHEMAS}/spreadsheetml/2006/main`;
const RELATION = `${SCHEMAS}/officeDocument/2006/relationships`;
const SHEET_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
const relations = (type: string, target: string) =>
	`${FIRST}<Relationships xmlns="${SCHEMAS}/package/2006/relationships">` +
	`<Relationship Id="rId1" Type="${RELATION}/${type}" Target="${target}"/></Relationships>`;

/**
 * An Excel workbook with one sheet, whose rows are given as the file itself writes them. So a test decides which cells are
 * left out, in which order they stand and whether they say where they belong; a package that writes workbooks would not.
 */
export const madeWorkbook = (rows: string): Buffer =>
	zipped([
		[
			'[Content_Types].xml',
			`${FIRST}<Types xmlns="${SCHEMAS}/package/2006/content-types">` +
				'<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
				`<Override PartName="/xl/workbook.xml" ContentType="${SHEET_TYPE}.sheet.main+xml"/>` +
				`<Override PartName="/xl/worksheets/sheet1.xml" ContentType="${SHEET_TYPE}.worksheet+xml"/></Types>`,
		],
		['_rels/.rels', relations('officeDocument', 'xl/workbook.xml')],
		[
			'xl/workbook.xml',
			`${FIRST}<workbook xmlns="${MAIN}" xmlns:r="${RELATION}">` +
				'<sheets><sheet name="Sheet 1" sheetId="1" r:id="rId1"/></sheets></workbook>',
		],
		['xl/_rels/workbook.xml.rels', relations('worksheet', 'worksheets/sheet1.xml')],
		['xl/worksheets/sheet1.xml', `${FIRST}<worksheet xmlns="${MAIN}"><sheetData>${rows}</sheetData></worksheet>`],
	]);

/** A cell as the sheet writes it, at its address (C2) or without one. */
export const madeCell = (address: string | null, value: string | number): string => {
	const at = address ? ` r="${address}"` : '';
	return typeof value === 'number'
		? `<c${at}><v>${value}</v></c>`
		: `<c${at} t="inlineStr"><is><t>${value}</t></is></c>`;
};
