import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { DomSanitizer, type SafeHtml } from '@angular/platform-browser';

/** The D2 pictures' colours by tone letter (cyan, green, amber, red, magenta, violet, muted). */
export const KIT_COLOURS: Record<string, string> = {
	c: '#5ed6ff',
	g: '#5dffa8',
	a: '#ffb547',
	r: '#ff4f6d',
	p: '#ff4fd8',
	v: '#9b7bff',
	m: '#86a7bb',
};
const f = (n: number) => n.toFixed(1);
/** Text for inside the SVG: never markup. */
const text = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * A ring of the approved D2 pictures (the server cards' CPU, RAM and disk): the share drawn round a
 * faint track in the tone's colour with its glow, the number in the middle and a short word under it.
 */
export function ringSvg(pct: number, tone: string, label: string): string {
	const p = Math.max(0, Math.min(100, Math.round(pct)));
	const col = KIT_COLOURS[tone] ?? (KIT_COLOURS['c'] as string);
	const R = 19;
	const C = 2 * Math.PI * R;
	return `<svg width="48" height="48" viewBox="0 0 48 48"><circle cx="24" cy="24" r="${R}" fill="none" stroke="rgba(94,214,255,.12)" stroke-width="5"/><circle cx="24" cy="24" r="${R}" fill="none" stroke="${col}" stroke-width="5" stroke-linecap="round" stroke-dasharray="${f((C * p) / 100)} ${f(C)}" transform="rotate(-90 24 24)" style="filter:drop-shadow(0 0 4px ${col})"/><text x="24" y="25" text-anchor="middle" font-family="IBM Plex Mono, monospace" font-size="11" font-weight="600" fill="#e2f6ff">${p}</text><text x="24" y="34" text-anchor="middle" font-family="IBM Plex Mono, monospace" font-size="6.5" fill="#86a7bb">${text(label)}</text></svg>`;
}

/** `<rc-k-ring [pct] tone label>`: the kit's `.xring`. */
@Component({
	selector: 'rc-k-ring',
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { class: 'xring', role: 'img', '[attr.aria-label]': 'label() + " " + pct() + "%"', '[innerHTML]': 'svg()' },
	template: '',
})
export class KitRing {
	private readonly sanitizer = inject(DomSanitizer);
	readonly pct = input.required<number>();
	readonly tone = input('c');
	readonly label = input('');
	protected readonly svg = computed<SafeHtml>(() =>
		// Built from a number, a known colour and an escaped label only.
		this.sanitizer.bypassSecurityTrustHtml(ringSvg(this.pct(), this.tone(), this.label())),
	);
}
