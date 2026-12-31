/** How wide each letter of the paper fonts (Public Sans, Noto Sans Bengali) is, in hundredths of the letters' height. */
const WIDTHS: Record<number, string> = {
	0: 'ুূৃৄৢৣঁ়',
	22: '`',
	23: ':’',
	24: ' ;',
	25: "!'i",
	26: 'j|',
	27: '.',
	28: 'I·',
	29: ',l',
	30: '([]',
	31: ')',
	32: 'ািীৗ',
	33: '{}',
	34: 't',
	35: '/\\',
	37: 'f',
	38: '-',
	39: '*Jr',
	41: '1”েৈ',
	42: '“',
	43: '"',
	47: '^',
	49: 'z',
	50: 's',
	51: 'v',
	52: '?',
	53: 'ইহঽ',
	54: 'cy×চঠৎ',
	55: '+<=>aটঢদঢ়',
	56: '_kx–',
	57: 'eo~',
	58: 'Lhnu₹',
	59: 'F০১২৩৪৫৬৭৮৯',
	60: '#2bdpqধনবরৰ',
	61: '07gঌছম',
	62: '369Tঘণস',
	63: '4Eযষয়',
	64: '58P',
	65: 'YZগথ',
	66: '$খ',
	68: 'BKRSVশোৌ',
	69: 'CDংঃঈৡ',
	70: 'Uভ',
	71: '&উঙডতড়',
	72: 'Aপ',
	73: 'GOXএল',
	74: 'Qও',
	75: 'N',
	77: 'H',
	79: 'w',
	80: 'ঊঝ',
	81: '…ক',
	83: '@ফ',
	85: 'ঋঐৠ',
	86: 'mজ',
	87: 'ঔ',
	89: 'Mঅ',
	90: '%',
	96: 'W',
	99: 'ঞ',
	112: '—',
	116: 'আ',
};
/** Two Bengali letters that this sign joins into one take less room than the two of them. */
const JOINS = '্';
const widthOfLetter = new Map([
	[JOINS, -25],
	...Object.entries(WIDTHS).flatMap(([width, letters]) =>
		[...letters].map((letter) => [letter, Number(width)] as const),
	),
]);
/** A letter of another script. */
const OTHER = 62;

/** About how wide a text is: enough to tell the widest of many. */
export function widthOf(text: string): number {
	let width = 0;
	for (const letter of text) width += widthOfLetter.get(letter) ?? OTHER;
	return width;
}
