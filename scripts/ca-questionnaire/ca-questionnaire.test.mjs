import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { deflateRawSync } from 'node:zlib';

import { controlsOf, problemsOf as answerProblems, readAnswers, report } from './answers.mjs';
import { DEFAULT_SOURCE, main as buildMain, TITLE } from './build-word.mjs';
import { STATIC, pictureFiles, wordPicture } from './pictures.mjs';
import {
	blocks,
	optionsOf,
	picturesOf,
	problemsOf,
	questionsOf,
	readQuestionnaire,
	visibleText,
} from './questionnaire.mjs';
import { main as readMain } from './read-answers.mjs';
import { buildWord, controlCount, documentXml, escapeXml, runs } from './word.mjs';
import { readZip, writeZip } from './zip.mjs';

/** A small page with every kind of block the real one uses. */
const SAMPLE = `---
title: 'Sample'
audience: [agent]
---

**For:** CA · **From:** Saha Textile

**How to answer.** Tick one.

---

## A. First

### A1. Coins

Coins never expire.

**A1.1** When a customer spends coins, how is that _treated_?

- **(a) A discount.** For: less tax.
- **(b) A payment (Recommended).** For: same as gift cards
  under Circular 243.
- **(c) Custom.**
- Please also say when.

**A2.9, question 5** **Set-off.**

The situation:

1. Some buyers pay on account.
2. The same buyer may pay by PayPal.
   - A rupee refund can be set off.

What we need to know:

5. May a refund be set off?
6. Must anything be reported?

- **(a) Allowed (Recommended).**
- **(e) Custom.**

{/* Hidden note, not for the CA. */}

## B. Second

**B2.4** HSN for each category.

| Category | HSN | Notes |
| --- | --- | --- |
| Saree — silk | | |
| Fabric | 5007 | \`code\` |

- **(a) You fill in the table (Recommended).**
- **(b) Custom.**

**B4.3** Two points:

(i) RBI authorisation.

- **(a) Not needed (Recommended).**
- **(b) Needed.**

(ii) How long a card stays valid.

- **(a) 24 months (Recommended).**
- **(b) Custom.**

**D1.1–D1.2** A coupon & a <tag>:

- **(a) Shared by value.**
`;

describe('reading the questionnaire page', () => {
	it('drops the page header and hidden notes', () => {
		const text = visibleText(SAMPLE);
		assert.ok(!text.includes('audience'));
		assert.ok(!text.includes('Hidden note'));
	});

	it('splits a page into blocks, joining wrapped list lines', () => {
		const list = blocks('- one\n  two\n- three').at(0);
		assert.deepEqual(
			list.items.map((item) => item.text),
			['one two', 'three'],
		);
		assert.deepEqual(
			blocks('---\n\ntext\nmore').map((block) => block.kind),
			['rule', 'paragraph'],
		);
	});

	it('finds sections, sub-sections, questions, options and parts', () => {
		const questionnaire = readQuestionnaire(SAMPLE);
		assert.equal(questionnaire.intro.length, 2);
		assert.deepEqual(
			questionnaire.sections.map((section) => section.title),
			['A. First', 'B. Second'],
		);
		assert.deepEqual(
			questionsOf(questionnaire).map((question) => question.id),
			['A1.1', 'A2.9, question 5', 'B2.4', 'B4.3', 'D1.1–D1.2'],
		);
		const [first, second, , split] = questionsOf(questionnaire);
		assert.equal(first.text, 'When a customer spends coins, how is that _treated_?');
		assert.deepEqual(optionsOf(first), [
			{ part: null, letter: 'a' },
			{ part: null, letter: 'b' },
			{ part: null, letter: 'c' },
		]);
		assert.deepEqual(
			optionsOf(second).map((option) => option.letter),
			['a', 'e'],
		);
		assert.deepEqual(
			optionsOf(split).map((option) => `${option.part}${option.letter}`),
			['ia', 'ib', 'iia', 'iib'],
		);
		const intro = questionnaire.sections[0].items.find((item) => item.kind === 'paragraph');
		assert.equal(intro.text, 'Coins never expire.');
		assert.deepEqual(problemsOf(questionnaire), []);
	});

	it('names a question used twice, and an option letter used twice', () => {
		const doubled = readQuestionnaire(
			'## A\n\n**A1.1** One?\n\n- **(a) Yes.**\n- **(a) No.**\n\n**A1.1** Again?\n',
		);
		assert.deepEqual(problemsOf(doubled), ['question A1.1 has option a twice', 'question A1.1 appears twice']);
	});

	it('reads the real round-2 page with every question answerable', () => {
		const questionnaire = readQuestionnaire(readFileSync(DEFAULT_SOURCE, 'utf8'));
		const questions = questionsOf(questionnaire);
		assert.deepEqual(problemsOf(questionnaire), []);
		assert.ok(questions.length > 150);
		assert.deepEqual(
			questions.filter((question) => optionsOf(question).length === 0).map((question) => question.id),
			[],
		);
	});
});

describe('the Word form', () => {
	it('escapes text and turns the page marks into Word runs', () => {
		assert.equal(escapeXml('a & <b> "c"'), 'a &amp; &lt;b&gt; &quot;c&quot;');
		const xml = runs('plain **bold** _italic_ *also* `code` a\\_b');
		assert.match(xml, /<w:b\/><\/w:rPr><w:t xml:space="preserve">bold<\/w:t>/);
		assert.match(xml, /<w:i\/><\/w:rPr><w:t xml:space="preserve">italic<\/w:t>/);
		assert.match(xml, /<w:i\/><\/w:rPr><w:t xml:space="preserve">also<\/w:t>/);
		assert.match(xml, /Consolas/);
		assert.match(xml, /a_b/);
		assert.equal(runs(''), '');
	});

	it('gives every option, answer box, status, empty cell and the closing box its own tag', () => {
		const { xml, numbering } = documentXml(readQuestionnaire(SAMPLE), 'Sample');
		for (const tag of [
			'opt|A1.1|a',
			'opt|A1.1|c|custom',
			'note|A1.1',
			'status|A1.1',
			'when|A1.1',
			'opt|B4.3|ia',
			'opt|B4.3|iib|custom',
			'cell|B2.4|1|1|2',
			'cell|B2.4|1|1|3',
			'done|all',
			'done|name',
			'done|date',
		])
			assert.ok(xml.includes(`w:tag w:val="${escapeXml(tag)}"`), tag);
		assert.ok(!xml.includes('Hidden note'));
		assert.ok(xml.includes('A coupon &amp; a &lt;tag&gt;:'));
		assert.match(xml, /How to fill this in/);
		// One fresh numbered list starts at 1, the next at 5.
		assert.match(numbering, /<w:start w:val="1"\/><w:numFmt w:val="decimal"\/>/);
		assert.match(numbering, /<w:start w:val="5"\/><w:numFmt w:val="decimal"\/>/);
	});

	it('writes a Word package the reader opens, with nothing answered yet', () => {
		const questionnaire = readQuestionnaire(SAMPLE);
		const file = buildWord(questionnaire, { title: 'Sample' });
		const parts = readZip(file);
		assert.deepEqual(
			[...parts.keys()],
			[
				'[Content_Types].xml',
				'_rels/.rels',
				'word/document.xml',
				'word/_rels/document.xml.rels',
				'word/styles.xml',
				'word/numbering.xml',
				'word/settings.xml',
				'word/footer1.xml',
				'docProps/core.xml',
			],
		);
		const answers = readAnswers(file);
		assert.equal(answers.done.all, false);
		assert.equal(answers.questions.length, 5);
		assert.ok(answers.problems.every((problem) => problem.problem === 'not_answered'));
		assert.deepEqual(controlCount(questionnaire), { questions: 5, options: 12 });
	});
});

describe('the Word form with the live answers filled in', () => {
	const questionnaire = readQuestionnaire(SAMPLE);

	it('is the blank form, byte for byte, without answers or with none for its questions', () => {
		const blank = buildWord(questionnaire, { title: 'Sample' });
		assert.ok(blank.equals(buildWord(questionnaire, { title: 'Sample', answers: null })));
		assert.ok(blank.equals(buildWord(questionnaire, { title: 'Sample', answers: {} })));
		assert.ok(blank.equals(buildWord(questionnaire, { title: 'Sample', answers: { Z9: { ticked: ['a'] } } })));
		assert.equal(documentXml(questionnaire, 'Sample').xml, documentXml(questionnaire, 'Sample', {}).xml);
	});

	it('ticks the options, writes the note, status, date or who and the table cells, and reads back the same', () => {
		const file = buildWord(questionnaire, {
			title: 'Sample',
			answers: {
				'A1.1': {
					ticked: ['b'],
					note: 'Line one\nLine & <two>\u0001',
					status: 'provisional',
					when: '15 Jan\nor later',
					cells: {},
				},
				'B2.4': {
					ticked: [],
					note: '',
					status: null,
					when: '',
					cells: { '1|1|2': '5007', '1|1|3': 'silk\r\nonly' },
				},
				'B4.3': { ticked: ['ia', 'iib'], note: 'Our rule', status: 'final', when: '', cells: {} },
				'D1.1–D1.2': { ticked: [], note: '', status: 'not a status', when: '' },
			},
		});
		const xml = readZip(file).get('word/document.xml').toString('utf8');
		assert.match(xml, /<w:dropDownList w:lastValue="provisional">/);
		assert.ok(!xml.includes('\u0001'));
		const answers = readAnswers(file);
		const byId = (id) => answers.questions.find((question) => question.id === id);
		assert.deepEqual(byId('A1.1'), {
			id: 'A1.1',
			ticked: ['b'],
			custom: ['c'],
			note: 'Line one\nLine & <two>',
			status: 'provisional',
			when: '15 Jan or later',
			cells: [],
		});
		assert.deepEqual(byId('B2.4').cells, [
			{ table: '1', row: '1', column: '2', text: '5007' },
			{ table: '1', row: '1', column: '3', text: 'silk only' },
		]);
		assert.equal(byId('B2.4').status, '');
		assert.deepEqual(byId('B4.3').ticked, ['ia', 'iib']);
		assert.equal(byId('B4.3').status, 'final');
		assert.equal(byId('D1.1–D1.2').status, '');
		assert.deepEqual(byId('A2.9, question 5').ticked, []);
	});
});

/** The form as a person fills it in: Word ticks a box, fills a text and picks from a list. */
function fill(file, edits) {
	const parts = readZip(file);
	let xml = parts.get('word/document.xml').toString('utf8');
	for (const [tag, value] of Object.entries(edits)) {
		const at = xml.indexOf(`w:tag w:val="${escapeXml(tag)}"`);
		assert.ok(at > 0, tag);
		const start = xml.lastIndexOf('<w:sdt>', at);
		const end = xml.indexOf('</w:sdt>', at) + '</w:sdt>'.length;
		let control = xml.slice(start, end);
		if (value === true)
			control = control.replace('<w14:checked w14:val="0"/>', '<w14:checked w14:val="1"/>').replace('☐', '☒');
		else
			control = control
				.replace('<w:showingPlcHdr/>', '')
				.replace(
					/<w:sdtContent>[\s\S]*<\/w:sdtContent>/,
					`<w:sdtContent><w:r><w:t>${escapeXml(value)}</w:t></w:r></w:sdtContent>`,
				);
		xml = xml.slice(0, start) + control + xml.slice(end);
	}
	parts.set('word/document.xml', Buffer.from(xml, 'utf8'));
	return writeZip([...parts].map(([name, data]) => ({ name, data })));
}

/** A small PNG's head: what the Word form reads of it, its size (1440 × 720). */
const PNG = Buffer.alloc(24);
PNG.writeUInt32BE(1440, 16);
PNG.writeUInt32BE(720, 20);
const SRC = '/img/ca-questions/w1-18/form-today-desktop.webp';
const WITH_PICTURE = `## A. First

**A1.1** Which form?

[![The "form" of today](${SRC})](${SRC})
**Picture 1.** The form
of today.

- **(a) This one.**
`;

describe('pictures', () => {
	it('are read as an image linked to itself with the lines under it; any other image stays in its paragraph', () => {
		const form = readQuestionnaire(WITH_PICTURE);
		assert.deepEqual(questionsOf(form)[0].blocks[0], {
			kind: 'picture',
			alt: 'The "form" of today',
			src: SRC,
			text: '**Picture 1.** The form of today.',
		});
		assert.deepEqual(problemsOf(form), []);
		assert.equal(blocks(`![alone](${SRC})`)[0].kind, 'paragraph');
		assert.equal(blocks(`[![to another page](${SRC})](/docs)`)[0].kind, 'paragraph');
	});

	it('are found in the opening, in a section and in a question, and named when a reader would miss something', () => {
		const picture = (src, alt = 'What it shows', text = 'The line.') => `[![${alt}](${src})](${src})\n${text}\n\n`;
		const page = `${picture('/img/a.png')}## A. First\n\n${picture(SRC, '')}**A1.1** One.\n\n${picture(SRC, 'Alt', '')}`;
		const form = readQuestionnaire(page);
		assert.equal(picturesOf(form).length, 3);
		assert.deepEqual(problemsOf(form), [
			'picture /img/a.png is not named as pictures.mjs asks',
			`picture ${SRC} has no words for what it shows`,
			`picture ${SRC} has no words for what it shows`,
		]);
	});

	it('of the real round pages are all there: three sizes for the page and one Word can show', () => {
		let seen = 0;
		for (const round of ['round-2', 'round-4']) {
			const page = new URL(
				`../../docs/engineering-live-context/tax-compliance-questionnaire-${round}.mdx`,
				import.meta.url,
			);
			for (const { src } of picturesOf(readQuestionnaire(readFileSync(page, 'utf8')))) {
				seen += 1;
				for (const file of pictureFiles(src)) assert.ok(existsSync(join(STATIC, file)), file);
				const word = wordPicture(src);
				assert.equal(word.data.subarray(1, 4).toString(), 'PNG');
				assert.ok(word.width >= 1000 && word.height > 0, src);
			}
		}
		assert.ok(seen > 0);
	});

	it('are looked for by their own name only, and a file that cannot be read is an error', () => {
		assert.equal(wordPicture('/img/ca-questions/../../secret-desktop.webp'), null);
		assert.equal(wordPicture('/img/ca-questions/not-there-desktop.webp'), null);
		assert.throws(
			() =>
				wordPicture(SRC, () => {
					throw Object.assign(new Error('no access'), { code: 'EACCES' });
				}),
			/no access/,
		);
		const asked = [];
		assert.deepEqual(
			wordPicture(SRC, (path) => (asked.push(path), PNG)),
			{ data: PNG, width: 1440, height: 720 },
		);
		assert.ok(asked[0].endsWith('/apps/developer-portal/static/img/ca-questions/w1-18/form-today-word.png'));
	});

	it('go into the Word form as wide as the text, with their words, and the form reads back as before', () => {
		const form = readQuestionnaire(WITH_PICTURE);
		const file = buildWord(form, { title: 'Sample' });
		const parts = readZip(file);
		assert.deepEqual(parts.get('word/media/picture1.png'), wordPicture(SRC).data);
		assert.match(parts.get('[Content_Types].xml').toString(), /Extension="png" ContentType="image\/png"/);
		assert.match(
			parts.get('word/_rels/document.xml.rels').toString(),
			/Id="rIdPicture1" Type="[^"]+\/image" Target="media\/picture1\.png"/,
		);
		const xml = parts.get('word/document.xml').toString();
		assert.match(xml, /<a:blip r:embed="rIdPicture1"\/>/);
		assert.match(xml, /descr="The &quot;form&quot; of today"/);
		assert.match(xml, /The form of today\./);
		assert.equal(readAnswers(file).questions.length, 1);
		const { xml: sized } = documentXml(form, 'Sample', null, () => ({ data: PNG, width: 1440, height: 720 }));
		assert.match(sized, /<wp:extent cx="6120130" cy="3060065"\/>/);
	});

	it('whose file is not there leave their words in the Word form', () => {
		const { xml, pictures } = documentXml(readQuestionnaire(WITH_PICTURE), 'Sample', null, () => null);
		assert.deepEqual(pictures, []);
		assert.match(xml, /Picture: The &quot;form&quot; of today/);
		assert.match(xml, /The form of today\./);
		assert.ok(!xml.includes('<w:drawing>'));
	});
});

describe('reading a returned form', () => {
	const blank = buildWord(readQuestionnaire(SAMPLE), { title: 'Sample' });

	it('reads ticks, own answers, statuses, cells and the closing box', () => {
		const answers = readAnswers(
			fill(blank, {
				'opt|A1.1|b': true,
				'note|A1.1': 'Yes & no',
				'status|A1.1': 'Final',
				'opt|A2.9, question 5|a': true,
				'status|A2.9, question 5': 'Provisional',
				'when|A2.9, question 5': '15 Jan',
				'cell|B2.4|1|1|2': '5007',
				'status|B2.4': 'Out of scope',
				'when|B2.4': 'Our accountant',
				'opt|B4.3|ia': true,
				'opt|B4.3|iib|custom': true,
				'status|B4.3': 'Final',
				'opt|D1.1–D1.2|a': true,
				'status|D1.1–D1.2': 'Final',
				'done|all': true,
				'done|name': 'R. Sen',
				'done|date': '20 Dec 2026',
			}),
		);
		assert.deepEqual(answers.done, { all: true, name: 'R. Sen', date: '20 Dec 2026' });
		const first = answers.questions.find((question) => question.id === 'A1.1');
		assert.deepEqual(first.ticked, ['b']);
		assert.equal(first.note, 'Yes & no');
		assert.equal(first.status, 'final');
		assert.deepEqual(answers.questions.find((question) => question.id === 'B2.4').cells, [
			{ table: '1', row: '1', column: '2', text: '5007' },
		]);
		assert.deepEqual(answers.problems, [{ id: 'B4.3', problem: 'custom_without_answer' }]);
		const text = report(answers);
		assert.match(text, /Finished box ticked: yes \(R\. Sen, 20 Dec 2026\)/);
		assert.match(text, /A1\.1: \(b\) · Final/);
		assert.match(text, /Answer: Yes & no/);
		assert.match(text, /Table 1, row 1, column 2: 5007/);
		assert.match(text, /B4\.3: Custom ticked, but no answer written/);
	});

	it('names every kind of answer that needs a look', () => {
		const question = (over) => ({
			id: 'Q',
			ticked: [],
			custom: ['c'],
			note: '',
			status: '',
			when: '',
			cells: [],
			...over,
		});
		const problems = answerProblems([
			question({ id: 'none' }),
			question({ id: 'two', ticked: ['a', 'b'], status: 'final' }),
			question({ id: 'parts', ticked: ['ia', 'iia'], status: 'final' }),
			question({ id: 'nostatus', ticked: ['a'] }),
			question({ id: 'prov', note: 'later', status: 'provisional' }),
			question({ id: 'oos', ticked: ['a'], status: 'out_of_scope' }),
			question({ id: 'custom', ticked: ['c'], status: 'final' }),
		]);
		assert.deepEqual(problems, [
			{ id: 'none', problem: 'not_answered' },
			{ id: 'two', problem: 'more_than_one_option' },
			{ id: 'nostatus', problem: 'no_status' },
			{ id: 'prov', problem: 'provisional_without_date' },
			{ id: 'oos', problem: 'out_of_scope_without_who' },
			{ id: 'custom', problem: 'custom_without_answer' },
		]);
		const text = report({
			done: { all: false, name: '', date: '' },
			questions: [question({ id: 'none' })],
			problems: [problems[0]],
		});
		assert.match(text, /Finished box ticked: no\n/);
		assert.match(text, /none: no option · no status/);
		assert.match(text, /- none: not answered/);
	});

	it('reads Word text with line breaks and character codes, and skips untagged controls', () => {
		const controls = controlsOf(
			'<w:sdt><w:sdtPr><w:tag w:val="note|X"/></w:sdtPr><w:sdtContent><w:p><w:r><w:t>one&#x2014;&#39;two&apos;&#1114112;</w:t><w:br/><w:t xml:space="preserve">three</w:t></w:r></w:p><w:p/></w:sdtContent></w:sdt>' +
				'<w:sdt><w:sdtPr><w:alias w:val="no tag"/></w:sdtPr><w:sdtContent/></w:sdt>' +
				'<w:sdt><w:sdtPr><w:tag w:val="opt|X|a"/><w14:checked w14:val="true"/></w:sdtPr></w:sdt>' +
				'<w:sdt><w:sdtPr><w:tag w:val="lost"/></w:sdtPr><w:sdtContent/></w:sdt>',
		);
		assert.deepEqual(controls, [
			{ tag: 'note|X', checked: null, text: "one—'two'\nthree" },
			{ tag: 'opt|X|a', checked: true, text: '' },
			{ tag: 'lost', checked: null, text: '' },
		]);
	});

	it('refuses a file that is not a Word document', () => {
		assert.throws(() => readAnswers(writeZip([{ name: 'a.txt', data: 'x' }])), /not_a_word_file/);
		const odd = writeZip([
			{ name: 'word/document.xml', data: '<w:sdt><w:sdtPr><w:tag w:val="opt"/></w:sdtPr></w:sdt>' },
		]);
		assert.deepEqual(readAnswers(odd).questions, []);
	});
});

describe('the zip reader', () => {
	it('reads back what it writes, from deflated and stored entries', () => {
		const zip = writeZip([
			{ name: 'a.txt', data: 'hello' },
			{ name: 'b.bin', data: Buffer.from([1, 2, 3]) },
		]);
		const parts = readZip(zip);
		assert.equal(parts.get('a.txt').toString(), 'hello');
		assert.deepEqual([...parts.get('b.bin')], [1, 2, 3]);
		assert.equal(stored('plain').get('s.txt').toString(), 'plain');
	});

	it('refuses broken, oversized and unknown entries', () => {
		assert.throws(() => readZip(Buffer.from('not a zip at all, just text here')), /not_a_zip/);
		assert.throws(() => readZip(writeZip([{ name: 'a', data: 'x'.repeat(100) }]), 10), /zip_too_large/);
		const zip = writeZip([{ name: 'a', data: 'x' }]);
		const brokenCentral = Buffer.from(zip);
		brokenCentral.writeUInt32LE(0, zip.readUInt32LE(zip.length - 6));
		assert.throws(() => readZip(brokenCentral), /not_a_zip/);
		const brokenLocal = Buffer.from(zip);
		brokenLocal.writeUInt32LE(0, 0);
		assert.throws(() => readZip(brokenLocal), /not_a_zip/);
		const unknown = Buffer.from(zip);
		unknown.writeUInt16LE(99, zip.readUInt32LE(zip.length - 6) + 10);
		assert.throws(() => readZip(unknown), /not_a_zip/);
	});
});

/** A one-entry zip whose entry is stored, not deflated (method 0), as some tools write. */
function stored(text) {
	const zip = writeZip([{ name: 's.txt', data: text }]);
	const central = zip.readUInt32LE(zip.length - 6);
	const packed = deflateRawSync(Buffer.from(text));
	const out = Buffer.concat([zip.subarray(0, 30 + 5), Buffer.from(text), zip.subarray(30 + 5 + packed.length)]);
	const shift = text.length - packed.length;
	out.writeUInt16LE(0, 8);
	out.writeUInt32LE(text.length, 18);
	const newCentral = central + shift;
	out.writeUInt16LE(0, newCentral + 10);
	out.writeUInt32LE(text.length, newCentral + 20);
	out.writeUInt32LE(newCentral, out.length - 6);
	return readZip(out);
}

describe('the two commands', () => {
	it('builds the form, or refuses a page whose answers could not be told apart', () => {
		const written = [];
		const logs = [];
		const io = {
			read: () => SAMPLE,
			write: (path, data) => written.push({ path, data }),
			log: (line) => logs.push(line),
		};
		assert.equal(buildMain(['in.mdx', 'out.docx'], io), 0);
		assert.equal(written.length, 1);
		assert.ok(written[0].path.endsWith('out.docx'));
		assert.match(logs[0], /5 questions, 12 options/);
		const bad = { ...io, read: () => '## A\n\n**A1.1** One?\n\n**A1.1** Two?\n' };
		assert.equal(buildMain([], bad), 1);
		assert.match(logs[1], /Not written: question A1\.1 appears twice/);
		assert.match(TITLE, /round 2/);
	});

	it('prints the answers of a returned form, and writes them as data when asked', () => {
		const file = buildWord(readQuestionnaire(SAMPLE), { title: 'Sample' });
		const written = [];
		const logs = [];
		const io = {
			read: () => file,
			write: (path, data) => written.push({ path, data }),
			log: (line) => logs.push(line),
		};
		assert.equal(readMain(['back.docx', '--json', 'answers.json'], io), 0);
		assert.match(logs[0], /Questions answered: 0 of 5/);
		assert.ok(written[0].path.endsWith('answers.json'));
		assert.equal(JSON.parse(written[0].data).questions.length, 5);
		assert.equal(readMain(['back.docx', '--json'], io), 0);
		assert.equal(written.length, 1);
		assert.equal(readMain([], io), 1);
		assert.match(logs.at(-1), /Usage/);
	});
});
