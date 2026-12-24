import type { Page } from '@playwright/test';

/**
 * What a page draws past the right edge of the screen, outermost pieces only, each with where it ends: nothing on a
 * page that fits.
 *
 * A piece counts when a person can see it and cannot reach all of it: one inside a box that scrolls sideways by itself
 * (a wide table, a row of tabs, a carousel) or that cuts its text short does not. The page itself is no such box: the
 * admin and the shop both hide what the page draws past its edge, so it is out of reach.
 */
export function pastTheScreen(page: Page): Promise<string[]> {
	return page.evaluate(() => {
		const width = document.documentElement.clientWidth;
		const own = (element: Element): string => {
			const classes = [...element.classList].filter((name) => !/^ng-/.test(name)).slice(0, 4);
			return `${element.tagName.toLowerCase()}${element.id ? `#${element.id}` : ''}${classes.map((name) => `.${name}`).join('')}`;
		};
		/** The box that keeps this piece in: its own scroll bar or its own cut, inside the screen. */
		const keptIn = (element: Element): boolean => {
			for (let box = element.parentElement; box && box !== document.body; box = box.parentElement) {
				if (getComputedStyle(box).overflowX !== 'visible' && box.getBoundingClientRect().right <= width + 1)
					return true;
				if (getComputedStyle(box).position === 'fixed') return false;
			}
			return false;
		};
		const past = [...document.body.querySelectorAll('*')].filter((element) => {
			const box = element.getBoundingClientRect();
			return (
				box.width > 1 &&
				box.height > 1 &&
				box.right > width + 1 &&
				element.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
				!keptIn(element)
			);
		});
		const outermost = past.filter((element) => !past.some((other) => other !== element && other.contains(element)));
		return outermost.map(
			(element) => `${own(element)} ends at ${Math.round(element.getBoundingClientRect().right)} of ${width}`,
		);
	});
}
