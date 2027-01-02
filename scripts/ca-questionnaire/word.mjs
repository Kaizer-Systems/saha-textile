/**
 * Builds the CA questionnaire as a Word form (owner, 30 Nov 2026: "a properly formatted document with radio options and
 * stuff to choose from, with custom answer fields in a Word document itself, so that … chosen options and stuff remain
 * as data in the Word document").
 *
 * Every answer lives in a Word content control with a tag the reader looks for, so the answers can be read back from the
 * file the CA returns:
 * - `opt|<question>|<part?><letter>`: a tick box per option;
 * - `note|<question>`: the CA's own answer or notes;
 * - `status|<question>`: Final, Provisional or Out of scope;
 * - `when|<question>`: the date of a provisional answer, or who should answer;
 * - `cell|<question>|<table>|<row>|<column>`: an empty table cell the CA fills in (B2.4);
 * - `done|all`, `done|name`, `done|date`: the closing "I have answered everything" box.
 * The controls can't be deleted (sdtLocked); their text can be changed.
 *
 * Answers given on the live questionnaire page can be filled in (developer, 23 Dec 2026: the Word download of the live
 * answers): `answers` maps a question id to `{ ticked, note, status, when, cells }`, where `ticked` holds option keys
 * (`b`, `ia`), `status` a STATUS_CHOICES value and `cells` maps `<table>|<row>|<column>` (as in the cell tags) to its
 * text. Without answers the form is the blank one, byte for byte.
 *
 * A picture is printed as wide as the text, with what it shows under it. Where its file isn't there, its words stand in
 * its place.
 */
import { wordPicture } from './pictures.mjs';
import { optionsOf, questionsOf } from './questionnaire.mjs';
import { writeZip } from './zip.mjs';

const PAGE_WIDTH = 11906;
const PAGE_HEIGHT = 16838;
const MARGIN = 1134;
const TEXT_WIDTH = PAGE_WIDTH - 2 * MARGIN;
/** Pictures are measured in EMU: 635 to a twentieth of a point. */
const EMU = 635;
const FONT = 'Calibri';
const BOX_FONT = 'MS Gothic';
const LINE = 'w:val="single" w:sz="4" w:space="0" w:color="B7C9C4"';
const TABLE_BORDERS = `<w:tblBorders><w:top ${LINE}/><w:left ${LINE}/><w:bottom ${LINE}/><w:right ${LINE}/><w:insideH ${LINE}/><w:insideV ${LINE}/></w:tblBorders>`;
export const STATUS_CHOICES = [
	{ text: 'Final', value: 'final' },
	{ text: 'Provisional', value: 'provisional' },
	{ text: 'Out of scope', value: 'out_of_scope' },
];

export function escapeXml(text) {
	return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Runs for a line of page text: **bold**, _italic_ or *italic*, `code`, and backslash escapes. */
export function runs(text, base = {}) {
	const out = [];
	const pattern = /(\*\*[^*]+\*\*|`[^`]+`|(?<![\w\\])_[^_]+_(?!\w)|(?<![\w*\\])\*[^*\s][^*]*\*(?![\w*]))/g;
	let last = 0;
	for (const match of String(text).matchAll(pattern)) {
		if (match.index > last) out.push(run(text.slice(last, match.index), base));
		const token = match[0];
		if (token.startsWith('**')) out.push(run(token.slice(2, -2), { ...base, bold: true }));
		else if (token.startsWith('`')) out.push(run(token.slice(1, -1), { ...base, code: true }));
		else out.push(run(token.slice(1, -1), { ...base, italic: true }));
		last = match.index + token.length;
	}
	if (last < text.length) out.push(run(text.slice(last), base));
	return out.join('');
}

function run(text, { bold, italic, code, size, colour, style } = {}) {
	const clean = text.replace(/\\([_*`\\[\]])/g, '$1');
	if (!clean) return '';
	const props = [
		style ? `<w:rStyle w:val="${style}"/>` : '',
		code ? `<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/>` : '',
		bold ? '<w:b/>' : '',
		italic ? '<w:i/>' : '',
		colour ? `<w:color w:val="${colour}"/>` : '',
		size ? `<w:sz w:val="${size}"/><w:szCs w:val="${size}"/>` : '',
	].join('');
	return `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ''}<w:t xml:space="preserve">${escapeXml(clean)}</w:t></w:r>`;
}

function paragraph(content, { style, indent, hanging, before, after, keepNext, shade, border, numbering } = {}) {
	const props = [
		style ? `<w:pStyle w:val="${style}"/>` : '',
		keepNext ? '<w:keepNext/>' : '',
		numbering ? `<w:numPr><w:ilvl w:val="${numbering.level}"/><w:numId w:val="${numbering.id}"/></w:numPr>` : '',
		border
			? '<w:pBdr><w:top w:val="single" w:sz="4" w:space="4" w:color="B7C9C4"/><w:left w:val="single" w:sz="4" w:space="4" w:color="B7C9C4"/><w:bottom w:val="single" w:sz="4" w:space="4" w:color="B7C9C4"/><w:right w:val="single" w:sz="4" w:space="4" w:color="B7C9C4"/></w:pBdr>'
			: '',
		shade ? `<w:shd w:val="clear" w:color="auto" w:fill="${shade}"/>` : '',
		before !== undefined || after !== undefined
			? `<w:spacing w:before="${before ?? 0}" w:after="${after ?? 0}"/>`
			: '',
		indent !== undefined ? `<w:ind w:left="${indent}"${hanging ? ` w:hanging="${hanging}"` : ''}/>` : '',
	].join('');
	return `<w:p>${props ? `<w:pPr>${props}</w:pPr>` : ''}${content}</w:p>`;
}

/** Hands out the unique numeric ids Word wants on content controls. */
class Ids {
	next = 1000;
	take() {
		return this.next++;
	}
}

function lock() {
	return '<w:lock w:val="sdtLocked"/>';
}

function checkbox(ids, tag, alias, checked = false) {
	return (
		`<w:sdt><w:sdtPr><w:alias w:val="${escapeXml(alias)}"/><w:tag w:val="${escapeXml(tag)}"/><w:id w:val="${ids.take()}"/>${lock()}` +
		`<w14:checkbox><w14:checked w14:val="${checked ? 1 : 0}"/><w14:checkedState w14:val="2612" w14:font="${BOX_FONT}"/>` +
		`<w14:uncheckedState w14:val="2610" w14:font="${BOX_FONT}"/></w14:checkbox></w:sdtPr>` +
		`<w:sdtContent><w:r><w:rPr><w:rFonts w:ascii="${BOX_FONT}" w:eastAsia="${BOX_FONT}" w:hAnsi="${BOX_FONT}" w:hint="eastAsia"/><w:sz w:val="26"/><w:szCs w:val="26"/></w:rPr><w:t>${checked ? '☒' : '☐'}</w:t></w:r></w:sdtContent></w:sdt>`
	);
}

/**
 * A person's own text as Word runs: kept as typed (no page marks are read in it), with characters XML cannot hold left
 * out, and its lines broken where they broke (or joined by a space in a one-line field).
 */
function valueRuns(text, multiLine) {
	const lines = String(text)
		.replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '')
		.split(/\r\n|\r|\n/);
	const shown = multiLine ? lines : [lines.join(' ')];
	return shown
		.map((line) => `<w:r><w:t xml:space="preserve">${escapeXml(line)}</w:t></w:r>`)
		.join('<w:r><w:br/></w:r>');
}

function textField(ids, tag, alias, hint, { multiLine = false, value = '' } = {}) {
	const filled = typeof value === 'string' && value !== '';
	return (
		`<w:sdt><w:sdtPr><w:alias w:val="${escapeXml(alias)}"/><w:tag w:val="${escapeXml(tag)}"/><w:id w:val="${ids.take()}"/>${lock()}` +
		`${filled ? '' : '<w:showingPlcHdr/>'}<w:text${multiLine ? ' w:multiLine="1"' : ''}/></w:sdtPr>` +
		`<w:sdtContent>${filled ? valueRuns(value, multiLine) : run(hint, { style: 'PlaceholderText' })}</w:sdtContent></w:sdt>`
	);
}

function dropdown(ids, tag, alias, choices, value) {
	const chosen = choices.find((choice) => choice.value === value);
	const items = [
		`<w:listItem w:displayText="Choose one" w:value=""/>`,
		...choices.map((choice) => `<w:listItem w:displayText="${escapeXml(choice.text)}" w:value="${choice.value}"/>`),
	].join('');
	return (
		`<w:sdt><w:sdtPr><w:alias w:val="${escapeXml(alias)}"/><w:tag w:val="${escapeXml(tag)}"/><w:id w:val="${ids.take()}"/>${lock()}` +
		`${chosen ? '' : '<w:showingPlcHdr/>'}<w:dropDownList w:lastValue="${chosen ? chosen.value : ''}">${items}</w:dropDownList></w:sdtPr>` +
		`<w:sdtContent>${chosen ? run(chosen.text) : run('Choose one', { style: 'PlaceholderText' })}</w:sdtContent></w:sdt>`
	);
}

/** Word numbering: one bullet list, and a fresh numbered list (restarting at its first number) each time one is asked. */
class Numbering {
	lists = [];
	bullet() {
		return 1;
	}
	numbered(start) {
		this.lists.push(start);
		return this.lists.length + 1;
	}
	xml() {
		const level = (ilvl, format, text, left) =>
			`<w:lvl w:ilvl="${ilvl}"><w:start w:val="1"/><w:numFmt w:val="${format}"/><w:lvlText w:val="${text}"/><w:lvlJc w:val="left"/>` +
			`<w:pPr><w:ind w:left="${left}" w:hanging="284"/></w:pPr>${format === 'bullet' ? `<w:rPr><w:rFonts w:ascii="Symbol" w:hAnsi="Symbol" w:hint="default"/></w:rPr>` : ''}</w:lvl>`;
		const bullets =
			'<w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/>' +
			level(0, 'bullet', '', 567) +
			level(1, 'bullet', 'o', 1134).replace('Symbol', 'Courier New').replace('Symbol', 'Courier New') +
			'</w:abstractNum>';
		const decimals = this.lists
			.map(
				(start, index) =>
					`<w:abstractNum w:abstractNumId="${index + 1}"><w:multiLevelType w:val="hybridMultilevel"/>` +
					level(0, 'decimal', '%1.', 567).replace('<w:start w:val="1"/>', `<w:start w:val="${start}"/>`) +
					level(1, 'lowerLetter', '%2.', 1134) +
					'</w:abstractNum>',
			)
			.join('');
		const nums = [
			'<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>',
			...this.lists.map(
				(_, index) => `<w:num w:numId="${index + 2}"><w:abstractNumId w:val="${index + 1}"/></w:num>`,
			),
		].join('');
		return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${bullets}${decimals}${nums}</w:numbering>`;
	}
}

function tableXml(block, ids, question, tableIndex, answer) {
	const columns = block.head.length;
	const weights = block.head.map((head, column) => {
		const cells = [head, ...block.rows.map((row) => row[column] ?? '')];
		const toFill = question && cells.slice(1).some((cell) => !cell);
		return Math.max(toFill ? 14 : 8, ...cells.map((cell) => Math.min(cell.length, 60)));
	});
	const total = weights.reduce((sum, weight) => sum + weight, 0);
	const widths = weights.map((weight) => Math.floor((TEXT_WIDTH * weight) / total));
	widths[columns - 1] += TEXT_WIDTH - widths.reduce((sum, width) => sum + width, 0);
	const cell = (content, width, head) =>
		`<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>${head ? '<w:shd w:val="clear" w:color="auto" w:fill="E3EEEB"/>' : ''}</w:tcPr>${content}</w:tc>`;
	const headRow = `<w:tr><w:trPr><w:tblHeader/></w:trPr>${block.head
		.map((head, column) =>
			cell(paragraph(runs(head, { bold: true }), { style: 'TableText' }), widths[column], true),
		)
		.join('')}</w:tr>`;
	const bodyRows = block.rows
		.map(
			(row, rowIndex) =>
				`<w:tr>${block.head
					.map((head, column) => {
						const text = row[column] ?? '';
						const filled =
							!text && question
								? textField(
										ids,
										`cell|${question.id}|${tableIndex}|${rowIndex + 1}|${column + 1}`,
										`${question.id}: ${row[0] || 'row ' + (rowIndex + 1)}, ${head}`,
										'…',
										{ value: answer?.cells?.[`${tableIndex}|${rowIndex + 1}|${column + 1}`] },
									)
								: runs(text);
						return cell(paragraph(filled, { style: 'TableText' }), widths[column], false);
					})
					.join('')}</w:tr>`,
		)
		.join('');
	return (
		`<w:tbl><w:tblPr><w:tblStyle w:val="QuestionTable"/><w:tblW w:w="${TEXT_WIDTH}" w:type="dxa"/>${TABLE_BORDERS}<w:tblLayout w:type="fixed"/>` +
		'<w:tblCellMar><w:top w:w="40" w:type="dxa"/><w:left w:w="80" w:type="dxa"/><w:bottom w:w="40" w:type="dxa"/><w:right w:w="80" w:type="dxa"/></w:tblCellMar></w:tblPr>' +
		`<w:tblGrid>${widths.map((width) => `<w:gridCol w:w="${width}"/>`).join('')}</w:tblGrid>${headRow}${bodyRows}</w:tbl>` +
		paragraph('', { after: 60 })
	);
}

function listXml(block, numbering, ids, question, answer) {
	let numberedId = null;
	return block.items
		.map((item) => {
			if (item.option && question) {
				const label = `${item.part ? `(${item.part}) ` : ''}(${item.option})`;
				const custom = /^\*\*\([a-z]\) Custom\b/.test(item.text) ? '|custom' : '';
				const key = `${item.part ?? ''}${item.option}`;
				const tag = `opt|${question.id}|${key}${custom}`;
				const ticked = answer?.ticked?.includes(key) === true;
				return paragraph(
					`${checkbox(ids, tag, `${question.id} ${label}`, ticked)}${run('  ')}${runs(item.text)}`,
					{ style: 'Option' },
				);
			}
			if (item.ordered && item.level === 0) numberedId ??= numbering.numbered(item.start);
			const id = item.ordered ? (numberedId ?? numbering.numbered(item.start)) : numbering.bullet();
			return paragraph(runs(item.text), { style: 'ListText', numbering: { id, level: item.level } });
		})
		.join('');
}

/** A picture as wide as the text, and the line of what it shows; its file goes into `context.pictures`. */
function pictureXml(block, context) {
	const file = context.picture(block.src);
	const line = paragraph(runs(block.text), { style: 'BodyText' });
	if (!file) return paragraph(run(`Picture: ${block.alt}`, { italic: true }), { style: 'BodyText' }) + line;
	const number = context.pictures.push(file.data);
	const width = TEXT_WIDTH * EMU;
	const size = `cx="${width}" cy="${Math.round((width * file.height) / file.width)}"`;
	const named = `id="${number}" name="Picture ${number}" descr="${escapeXml(block.alt)}"`;
	const drawing =
		'<w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" distT="0" distB="0" distL="0" distR="0">' +
		`<wp:extent ${size}/><wp:docPr ${named}/>` +
		'<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
		`<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr ${named}/><pic:cNvPicPr/></pic:nvPicPr>` +
		`<pic:blipFill><a:blip r:embed="rIdPicture${number}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
		`<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext ${size}/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>` +
		'</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>';
	return paragraph(drawing, { before: 80, after: 40, keepNext: true }) + line;
}

function blockXml(block, context) {
	if (block.kind === 'picture') return pictureXml(block, context);
	if (block.kind === 'paragraph') {
		const part = /^\(([ivx]+)\)\s+(.*)$/.exec(block.text);
		if (part && context.question)
			return paragraph(runs(`**(${part[1]})** ${part[2]}`), { style: 'PartTitle', keepNext: true });
		return paragraph(runs(block.text), { style: 'BodyText' });
	}
	if (block.kind === 'table') return tableXml(block, context.ids, context.question, context.tables++, context.answer);
	return listXml(block, context.numbering, context.ids, context.question, context.answer);
}

function answerBox(question, ids, answer) {
	const hasOptions = optionsOf(question).length > 0;
	const prompt = hasOptions ? 'Your own answer, or notes on the option you ticked:' : 'Your answer:';
	return (
		paragraph(run(prompt, { bold: true, size: 18, colour: '0E6B5C' }), { style: 'AnswerLabel', keepNext: true }) +
		paragraph(
			textField(ids, `note|${question.id}`, `${question.id} answer`, 'Click here to write, or leave empty.', {
				multiLine: true,
				value: answer?.note,
			}),
			{
				style: 'AnswerBox',
				border: true,
				shade: 'F7FAF9',
			},
		) +
		paragraph(
			run('Status: ', { bold: true, size: 18 }) +
				dropdown(ids, `status|${question.id}`, `${question.id} status`, STATUS_CHOICES, answer?.status) +
				run('     Date if provisional, or who should answer: ', { bold: true, size: 18 }) +
				textField(ids, `when|${question.id}`, `${question.id} date or who`, 'Click to write', {
					value: answer?.when,
				}),
			{ style: 'StatusLine' },
		)
	);
}

function questionXml(question, context) {
	context.question = question;
	context.answer = context.answers?.[question.id] ?? null;
	context.tables = 1;
	const body = question.blocks.map((block) => blockXml(block, context)).join('');
	const box = answerBox(question, context.ids, context.answer);
	context.question = null;
	context.answer = null;
	return (
		paragraph(runs(question.id), { style: 'Heading3', keepNext: true }) +
		paragraph(runs(question.text), { style: 'QuestionText' }) +
		body +
		box
	);
}

const HOW_TO_ANSWER = [
	'**How to fill this in.** Open it in Microsoft Word on a computer (Windows or Mac). Google Docs and Apple Pages drop the tick boxes.',
	'For each question, tick the box of the option you choose. The option marked **(Recommended)** is our preference; it is not binding on you. If none fits, tick **Custom** and write your answer in the box under the question. You can also write notes there on any option.',
	"Some options say **the owner's choice** or **how our system works today**. They show what the owner has already chosen or what our system already does. You can still tick a different option if the law or your advice says otherwise, and we will change it.",
	'Set **Status** to Final, Provisional or Out of scope. For Provisional, write the date you expect to confirm it; for Out of scope, write who should answer.',
	'Where a question says "Please also say…", write that part in the same box. Tables with empty cells (for example B2.4) can be filled in directly.',
	'Use **View › Navigation Pane** to jump between sections. When you have answered everything, tick the box at the end, save the file and send it back to the owner.',
];

/**
 * The document, its numbering and its pictures' files; `answers` (optional, by question id) fills the form in, and
 * `picture` finds a picture's file.
 */
export function documentXml(questionnaire, title, answers = null, picture = wordPicture) {
	const ids = new Ids();
	const numbering = new Numbering();
	const pictures = [];
	const context = { ids, numbering, question: null, answer: null, answers, tables: 1, picture, pictures };
	const parts = [];
	parts.push(paragraph(runs(title), { style: 'Title' }));
	for (const block of questionnaire.intro) {
		if (/^\*\*How to answer\.\*\*/.test(block.text ?? '')) {
			for (const line of HOW_TO_ANSWER)
				parts.push(paragraph(runs(line), { style: 'IntroText', shade: 'EEF6F4' }));
			continue;
		}
		parts.push(blockXml(block, context));
	}
	for (const section of questionnaire.sections) {
		parts.push(paragraph(runs(section.title), { style: 'Heading1', keepNext: true }));
		for (const item of section.items) {
			if (item.kind === 'subsection')
				parts.push(paragraph(runs(item.title), { style: 'Heading2', keepNext: true }));
			else if (item.kind === 'question') parts.push(questionXml(item, context));
			else parts.push(blockXml(item, context));
		}
	}
	parts.push(paragraph(runs('Finished'), { style: 'Heading1', keepNext: true }));
	parts.push(
		paragraph(
			`${checkbox(ids, 'done|all', 'Answered everything')}${run('  ')}${runs('**I have answered every question I can, and this file is ready to send back.**')}`,
			{ style: 'Option' },
		),
	);
	parts.push(
		paragraph(run('Name: ', { bold: true }) + textField(ids, 'done|name', 'Name', 'Click to write'), {
			style: 'StatusLine',
		}),
	);
	parts.push(
		paragraph(run('Date: ', { bold: true }) + textField(ids, 'done|date', 'Date', 'Click to write'), {
			style: 'StatusLine',
		}),
	);
	const sect =
		`<w:sectPr><w:footerReference w:type="default" r:id="rIdFooter"/><w:pgSz w:w="${PAGE_WIDTH}" w:h="${PAGE_HEIGHT}"/>` +
		`<w:pgMar w:top="${MARGIN}" w:right="${MARGIN}" w:bottom="${MARGIN}" w:left="${MARGIN}" w:header="567" w:footer="567" w:gutter="0"/></w:sectPr>`;
	const xml =
		'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
		'<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
		'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
		'xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml" ' +
		'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" mc:Ignorable="w14">' +
		`<w:body>${parts.join('')}${sect}</w:body></w:document>`;
	return { xml, numbering: numbering.xml(), pictures };
}

function stylesXml() {
	const para = (
		id,
		name,
		{
			size = 21,
			bold,
			colour,
			before = 0,
			after = 80,
			indent,
			hanging,
			keepNext,
			basedOn = 'Normal',
			outline,
		} = {},
	) =>
		`<w:style w:type="paragraph" w:styleId="${id}"${id === 'Normal' ? ' w:default="1"' : ''}><w:name w:val="${name}"/>` +
		`${id === 'Normal' ? '' : `<w:basedOn w:val="${basedOn}"/>`}<w:qFormat/><w:pPr>${keepNext ? '<w:keepNext/>' : ''}` +
		`<w:spacing w:before="${before}" w:after="${after}" w:line="264" w:lineRule="auto"/>` +
		`${indent !== undefined ? `<w:ind w:left="${indent}"${hanging ? ` w:hanging="${hanging}"` : ''}/>` : ''}` +
		`${outline !== undefined ? `<w:outlineLvl w:val="${outline}"/>` : ''}</w:pPr>` +
		`<w:rPr><w:rFonts w:ascii="${FONT}" w:hAnsi="${FONT}" w:eastAsia="${FONT}" w:cs="${FONT}"/>${bold ? '<w:b/>' : ''}` +
		`${colour ? `<w:color w:val="${colour}"/>` : ''}<w:sz w:val="${size}"/><w:szCs w:val="${size}"/></w:rPr></w:style>`;
	return (
		'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
		'<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
		`<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="${FONT}" w:hAnsi="${FONT}" w:eastAsia="${FONT}" w:cs="${FONT}"/>` +
		'<w:sz w:val="21"/><w:szCs w:val="21"/><w:lang w:val="en-IN"/></w:rPr></w:rPrDefault><w:pPrDefault/></w:docDefaults>' +
		para('Normal', 'Normal') +
		para('Title', 'Title', { size: 36, bold: true, colour: '0E6B5C', after: 200 }) +
		para('Heading1', 'heading 1', {
			size: 30,
			bold: true,
			colour: '0E6B5C',
			before: 360,
			after: 120,
			keepNext: true,
			outline: 0,
		}) +
		para('Heading2', 'heading 2', {
			size: 25,
			bold: true,
			colour: '18242A',
			before: 240,
			after: 80,
			keepNext: true,
			outline: 1,
		}) +
		para('Heading3', 'heading 3', {
			size: 22,
			bold: true,
			colour: '0E6B5C',
			before: 280,
			after: 40,
			keepNext: true,
			outline: 2,
		}) +
		para('QuestionText', 'Question text', { size: 21, bold: true, after: 100 }) +
		para('BodyText', 'Context text', { after: 100 }) +
		para('IntroText', 'Introduction', { after: 80 }) +
		para('PartTitle', 'Question part', { bold: true, before: 120, after: 60, keepNext: true }) +
		para('ListText', 'List text', { after: 40 }) +
		para('Option', 'Option', { indent: 567, hanging: 397, before: 40, after: 60 }) +
		para('TableText', 'Table text', { size: 18, after: 0 }) +
		para('AnswerLabel', 'Answer label', { before: 140, after: 40, keepNext: true }) +
		para('AnswerBox', 'Answer box', { after: 60 }) +
		para('StatusLine', 'Status line', { size: 18, after: 120 }) +
		'<w:style w:type="character" w:styleId="PlaceholderText"><w:name w:val="Placeholder Text"/><w:uiPriority w:val="99"/>' +
		'<w:rPr><w:color w:val="808080"/></w:rPr></w:style>' +
		'<w:style w:type="table" w:styleId="QuestionTable"><w:name w:val="Question table"/><w:tblPr>' +
		'<w:tblBorders><w:top w:val="single" w:sz="4" w:space="0" w:color="B7C9C4"/><w:left w:val="single" w:sz="4" w:space="0" w:color="B7C9C4"/>' +
		'<w:bottom w:val="single" w:sz="4" w:space="0" w:color="B7C9C4"/><w:right w:val="single" w:sz="4" w:space="0" w:color="B7C9C4"/>' +
		'<w:insideH w:val="single" w:sz="4" w:space="0" w:color="B7C9C4"/><w:insideV w:val="single" w:sz="4" w:space="0" w:color="B7C9C4"/></w:tblBorders>' +
		'<w:tblCellMar><w:top w:w="40" w:type="dxa"/><w:left w:w="80" w:type="dxa"/><w:bottom w:w="40" w:type="dxa"/><w:right w:w="80" w:type="dxa"/></w:tblCellMar>' +
		'</w:tblPr></w:style></w:styles>'
	);
}

function footerXml(title) {
	const field = (code) =>
		`<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> ${code} </w:instrText></w:r>` +
		`<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>`;
	return (
		'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
		'<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
		`<w:p><w:pPr><w:jc w:val="center"/></w:pPr>${run(`${title} · page `, { size: 16, colour: '5B6B72' })}${field('PAGE')}` +
		`${run(' of ', { size: 16, colour: '5B6B72' })}${field('NUMPAGES')}</w:p></w:ftr>`
	);
}

/** The Word file, as bytes. `title` heads the document and its footer; `answers` (optional) fills the form in. */
export function buildWord(questionnaire, { title, answers = null }) {
	const { xml, numbering, pictures } = documentXml(questionnaire, title, answers);
	const names = pictures.map((_, index) => `media/picture${index + 1}.png`);
	const contentTypes =
		'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
		'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
		'<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
		'<Default Extension="xml" ContentType="application/xml"/>' +
		(names.length ? '<Default Extension="png" ContentType="image/png"/>' : '') +
		'<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
		'<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
		'<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>' +
		'<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>' +
		'<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>' +
		'<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>' +
		'</Types>';
	const rootRels =
		'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
		'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
		'<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
		'<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>' +
		'</Relationships>';
	const documentRels =
		'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
		'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
		'<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
		'<Relationship Id="rIdNumbering" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>' +
		'<Relationship Id="rIdSettings" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>' +
		'<Relationship Id="rIdFooter" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>' +
		names
			.map(
				(name, index) =>
					`<Relationship Id="rIdPicture${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="${name}"/>`,
			)
			.join('') +
		'</Relationships>';
	const settings =
		'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
		'<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
		'<w:defaultTabStop w:val="567"/><w:characterSpacingControl w:val="doNotCompress"/><w:compat>' +
		'<w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>';
	const core =
		'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
		'<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" ' +
		'xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" ' +
		'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
		`<dc:title>${escapeXml(title)}</dc:title><dc:creator>Saha Textile</dc:creator></cp:coreProperties>`;
	return writeZip([
		{ name: '[Content_Types].xml', data: contentTypes },
		{ name: '_rels/.rels', data: rootRels },
		{ name: 'word/document.xml', data: xml },
		{ name: 'word/_rels/document.xml.rels', data: documentRels },
		{ name: 'word/styles.xml', data: stylesXml() },
		{ name: 'word/numbering.xml', data: numbering },
		{ name: 'word/settings.xml', data: settings },
		{ name: 'word/footer1.xml', data: footerXml(title) },
		{ name: 'docProps/core.xml', data: core },
		...names.map((name, index) => ({ name: `word/${name}`, data: pictures[index] })),
	]);
}

/** How many answer controls the form has, for the build report. */
export function controlCount(questionnaire) {
	const questions = questionsOf(questionnaire);
	return {
		questions: questions.length,
		options: questions.reduce((sum, question) => sum + optionsOf(question).length, 0),
	};
}
