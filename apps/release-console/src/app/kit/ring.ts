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
 * `middle` puts a word there instead of the number (R2's certificate "52d", a bucket's "3.1" GB, the wizard's "1/8"),
 * and `size` draws it smaller or larger (the wizard's 40 pixels).
 */
export function ringSvg(pct: number, tone: string, label: string, middle: string | null = null, size = 48): string {
	const p = Math.max(0, Math.min(100, Math.round(pct)));
	const col = KIT_COLOURS[tone] ?? (KIT_COLOURS['c'] as string);
	const R = 19;
	const C = 2 * Math.PI * R;
	return `<svg width="${size}" height="${size}" viewBox="0 0 48 48"><circle cx="24" cy="24" r="${R}" fill="none" stroke="rgba(94,214,255,.12)" stroke-width="5"/><circle cx="24" cy="24" r="${R}" fill="none" stroke="${col}" stroke-width="5" stroke-linecap="round" stroke-dasharray="${f((C * p) / 100)} ${f(C)}" transform="rotate(-90 24 24)" style="filter:drop-shadow(0 0 4px ${col})"/><text x="24" y="25" text-anchor="middle" font-family="IBM Plex Mono, monospace" font-size="11" font-weight="600" fill="#e2f6ff">${middle === null ? p : text(middle)}</text><text x="24" y="34" text-anchor="middle" font-family="IBM Plex Mono, monospace" font-size="6.5" fill="#86a7bb">${text(label)}</text></svg>`;
}

/** `<rc-k-ring [pct] tone label [text] [size]>`: the kit's `.xring`. */
@Component({
	selector: 'rc-k-ring',
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { class: 'xring', role: 'img', '[attr.aria-label]': 'named()', '[innerHTML]': 'svg()' },
	template: '',
})
export class KitRing {
	private readonly sanitizer = inject(DomSanitizer);
	readonly pct = input.required<number>();
	readonly tone = input('c');
	readonly label = input('');
	/** A word in the middle instead of the share ("52d", "3.1", "1/8", "—"). */
	readonly text = input<string | null>(null);
	/** Its width and height in pixels. */
	readonly size = input(48);
	protected readonly named = computed(() => {
		const t = this.text();
		return t === null ? `${this.label()} ${this.pct()}%` : `${t} ${this.label()}`;
	});
	protected readonly svg = computed<SafeHtml>(() =>
		// Built from a number, a known colour and escaped words only.
		this.sanitizer.bypassSecurityTrustHtml(
			ringSvg(this.pct(), this.tone(), this.label(), this.text(), this.size()),
		),
	);
}
