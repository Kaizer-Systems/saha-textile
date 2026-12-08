import { describe, expect, it } from 'vitest';

import { CUT, CutView, ZOOM_MAX, clearPaper } from './cut-view';

/** The signature picker's rules (payroll documents brief PD6, revisions 4–6): a wide box over a moving picture. */
describe('the signature picker’s picture and box', () => {
	/** A 2400 × 1800 photo in a 600 × 450 frame: it fits at a quarter of its size. */
	const view = (zoom = 1.3) => {
		const v = new CutView(2400, 1800);
		v.zoom = zoom;
		v.measure(600, 450);
		v.place(300, 225, 1200, 900);
		return v;
	};

	it('sizes a wide 3 : 1 box from the frame, and never lets the picture be smaller than it', () => {
		const v = view();
		expect([v.boxWidth, v.boxHeight]).toEqual([348, 116]);
		expect(v.scale).toBeCloseTo(0.25 * 1.3);
		expect(v.centre()).toEqual([300, 225]);
		// A thin picture: the smallest zoom still covers the box.
		const thin = new CutView(1000, 4000);
		thin.measure(600, 450);
		expect(thin.zoomMin).toBeGreaterThan(1);
		expect(thin.zoom).toBe(thin.zoomMin);
		expect(CUT).toEqual({ width: 900, height: 300 });
	});

	it('drags the box, stopping at the frame and the picture, and centres it on a click', () => {
		const v = view();
		v.moveBox(-50, -50);
		expect([v.boxX, v.boxY]).toEqual([Math.max(0, v.pictureX), Math.max(0, v.pictureY)]);
		v.moveBox(10_000, 10_000);
		expect(v.boxX + v.boxWidth).toBeLessThanOrEqual(600);
		expect(v.boxY + v.boxHeight).toBeLessThanOrEqual(450);
		v.centreAt(300, 200);
		expect(v.centre()).toEqual([300, 200]);
		expect(v.onBox(300, 200)).toBe(true);
		expect(v.onBox(5, 5)).toBe(false);
	});

	it('drags the picture until its edge reaches the box', () => {
		const v = view(2);
		v.movePicture(10_000, 10_000);
		expect(v.pictureX).toBe(v.boxX);
		expect(v.pictureY).toBe(v.boxY);
		v.movePicture(-10_000, -10_000);
		expect(v.pictureX + v.width * v.scale).toBe(v.boxX + v.boxWidth);
	});

	it('zooms around a point, within its limits, and says when the cut would print soft', () => {
		const v = view();
		const before = v.pictureAt(300, 225);
		v.zoomTo(2, 300, 225);
		expect(v.pictureAt(300, 225)[0]).toBeCloseTo(before[0]);
		v.zoomTo(100, 300, 225);
		expect(v.zoom).toBe(ZOOM_MAX);
		expect(v.soft()).toBe(true);
		v.zoomTo(0, 300, 225);
		expect(v.zoom).toBe(v.zoomMin);
		expect(v.soft()).toBe(false);
		const cut = v.cut();
		expect(cut.width / cut.height).toBeCloseTo(3);
	});

	it('keeps the box over the same spot when the frame changes size', () => {
		const v = view();
		v.centreAt(250, 200);
		const spot = v.pictureAt(...v.centre());
		v.resize(300, 225);
		expect(v.pictureAt(...v.centre())[0]).toBeCloseTo(spot[0], 0);
		expect(v.boxWidth).toBe(174);
	});

	it('makes near-white paper clear and keeps the ink', () => {
		const pixels = new Uint8ClampedArray([250, 248, 240, 255, 28, 42, 116, 255, 180, 180, 180, 255]);
		clearPaper(pixels);
		expect([pixels[3], pixels[7], pixels[11]]).toEqual([0, 255, 91]);
	});
});
