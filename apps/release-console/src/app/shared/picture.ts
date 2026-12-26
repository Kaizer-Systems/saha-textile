import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';

import { CONSOLE_API } from '../data/console-api';

import type { Person } from '@saha-textile/release-console-contracts';

/** The console's own five lights, one per account. */
const NEON = ['#5ed6ff', '#5dffa8', '#ffb547', '#ff4fd8', '#9b7bff'];
/** Of 100: a cell's side, and the room around the 5 × 5 pattern. */
const CELL = 12;
const EDGE = 20;

/** Two 32-bit numbers from an account's id, every bit of them moved by every letter of it. */
function hashOf(seed: string): [number, number] {
	let a = 0xdeadbeef;
	let b = 0x41c6ce57;
	for (const letter of seed) {
		const c = letter.charCodeAt(0);
		a = Math.imul(a ^ c, 2654435761);
		b = Math.imul(b ^ c, 1597334677);
	}
	a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
	b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
	return [a >>> 0, b >>> 0];
}

/** An account's default picture: a 5 × 5 pattern, its left half mirrored, in one colour; the same for the same id. */
export function patternOf(seed: string): { ink: string; cells: { x: number; y: number }[] } {
	const [shape, colour] = hashOf(seed);
	const cells: { x: number; y: number }[] = [];
	for (let column = 0; column < 3; column += 1)
		for (let row = 0; row < 5; row += 1)
			if ((shape >>> (column * 5 + row)) & 1)
				for (const at of new Set([column, 4 - column]))
					cells.push({ x: EDGE + at * CELL, y: EDGE + row * CELL });
	return { ink: NEON[colour % NEON.length] as string, cells };
}

/**
 * A person's round picture (brief "Console Sign-in and Access"): their own photo, else the pattern of their account,
 * drawn here (no outside service). `ring` is the sign-in's and Profile's glow; everywhere else it has a thin edge.
 */
@Component({
	selector: 'rc-picture',
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { role: 'img', '[attr.aria-label]': 'label()', '[style]': 'style()' },
	template: `
		@if (photo(); as src) {
			<img
				alt=""
				style="display: block; width: 100%; height: 100%; object-fit: cover"
				[src]="src"
				(error)="missing.set(src)"
			/>
		} @else {
			<svg
				viewBox="0 0 100 100"
				width="100%"
				height="100%"
				aria-hidden="true"
			>
				<rect
					width="100"
					height="100"
					fill="#0b1b2b"
				/>
				<g
					shape-rendering="crispEdges"
					[attr.fill]="pattern().ink"
				>
					@for (c of pattern().cells; track $index) {
						<rect
							[attr.x]="c.x"
							[attr.y]="c.y"
							[attr.width]="side"
							[attr.height]="side"
						/>
					}
				</g>
			</svg>
		}
	`,
})
export class Picture {
	readonly person = input.required<Person>();
	readonly size = input(30);
	readonly ring = input(false);
	/** A cell reaches a little into its neighbour, so no line shows between two of them. */
	protected readonly side = CELL + 0.3;
	/** The photo that did not load: the pattern takes its place. */
	protected readonly missing = signal('');
	protected readonly photo = computed(() => {
		const { id, photo } = this.person();
		const src = id && photo ? `${CONSOLE_API}/api/accounts/${id}/photo/${photo}` : '';
		return src === this.missing() ? '' : src;
	});
	protected readonly pattern = computed(() => patternOf(this.person().id ?? ''));
	protected readonly label = computed(() =>
		this.person().name ? `${this.person().name}'s picture` : 'Your picture',
	);
	protected readonly style = computed(
		() =>
			`display:block;flex:none;width:${this.size()}px;height:${this.size()}px;border-radius:50%;overflow:hidden;line-height:0;box-shadow:${
				this.ring()
					? '0 0 0 1px rgba(94,214,255,.45),0 0 0 6px rgba(94,214,255,.08),0 0 34px -8px #5ed6ff'
					: '0 0 0 1px rgba(94,214,255,.35)'
			}`,
	);
}
