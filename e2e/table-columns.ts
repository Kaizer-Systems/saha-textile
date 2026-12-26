import type { Page, Route } from '@playwright/test';

/** The longest names a list has to hold: a product of ninety letters and a business with its whole registered name. */
const LONG = {
	en: {
		product: 'Handwoven Tussar Silk Saree with Kantha Embroidery, Temple Border and Running Blouse Piece Set',
		party: 'Shree Balaji Handloom Weavers and Textile Manufacturing Company Private Limited',
	},
	bn: {
		product: 'হাতে বোনা তসর সিল্ক শাড়ি, কাঁথা কাজ, মন্দির পাড় ও ব্লাউজ পিস সহ সম্পূর্ণ সেট',
		party: 'শ্রী বালাজি হ্যান্ডলুম উইভার্স অ্যান্ড টেক্সটাইল ম্যানুফ্যাকচারিং কোম্পানি প্রাইভেট লিমিটেড',
	},
};
const PRODUCT = /^(title|productTitle|productName|itemTitle)$/;
const PARTY =
	/^(supplierName|partyName|customerName|buyerName|party|legalName|tradeName|employeeName|displayName|actorName|createdByName|byName)$/;

/**
 * Makes what the server answers long: every product and every person or business gets the longest name, and every
 * amount that is not nought becomes a crore. What the person signed in may do is left as it is.
 */
export function longData(language: keyof typeof LONG): (route: Route) => Promise<void> {
	const longer = (value: unknown, key: string): unknown => {
		if (Array.isArray(value)) return value.map((one) => longer(one, key));
		if (value && typeof value === 'object')
			return Object.fromEntries(Object.entries(value).map(([name, one]) => [name, longer(one, name)]));
		if (typeof value === 'string' && value && !/^(https?:|data:)/.test(value)) {
			if (PRODUCT.test(key)) return LONG[language].product;
			if (PARTY.test(key)) return LONG[language].party;
		}
		if (typeof value === 'number' && value !== 0 && /(INR|Paise)$/.test(key)) {
			// A crore, and nine lakh of each tax on it.
			const rupees = /[sci]gst(INR|Paise)$/i.test(key) ? 9_00_000 : 1_00_00_000;
			return key.endsWith('Paise') ? rupees * 100 : rupees;
		}
		return value;
	};
	return async (route) => {
		const { pathname } = new URL(route.request().url());
		// The person's own rights and the shop's settings stay as they are.
		const own = /\/(auth|me|brand|languages|currencies)\b|settings/.test(pathname);
		if (own || route.request().method() !== 'GET') return route.continue();
		const response = await route.fetch();
		if (!response.headers()['content-type']?.includes('json')) return route.fulfill({ response });
		return route.fulfill({ response, json: longer(await response.json(), '') });
	};
}

/**
 * Waits until the page stands still after its width changed. The theme slides its side menu for half a second, and a
 * phone's page has about a third of its width until then.
 */
export function atRest(page: Page): Promise<void> {
	return page.evaluate(async () => {
		const frames = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
		await frames();
		for (const move of document.getAnimations()) if (move instanceof CSSTransition) move.finish();
		await frames();
	});
}

/**
 * What is wrong with the columns of the tables on the screen, one line for each fault: nothing on a page whose columns
 * fit what they hold (`holds-*`, apps/admin/public/assets/scss/components/_table.scss).
 *
 * It measures what the browser drew, cell by cell:
 *
 * - nothing runs past its own cell, neither words nor a button, a pill or a box;
 * - no word, and no figure, date, document number, pill or button breaks onto a second line;
 * - a time keeps its am or pm, and a reference stays whole at its hyphens;
 * - a box shows the whole of the figure in it;
 * - a heading breaks between its words only;
 * - a name takes two lines at most;
 * - a thumbnail stands beside its name, with no words over or under it;
 * - an arrow, an icon or a tick box before a name stands beside it, not over it;
 * - with `whole`, no table is wider than its place, but for one that keeps its first column in place while the rest
 *   scrolls sideways (`table-sticky-first`: a month of days, a payroll run), one that says it stays a table, and, on a tablet
 *   or a phone, one that is no list (a calendar, a chart's figures, the Media page's own list).
 */
export function tableFaults(page: Page, { whole = false } = {}): Promise<string[]> {
	return page.evaluate((whole) => {
		/** A time with its am or pm; a document number, a reference or an SKU: capitals, joined parts and a digit. */
		const WHOLE =
			/\b\d{1,2}:\d{2}\s[AaPp][Mm]\b|(?<![\w/-])(?=[\w/-]*\d)(?=[\w/]*-)[A-Z][A-Z0-9]*(?:[/-][A-Za-z0-9]+)+(?![\w/-])/g;
		/** A day with its month and year, in English and in Bengali: its time may go under it. */
		const DAY = /(?<![\w/-])\d{1,2}\s\p{L}[\p{L}\p{M}.]{1,11}\s\d{4}(?!\d)/gu;
		const ONE_LINE = /\bholds-(pick|picture|actions|count|date|money|number)\b/;
		const PILL = '.badge, .btn, [class*="status-"]';
		// The tables that scroll sideways on purpose; a tablet or a phone adds those that are not lists.
		const scrolls = `.table-sticky-first, .stays-table${window.innerWidth < 1200 ? ', .cal-month, .fm-table, :not(.theme-table)' : ''}`;
		const faults: string[] = [];
		const seen = (element: Element): boolean =>
			element.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
			element.getBoundingClientRect().width > 1;
		const words = (element: Element): string => (element.textContent ?? '').replace(/\s+/g, ' ').trim();
		/** Whether something between a piece and its cell cuts it short or scrolls it, so it never reaches the cell's edge. */
		const cut = (piece: Element | null, cell: Element): boolean => {
			for (let box = piece; box && box !== cell; box = box.parentElement)
				if (getComputedStyle(box).overflowX !== 'visible') return true;
			return false;
		};
		/** The lines some words are drawn on, as their tops; words on one line share a middle whatever their size. */
		const lines = (rects: DOMRect[]): number => {
			const drawn = rects.filter((rect) => rect.width > 0.5).sort((a, b) => a.top - b.top);
			let count = 0;
			let bottom = -Infinity;
			for (const rect of drawn) {
				if (rect.top + rect.height / 2 > bottom) count += 1;
				bottom = Math.max(bottom, rect.bottom);
			}
			return count;
		};
		const textsOf = (cell: Element): Text[] => {
			const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
			const texts: Text[] = [];
			while (walker.nextNode()) {
				const text = walker.currentNode as Text;
				if (text.data.trim() && text.parentElement && seen(text.parentElement)) texts.push(text);
			}
			return texts;
		};
		/** Whether a line of words lies past the last line its box shows (a name held to two lines). */
		const hidden = (box: Element | null, rect: DOMRect): boolean => {
			const held = box?.closest('.name-lines');
			return !!held && rect.top + rect.height / 2 > held.getBoundingClientRect().bottom;
		};
		const rectsOf = (text: Text, start = 0, end = text.length): DOMRect[] => {
			const range = document.createRange();
			range.setStart(text, start);
			range.setEnd(text, end);
			return [...range.getClientRects()].filter((rect) => !hidden(text.parentElement, rect));
		};

		type Look = { say: (what: string) => void; holds?: string; heading?: boolean; inStep?: boolean };
		/** One cell of a table, or one value on a card: `inStep` when its column's heading speaks for it. */
		const look = (cell: Element, { say, holds = '', heading = false, inStep = false }: Look): void => {
			const box = cell.getBoundingClientRect();
			const texts = textsOf(cell);

			for (const piece of cell.querySelectorAll('button, .btn, input, select, .badge, img, [class*="status-"]')) {
				const edge = piece.getBoundingClientRect();
				if (
					seen(piece) &&
					!cut(piece.parentElement, cell) &&
					(edge.right > box.right + 1 || edge.left < box.left - 1)
				)
					say(`runs past its cell (${piece.tagName.toLowerCase()})`);
			}
			for (const field of cell.querySelectorAll('input'))
				if (
					(field.type === 'number' || /decimal|numeric/.test(field.inputMode)) &&
					seen(field) &&
					field.scrollWidth > field.clientWidth + 1
				)
					say(`shows only part of the figure in its box ("${field.value}")`);
			for (const text of texts) {
				const rects = rectsOf(text);
				if (
					rects.some((rect) => rect.right > box.right + 1 || rect.left < box.left - 1) &&
					!cut(text.parentElement, cell)
				)
					say(`runs past its cell ("${text.data.trim().slice(0, 30)}")`);
				// Words on one line break nowhere; most cells of a long list hold no more.
				if (lines(rects) < 2) continue;
				// "RCPT-77" and "9:57 pm" stay whole, hyphen and space included; one of more than 32 letters may break,
				// and so may an address, a web path or an internal id, which are in small letters.
				for (const piece of text.data.matchAll(WHOLE))
					if (piece[0].length <= 32 && lines(rectsOf(text, piece.index, piece.index + piece[0].length)) > 1)
						say(`breaks inside a number or a time ("${piece[0]}")`);
				// A day stays whole in every column but one of sentences.
				for (const day of /\bholds-text\b/.test(holds) ? [] : text.data.matchAll(DAY))
					if (lines(rectsOf(text, day.index, day.index + day[0].length)) > 1)
						say(`breaks inside a day ("${day[0]}")`);
				// A word may break after a hyphen or a slash of its own, and nowhere else.
				for (const word of text.data.matchAll(/[^\s\-–—/·()]+/g))
					if (lines(rectsOf(text, word.index, word.index + word[0].length)) > 1)
						say(`breaks inside a word ("${word[0]}")`);
				const whole = ONE_LINE.test(holds) || text.parentElement?.closest(PILL);
				if (!heading && inStep && whole && lines(rects) > 1)
					say(`takes ${lines(rects)} lines ("${text.data.trim().slice(0, 40)}")`);
			}

			const [first] = texts;
			if (!heading && inStep && /\bholds-(name|person)\b/.test(holds) && first && lines(rectsOf(first)) > 2)
				say(`is a name on ${lines(rectsOf(first))} lines`);

			for (const picture of heading ? [] : cell.querySelectorAll('img')) {
				const at = picture.getBoundingClientRect();
				if (!seen(picture) || at.width < 24) continue;
				const stacked = texts
					.flatMap((text) => rectsOf(text))
					.some(
						(rect) =>
							rect.width > 0.5 &&
							rect.left < at.right - 1 &&
							rect.right > at.left + 1 &&
							(rect.bottom <= at.top + 2 || rect.top >= at.bottom - 2),
					);
				if (stacked) say('has its thumbnail between its words instead of beside them');
			}
			for (const held of cell.querySelectorAll('.name-lines')) {
				const icon = held.previousElementSibling;
				if (
					icon?.matches('i, img, svg, input') &&
					seen(icon) &&
					icon.getBoundingClientRect().bottom <= held.getBoundingClientRect().top + 2
				)
					say('has its icon over its name instead of beside it');
			}
		};

		for (const table of document.querySelectorAll('table')) {
			if (!seen(table)) continue;
			const headings = [...table.querySelectorAll(':scope > thead > tr:last-child > *')];
			const host = table.closest('[id^="cdk-"], app-table, ngb-modal-window')?.tagName.toLowerCase() ?? '';
			const name = `${host ? `${host}: ` : ''}${headings.map(words).filter(Boolean).slice(0, 3).join(' | ') || words(table).slice(0, 40)}`;
			const say = (cell: Element, what: string): void => {
				faults.push(`[${name}] "${words(cell).slice(0, 60)}" ${what}`);
			};

			for (const row of table.querySelectorAll(':scope > thead > tr, :scope > tbody > tr, :scope > tfoot > tr')) {
				const cells = [...row.children].filter(seen);
				const inStep = !cells.some((cell) => (cell as HTMLTableCellElement).colSpan > 1);
				for (const cell of cells) {
					look(cell, {
						say: (what) => say(cell, what),
						holds: headings[(cell as HTMLTableCellElement).cellIndex]?.className ?? '',
						heading: cell.closest('thead') !== null,
						inStep,
					});
				}
			}

			const place = table.parentElement as HTMLElement;
			const past = Math.round(table.getBoundingClientRect().width - place.clientWidth);
			if (whole && past > 1 && !table.matches(scrolls))
				faults.push(`[${name}] the table is ${past} px wider than its place`);
		}
		// The shared list's cards on a tablet and a phone: the name on top, and each column's value.
		for (const card of document.querySelectorAll('#table_cards .name-lines, #table_cards .row > *'))
			if (seen(card))
				look(card, {
					say: (what) => faults.push(`[a card] "${words(card).slice(0, 60)}" ${what}`),
					inStep: true,
				});
		return [...new Set(faults)];
	}, whole);
}
