import { Pipe, PipeTransform } from '@angular/core';

/** Where the edge between two of `count` equal slices leaves the centre, clockwise from 12 o'clock, past the circle. */
function edge(at: number, count: number): string {
	const angle = (at / count) * 2 * Math.PI;
	const place = (value: number) => Number(value.toFixed(2));
	return `${place(22 + 32 * Math.sin(angle))} ${place(22 - 32 * Math.cos(angle))}`;
}

/**
 * What the round swatch of a value of several colours shows over its first one: two colours meet at a "/" line, the
 * first top left; three and four are equal slices from the top, clockwise. A thin white line stands between them. One
 * colour needs nothing. The admin draws the same (its own `swatchFill`): both are held to
 * `scripts/test-support/swatch-cases.json`.
 */
@Pipe({ name: 'swatchFill' })
export class SwatchFillPipe implements PipeTransform {
	transform(first: string | null | undefined, more: readonly string[] = []): string | null {
		if (!first || !more.length) return null;
		const colours = [first, ...more];
		const two = colours.length === 2;
		const shapes = two
			? ['M0 0H44V44H0Z', 'M44 0V44H0Z']
			: colours.map((_, at) => `M22 22L${edge(at, colours.length)}A32 32 0 0 1 ${edge(at + 1, colours.length)}Z`);
		const lines = two ? 'M44 0L0 44' : colours.map((_, at) => `M22 22L${edge(at, colours.length)}`).join('');
		const slices = shapes.map((shape, at) => `<path fill="${colours[at]}" d="${shape}"/>`).join('');
		const drawing = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 44 44">${slices}<path stroke="#fff" stroke-width="1.6" d="${lines}"/></svg>`;
		return `url("data:image/svg+xml,${encodeURIComponent(drawing)}")`;
	}
}
