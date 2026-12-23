import { escapeHtml } from './http.ts';

/**
 * The pages a shopper's browser sees on the simulator: the payment page with one button per outcome, and the page
 * that sends the browser back to the shop. Plain HTML with stable button names, so a browser test can press them.
 */

const STYLE =
	'body{font-family:system-ui,sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem;color:#222}' +
	'h1{font-size:1.25rem}p.note{color:#666;font-size:.875rem}form{display:inline}' +
	'button{margin:.25rem .25rem .25rem 0;padding:.5rem 1rem;font-size:1rem;cursor:pointer}';

function frame(title: string, body: string): string {
	return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title><style>${STYLE}</style></head><body>${body}</body></html>`;
}

export interface Choice {
	value: string;
	label: string;
}

/** A payment page: what is being paid, and one button per way it can end. */
export function choicePage(
	title: string,
	lines: readonly string[],
	action: string,
	choices: readonly Choice[],
): string {
	const buttons = choices
		.map(
			(choice) =>
				`<form method="post" action="${escapeHtml(action)}"><input type="hidden" name="outcome" value="${escapeHtml(choice.value)}"><button type="submit" name="choice" value="${escapeHtml(choice.value)}">${escapeHtml(choice.label)}</button></form>`,
		)
		.join('');
	const text = lines.map((line) => `<p>${escapeHtml(line)}</p>`).join('');
	return frame(
		title,
		`<h1>${escapeHtml(title)}</h1>${text}<div>${buttons}</div><p class="note">Gateway simulator: a test stand-in on this computer. No money moves.</p>`,
	);
}

/** Sends the browser on with a form post, after `delayMs` (a late return), as CCAvenue's billing page does. */
export function postBackPage(action: string, fields: Readonly<Record<string, string>>, delayMs: number): string {
	const inputs = Object.entries(fields)
		.map(([name, value]) => `<input type="hidden" name="${escapeHtml(name)}" value="${escapeHtml(value)}">`)
		.join('');
	return frame(
		'Returning to the shop',
		`<p>Returning to the shop…</p><form id="back" method="post" action="${escapeHtml(action)}">${inputs}<noscript><button type="submit">Continue</button></noscript></form><script>setTimeout(function(){document.getElementById('back').submit()},${Math.max(0, Math.floor(delayMs))})</script>`,
	);
}

/** The end of a payment that never goes back to the shop (the shopper closed the tab). */
export function closedPage(): string {
	return frame('Payment window closed', '<p>The shopper left without going back to the shop.</p>');
}

export function messagePage(title: string, message: string): string {
	return frame(title, `<h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p>`);
}
