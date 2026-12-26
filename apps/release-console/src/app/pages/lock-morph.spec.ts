import { afterEach, describe, expect, it, vi } from 'vitest';

import { calm, enterSecondStep, leaveFirstStep } from './lock-morph';

interface Moved {
	el: Element;
	frames: Keyframe[];
	options: KeyframeAnimationOptions;
	cancel: ReturnType<typeof vi.fn>;
}
let moved: Moved[] = [];

/** jsdom has no animations: this one notes what was asked for, and is over at once. */
function animations(): void {
	moved = [];
	HTMLElement.prototype.animate = function (this: HTMLElement, frames, options) {
		const cancel = vi.fn();
		moved.push({ el: this, frames: frames as Keyframe[], options: options as KeyframeAnimationOptions, cancel });
		return { finished: Promise.resolve(), cancel } as unknown as Animation;
	};
}
const place = (el: HTMLElement, left: number, top: number, width: number, height: number) =>
	(el.getBoundingClientRect = () => ({ left, top, width, height }) as DOMRect);

function card(height = '300px') {
	const el = document.createElement('form');
	el.style.height = height;
	el.innerHTML =
		'<b data-keep>RELEASE CONSOLE</b><div class="fld"><input /></div><button>Continue</button><span data-rise></span><span class="pinbox"><i></i><i></i></span>';
	document.body.append(el);
	place(el, 100, 50, 460, 300);
	return el;
}

afterEach(() => {
	document.body.replaceChildren();
	delete (HTMLElement.prototype as Partial<HTMLElement>).animate;
	vi.unstubAllGlobals();
});

describe('the sign-in card’s movement', () => {
	it('is left out with reduced motion, and in a browser that cannot animate', async () => {
		const el = card();
		const box = el.querySelector('input') as HTMLInputElement;
		expect(calm(el)).toBe(true);
		expect(await leaveFirstStep(el, box)).toBeNull();
		animations();
		expect(calm(el)).toBe(false);
		vi.stubGlobal('matchMedia', () => ({ matches: true }));
		expect(calm(el)).toBe(true);
		expect(moved).toEqual([]);
	});

	it('fades everything but the console’s name and the box, and notes where the box was', async () => {
		animations();
		const el = card();
		const box = el.querySelector('input') as HTMLInputElement;
		place(box, 130, 120, 400, 44);
		const start = await leaveFirstStep(el, box);
		expect(start?.box).toEqual({ left: 30, top: 70, width: 400, height: 44 });
		expect(start?.height).toBe('300px');
		expect(moved.map((m) => [m.el.className || m.el.tagName, m.frames[1]?.['opacity']])).toEqual([
			['fld', 1],
			['BUTTON', 0],
			['SPAN', 0],
			['pinbox', 0],
		]);
	});

	it('turns the box into the picture, lets the PIN rise in, and grows the card only when it is taller', async () => {
		for (const [height, grows] of [
			['420px', true],
			['300px', false],
		] as const) {
			animations();
			const el = card(height);
			const picture = document.createElement('div');
			el.append(picture);
			place(picture, 280, 100, 96, 96);
			const hidden = { cancel: vi.fn() };
			await enterSecondStep(el, picture, {
				box: { left: 30, top: 70, width: 400, height: 44 },
				height: '300px',
				hidden: [hidden as unknown as Animation],
			});
			expect(hidden.cancel).toHaveBeenCalled();
			const rises = moved.filter((m) => m.frames[0]?.['transform'] === 'translateY(10px)');
			expect(rises.map((m) => m.options.delay)).toEqual([200, 232, 264]);
			expect(moved.some((m) => m.el === el)).toBe(grows);
			const circle = moved.at(-1) as Moved;
			expect(circle.frames[0]).toMatchObject({ left: '30px', width: '400px', borderRadius: '11px' });
			expect(circle.frames[1]).toMatchObject({ left: '180px', top: '50px', width: '96px', borderRadius: '50%' });
			expect(circle.el.isConnected).toBe(false);
			el.remove();
		}
	});
});
