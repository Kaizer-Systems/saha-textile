import { describe, expect, it } from 'vitest';

import { WholeNumbersPipe } from './whole-numbers.pipe';

/** A browser breaks a line at a hyphen, so a document number inside a sentence could be cut in two. */
describe('WholeNumbersPipe', () => {
	const pipe = new WholeNumbersPipe();
	const whole = (reference: string) => `<span class="d-inline text-nowrap">${reference}</span>`;

	it.each(['TI/26-27/000006', 'ST-2612-057416', 'ST-2612-398916/P1', 'GSTR-3B', 'COT-HL-201-901-base', 'RCPT-77'])(
		'keeps %s in one piece',
		(reference) => {
			expect(pipe.transform(`Receipt ${reference}, paid`)).toBe(`Receipt ${whole(reference)}, paid`);
		},
	);

	it('keeps each of several references, and leaves the words between them free to break', () => {
		expect(pipe.transform('Tax invoice TI/26-27/000001 · order ST-2612-057416')).toBe(
			`Tax invoice ${whole('TI/26-27/000001')} · order ${whole('ST-2612-057416')}`,
		);
	});

	it('keeps a Bengali ending with its number, and a time with its am or pm', () => {
		expect(pipe.transform('অর্ডার ST-2612-057416-এর বিবাদ')).toBe(`অর্ডার ${whole('ST-2612-057416-এর')} বিবাদ`);
		expect(pipe.transform('26 Dec 2026, 9:57 pm')).toBe(`${whole('26 Dec 2026')}, ${whole('9:57 pm')}`);
		expect(pipe.transform('26 Dec 2026, 2:36 AM')).toBe(`${whole('26 Dec 2026')}, ${whole('2:36 AM')}`);
	});

	it('keeps a day with its month and year, in English and in Bengali, so that only its time goes under it', () => {
		expect(pipe.transform('26 ডিসেঃ 2026, 2:19 am')).toBe(`${whole('26 ডিসেঃ 2026')}, ${whole('2:19 am')}`);
		expect(pipe.transform('Open until 2 Jan 2027.')).toBe(`Open until ${whole('2 Jan 2027')}.`);
		expect(pipe.transform('Began 3 Sept, 9:57 pm')).toBe(`Began ${whole('3 Sept')}, ${whole('9:57 pm')}`);
	});

	it.each([
		'ananya-open-my3f26ut@example.test',
		'/collections/bridal-2026',
		'pv_72085427-03f9-4da4-a199-3e5428a1dab4',
		'Half-sleeve blouse, 2 pieces',
		'my3-AB-12',
		'A-LINE',
		'AND/OR 26',
		'5 sarees, 12 pieces',
		'2 Handwoven Katan 20261',
	])('leaves %s as it is', (words) => {
		expect(pipe.transform(words)).toBe(words);
	});

	it('leaves a reference too long for one line free to break', () => {
		const long = 'INV-2026-WEST-BENGAL-KOLKATA-000123';
		expect(pipe.transform(long)).toBe(long);
	});

	it('escapes plain words', () => {
		expect(pipe.transform('<b>Saree</b> & RCPT-77')).toBe(`&lt;b&gt;Saree&lt;/b&gt; &amp; ${whole('RCPT-77')}`);
	});

	it('keeps a cell’s own tags and what they say', () => {
		expect(pipe.transform('<span title="ref RCPT-77">ref RCPT-77</span>', true)).toBe(
			`<span title="ref RCPT-77">ref ${whole('RCPT-77')}</span>`,
		);
	});

	it('hands back what is not words', () => {
		expect(pipe.transform(42, true)).toBe(42);
		expect(pipe.transform(null)).toBeNull();
	});
});
