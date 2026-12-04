import { describe, expect, it } from 'vitest';

import { ADDRESS_LINKING_WORDS, addressCaseWords, titleCaseWords } from '../src/catalog/title-case';

/** Brief 26 B10: names and addresses start each word with a capital; the rest of each word stays as typed. */
describe('titleCaseWords', () => {
	it('capitalises the first letter of each word only, after spaces, hyphens, commas, stops, slashes and brackets', () => {
		expect(
			[
				'priya das',
				'12 lake road, salt lake',
				"d'souza McDonald",
				'ram-krishna path',
				'flat 4b/2 (first floor)',
				'IIT kharagpur',
				'st.thomas',
				'  priya',
				'প্রিয়া দাস',
				'',
			].map(titleCaseWords),
		).toEqual([
			'Priya Das',
			'12 Lake Road, Salt Lake',
			"D'souza McDonald",
			'Ram-Krishna Path',
			'Flat 4b/2 (First Floor)',
			'IIT Kharagpur',
			'St.Thomas',
			'  Priya',
			'প্রিয়া দাস',
			'',
		]);
	});
});

/** NC (owner, 5 Dec 2026): the address mode keeps the linking words small anywhere, even first. */
describe('addressCaseWords', () => {
	it('starts each word with a capital except the linking words, which are written small even first', () => {
		expect(
			[
				'near city centre mall',
				'flat 2b, 14 bose para lane, next to the post office',
				'Next To The Post Office',
				'behind gariahat market',
				'Opposite rabindra sadan',
				'in front of the gate',
				'In Front Of Lake mall',
				'after 3rd lane, via ec block, before the bridge',
				'beside, at, by, on, from and of',
				'kolkata',
			].map(addressCaseWords),
		).toEqual([
			'near City Centre Mall',
			'Flat 2b, 14 Bose Para Lane, next to the Post Office',
			'next to the Post Office',
			'behind Gariahat Market',
			'opposite Rabindra Sadan',
			'in front of the Gate',
			'in front of Lake Mall',
			'after 3rd Lane, via Ec Block, before the Bridge',
			'beside, at, by, on, from and of',
			'Kolkata',
		]);
	});

	it('keeps words typed in capitals, numbers and other scripts as typed, and rewrites nothing', () => {
		expect(
			[
				'opp sbi atm',
				'opp SBI ATM',
				'Opp. GPO',
				'NEAR GPO',
				'12/1a ballygunge place',
				'গড়িয়াহাট রোড, near gariahat',
				'',
			].map(addressCaseWords),
		).toEqual([
			'opp Sbi Atm',
			'opp SBI ATM',
			'opp. GPO',
			'NEAR GPO',
			'12/1a Ballygunge Place',
			'গড়িয়াহাট রোড, near Gariahat',
			'',
		]);
	});

	it('counts a phrase only with spaces between its words, and "next" or "front" alone are ordinary words', () => {
		expect(
			['front gate, next door', 'next, to the lake', 'come next', 'in front', 'next  to\tthe mall'].map(
				addressCaseWords,
			),
		).toEqual(['Front Gate, Next Door', 'Next, to the Lake', 'Come Next', 'in Front', 'next  to\tthe Mall']);
	});

	it('starts words where the names rule does, so the rest of a name reads the same', () => {
		expect(["d'souza road", 'st.thomas', 'x)y', 'ram-krishna path', '(first floor)'].map(addressCaseWords)).toEqual(
			["D'souza Road", 'St.Thomas', 'X)y', 'Ram-Krishna Path', '(First Floor)'],
		);
		for (const text of ["d'souza road", 'st.thomas', 'x)y', 'ram-krishna path', '(first floor)'])
			expect(addressCaseWords(text)).toBe(titleCaseWords(text));
	});

	it('lists the linking words the owner approved', () => {
		expect(ADDRESS_LINKING_WORDS).toEqual([
			'near',
			'opposite',
			'opp',
			'beside',
			'behind',
			'next to',
			'in front of',
			'of',
			'the',
			'and',
			'at',
			'by',
			'on',
			'in',
			'to',
			'from',
			'via',
			'after',
			'before',
		]);
	});
});
