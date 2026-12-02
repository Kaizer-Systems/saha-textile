/**
 * The signature picker's picture and box (payroll documents brief PD6, revisions 4–6, approved 2 Dec 2026): a wide
 * 3 : 1 box of fixed size over a picture that moves and zooms under it. Dragging the picture pans it; dragging the box
 * moves the box; a press that moves less than 4 px is a click and centres the box there. The box always stays in the
 * frame and over the picture. Frame sizes are CSS pixels; the picture's are its own.
 */

/** What is saved: 900 × 300 px. */
export const CUT = { width: 900, height: 300 } as const;
export const ZOOM_MAX = 6;
/** Under this many pixels of movement a press is a click. */
export const CLICK_PX = 4;
/** The box's width as a share of the frame's. */
const BOX_SHARE = 0.58;

const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high);

export class CutView {
	frameWidth = 0;
	frameHeight = 0;
	boxWidth = 0;
	boxHeight = 0;
	boxX = 0;
	boxY = 0;
	pictureX = 0;
	pictureY = 0;
	zoom = 1;
	zoomMin = 1;
	private fit = 1;

	constructor(
		readonly width: number,
		readonly height: number,
	) {}

	/** Screen pixels per picture pixel. */
	get scale(): number {
		return this.fit * this.zoom;
	}

	/** Sizes the box for a frame; the zoom never lets the picture be smaller than the box. */
	measure(frameWidth: number, frameHeight: number): void {
		this.frameWidth = frameWidth;
		this.frameHeight = frameHeight;
		this.boxWidth = Math.round(frameWidth * BOX_SHARE);
		this.boxHeight = Math.round(this.boxWidth / 3);
		this.fit = Math.min(frameWidth / this.width, frameHeight / this.height);
		this.zoomMin = Math.max(1, this.boxWidth / (this.width * this.fit), this.boxHeight / (this.height * this.fit));
		this.zoom = clamp(this.zoom, this.zoomMin, ZOOM_MAX);
	}

	/** The box's centre at a frame point, over a picture point. */
	place(centreX: number, centreY: number, pictureX: number, pictureY: number): void {
		this.boxX = centreX - this.boxWidth / 2;
		this.boxY = centreY - this.boxHeight / 2;
		this.pictureX = centreX - pictureX * this.scale;
		this.pictureY = centreY - pictureY * this.scale;
		this.boxX = clamp(this.boxX, 0, this.frameWidth - this.boxWidth);
		this.boxY = clamp(this.boxY, 0, this.frameHeight - this.boxHeight);
		this.keepPicture();
	}

	/** A new frame size keeps the box over the same spot of the picture. */
	resize(frameWidth: number, frameHeight: number): void {
		const [x, y] = this.centre();
		const shareX = x / this.frameWidth;
		const shareY = y / this.frameHeight;
		const [pictureX, pictureY] = this.pictureAt(x, y);
		this.measure(frameWidth, frameHeight);
		this.place(shareX * frameWidth, shareY * frameHeight, pictureX, pictureY);
	}

	centre(): [number, number] {
		return [this.boxX + this.boxWidth / 2, this.boxY + this.boxHeight / 2];
	}

	pictureAt(x: number, y: number): [number, number] {
		return [(x - this.pictureX) / this.scale, (y - this.pictureY) / this.scale];
	}

	onBox(x: number, y: number): boolean {
		return x >= this.boxX && x <= this.boxX + this.boxWidth && y >= this.boxY && y <= this.boxY + this.boxHeight;
	}

	/** Moves the box; it stops at the frame's edge and the picture's. */
	moveBox(x: number, y: number): void {
		const right = this.pictureX + this.width * this.scale;
		const bottom = this.pictureY + this.height * this.scale;
		this.boxX = clamp(x, Math.max(0, this.pictureX), Math.min(this.frameWidth, right) - this.boxWidth);
		this.boxY = clamp(y, Math.max(0, this.pictureY), Math.min(this.frameHeight, bottom) - this.boxHeight);
	}

	/** Moves the picture; it stops when its edge reaches the box. */
	movePicture(x: number, y: number): void {
		this.pictureX = x;
		this.pictureY = y;
		this.keepPicture();
	}

	/** A click: the box's centre goes to that point. */
	centreAt(x: number, y: number): void {
		this.moveBox(x - this.boxWidth / 2, y - this.boxHeight / 2);
	}

	/** Zooms keeping the picture point under (x, y) where it is. */
	zoomTo(zoom: number, x: number, y: number): void {
		const [pictureX, pictureY] = this.pictureAt(x, y);
		this.zoom = clamp(zoom, this.zoomMin, ZOOM_MAX);
		this.pictureX = x - pictureX * this.scale;
		this.pictureY = y - pictureY * this.scale;
		this.keepPicture();
	}

	/** The part of the picture under the box, in the picture's own pixels. */
	cut(): { x: number; y: number; width: number; height: number } {
		return {
			x: (this.boxX - this.pictureX) / this.scale,
			y: (this.boxY - this.pictureY) / this.scale,
			width: this.boxWidth / this.scale,
			height: this.boxHeight / this.scale,
		};
	}

	/** Fewer than 900 of the picture's pixels across: the saved signature would print soft. */
	soft(): boolean {
		return this.cut().width < CUT.width;
	}

	private keepPicture(): void {
		this.pictureX = clamp(this.pictureX, this.boxX + this.boxWidth - this.width * this.scale, this.boxX);
		this.pictureY = clamp(this.pictureY, this.boxY + this.boxHeight - this.height * this.scale, this.boxY);
	}
}

/** Near-white turns clear and ink stays, so only the ink prints (PD-D6). */
export function clearPaper(data: Uint8ClampedArray): void {
	for (let at = 0; at < data.length; at += 4) {
		const light = 0.299 * Number(data[at]) + 0.587 * Number(data[at + 1]) + 0.114 * Number(data[at + 2]);
		data[at + 3] = Math.round(clamp((205 - light) / 70, 0, 1) * 255);
	}
}
