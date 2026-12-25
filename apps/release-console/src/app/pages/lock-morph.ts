import { zoomOf } from '../kit/dialog';

/** Reduced motion, or a browser that cannot animate: the card simply changes. */
export const calm = (el: Element): boolean =>
	typeof el.animate !== 'function' || !!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

const EASE = 'cubic-bezier(.2,.8,.2,1)';
/** The parts that stay on the card through both steps: the console's mark and name. */
const KEPT = '[data-keep]';

interface Place {
	left: number;
	top: number;
	width: number;
	height: number;
}
/** Where a part sits on the card, in the card's own pixels (the phone app is drawn larger than its pixels). */
function placeOf(el: Element, card: HTMLElement): Place {
	const zoom = zoomOf(card);
	const r = el.getBoundingClientRect();
	const c = card.getBoundingClientRect();
	return {
		left: (r.left - c.left) / zoom - card.clientLeft,
		top: (r.top - c.top) / zoom - card.clientTop,
		width: r.width / zoom,
		height: r.height / zoom,
	};
}
const at = (p: Place): Keyframe => ({
	left: `${p.left}px`,
	top: `${p.top}px`,
	width: `${p.width}px`,
	height: `${p.height}px`,
});

/** The first step as it was: where its box was, how tall the card was, and the animations that hid the rest of it. */
export interface MorphStart {
	box: Place;
	height: string;
	hidden: Animation[];
}

/** The email or login ID is known: everything on the card but its box fades, before the second step is drawn. */
export async function leaveFirstStep(card: HTMLElement, box: HTMLElement): Promise<MorphStart | null> {
	if (calm(card)) return null;
	const start: MorphStart = { box: placeOf(box, card), height: getComputedStyle(card).height, hidden: [] };
	start.hidden = [...card.children]
		.filter((el) => !el.matches(KEPT))
		.map((el) =>
			el.animate([{ opacity: 1 }, { opacity: el.contains(box) ? 1 : 0 }], {
				duration: 120,
				easing: EASE,
				fill: 'both',
			}),
		);
	await Promise.allSettled(start.hidden.map((a) => a.finished));
	return start;
}

/**
 * The second step is drawn: the box closes into a circle, the circle becomes the picture, and the PIN boxes rise in one
 * after another, in about 0.6 seconds.
 */
export async function enterSecondStep(card: HTMLElement, picture: HTMLElement, start: MorphStart): Promise<void> {
	for (const a of start.hidden) a.cancel();
	const height = getComputedStyle(card).height;
	const to = at(placeOf(picture, card));
	const circle = document.createElement('span');
	circle.style.cssText =
		'position:absolute;z-index:3;box-sizing:border-box;border:1px solid var(--c);background:rgba(0,0,0,.35);box-shadow:0 0 0 3px rgba(94,214,255,.16),0 0 34px -8px #5ed6ff';
	card.append(circle);
	card.querySelectorAll('[data-rise], .pinbox i').forEach((el, i) =>
		el.animate(
			[
				{ opacity: 0, transform: 'translateY(10px)' },
				{ opacity: 1, transform: 'none' },
			],
			{ duration: 260, delay: 200 + i * 32, easing: EASE, fill: 'backwards' },
		),
	);
	// The phone's card is the whole screen: only a desktop's grows.
	if (height !== start.height)
		card.animate(
			[
				{ height: start.height, overflow: 'hidden', alignContent: 'start' },
				{ height, overflow: 'hidden', alignContent: 'start' },
			],
			{ duration: 340, easing: EASE },
		);
	picture.animate([{ opacity: 0 }, { opacity: 0, offset: 0.7 }, { opacity: 1 }], { duration: 460, easing: EASE });
	const closing = circle.animate(
		[
			{ ...at(start.box), borderRadius: '11px', opacity: 1 },
			{ ...to, borderRadius: '50%', opacity: 1, offset: 0.78 },
			{ ...to, borderRadius: '50%', opacity: 0 },
		],
		{ duration: 460, easing: EASE, fill: 'both' },
	);
	await Promise.allSettled([closing.finished]);
	circle.remove();
}
