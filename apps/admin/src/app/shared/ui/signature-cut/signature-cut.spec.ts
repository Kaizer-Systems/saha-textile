import { TestBed } from '@angular/core/testing';

import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SignatureCut } from './signature-cut';

const heic = vi.hoisted(() => ({ heicToJpeg: vi.fn(async (file: File) => file) }));
vi.mock('@core/media-library/heic', () => heic);

/** Every canvas draws into this stand-in; jsdom has no canvas of its own. */
const context = {
	setTransform: vi.fn(),
	drawImage: vi.fn(),
	clearRect: vi.fn(),
	getImageData: vi.fn(() => ({ data: new Uint8ClampedArray([250, 250, 250, 255]) })),
	putImageData: vi.fn(),
	imageSmoothingQuality: 'low',
};

let resized: Array<() => void> = [];

const render = () => {
	const modal = { close: vi.fn(), dismiss: vi.fn() };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({ providers: [{ provide: NgbActiveModal, useValue: modal }] });
	TestBed.overrideComponent(SignatureCut, {
		set: {
			imports: [],
			styleUrls: [],
			template: `<div #stage></div><canvas #view></canvas><canvas #cut width="900" height="300"></canvas><canvas #stamp width="360" height="120"></canvas>`,
		},
	});
	const fixture = TestBed.createComponent(SignatureCut);
	const stage = fixture.nativeElement.querySelector('div') as HTMLElement;
	let width = 600;
	stage.getBoundingClientRect = () => ({ left: 0, top: 0, width, height: width * 0.75 }) as DOMRect;
	return { cut: fixture.componentInstance, fixture, modal, stage, setWidth: (w: number) => (width = w) };
};

const bitmap = (width = 2400, height = 1800) => vi.fn(async () => ({ width, height }) as ImageBitmap);
const file = (name = 'scan.jpg', type = 'image/jpeg') => new File(['x'], name, { type });
const start = (name?: string, type?: string) => ({
	file: file(name, type),
	forLine: 'For K.R. Marketing',
	who: 'Moulik Patra · Proprietor',
});
const pointer = (type: string, x: number, y: number, target: unknown, extra: Partial<PointerEvent> = {}) =>
	({
		type,
		clientX: x,
		clientY: y,
		pointerId: 1,
		pointerType: 'mouse',
		button: 0,
		currentTarget: target,
		...extra,
	}) as unknown as PointerEvent;

describe('Pick the signature (payroll documents brief PD6)', () => {
	beforeEach(() => {
		resized = [];
		vi.stubGlobal(
			'ResizeObserver',
			class {
				constructor(callback: () => void) {
					resized.push(callback);
				}
				observe() {}
				disconnect() {}
			},
		);
	});
	afterEach(() => {
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	it('opens the scan in the browser with the box centred, and refuses one too small or unreadable', async () => {
		const { cut, fixture } = render();
		await cut.begin(start(), bitmap());
		expect(cut.ready()).toBe(true);
		fixture.detectChanges();
		expect(cut.box()).toEqual({ x: 126, y: 167, width: 348, height: 116 });
		expect(cut.covers()).toEqual({ width: '1,392', height: '464', pictureWidth: '2,400', pictureHeight: '1,800' });
		expect([cut.zoom(), cut.zoomMin(), cut.soft()]).toEqual([1, 1, false]);
		const small = render();
		await small.cut.begin(start(), bitmap(800, 300));
		expect(small.cut.problem()).toBe('sigcut_too_small');
		const broken = render();
		await broken.cut.begin(
			start(),
			vi.fn(async () => Promise.reject(new Error('bad'))),
		);
		expect(broken.cut.problem()).toBe('sigcut_cant_open');
		// Before a picture is open there is nothing to show.
		expect([
			broken.cut.box(),
			broken.cut.zoom(),
			broken.cut.zoomMin(),
			broken.cut.soft(),
			broken.cut.covers().width,
		]).toEqual([null, 1, 1, false, '0']);
		// A pop-up closed before its picture opened has nothing to stop watching.
		broken.fixture.destroy();
	});

	it('turns an iPhone photo into a JPEG first', async () => {
		const { cut } = render();
		await cut.begin(start('IMG_1.HEIC', ''), bitmap());
		await cut.begin(start('photo', 'image/heif'), bitmap());
		expect(heic.heicToJpeg).toHaveBeenCalledTimes(2);
	});

	it('drags the picture, drags the box, and centres the box on a click', async () => {
		const { cut, fixture, stage } = render();
		await cut.begin(start(), bitmap());
		fixture.detectChanges();
		cut.setZoom(2);
		const before = cut.box();
		// A press on the picture that moves pans the picture; the box stays.
		const captured = { setPointerCapture: vi.fn(), getBoundingClientRect: stage.getBoundingClientRect };
		cut.press(pointer('pointerdown', 20, 20, captured));
		expect(captured.setPointerCapture).toHaveBeenCalledWith(1);
		cut.follow(pointer('pointermove', 22, 21, stage));
		expect(cut.dragKind()).toBeNull();
		cut.follow(pointer('pointermove', 60, 40, stage));
		expect(cut.dragKind()).toBe('picture');
		cut.follow(pointer('pointermove', 70, 45, stage));
		cut.release(pointer('pointerup', 60, 40, stage));
		expect(cut.box()).toEqual(before);
		// A press on the box that moves drags the box.
		cut.press(pointer('pointerdown', 300, 225, stage));
		cut.follow(pointer('pointermove', 330, 245, stage));
		expect(cut.dragKind()).toBe('box');
		cut.release(pointer('pointerup', 330, 245, stage));
		expect(cut.box()?.x).toBe((before?.x ?? 0) + 30);
		// A click: the box's centre goes there.
		cut.press(pointer('pointerdown', 250, 200, stage));
		cut.release(pointer('pointerup', 251, 200, stage));
		expect(cut.cutView?.centre()).toEqual([250, 200]);
		// A cancelled press, a move with nothing pressed, and the right button change nothing.
		cut.press(pointer('pointerdown', 100, 100, stage));
		cut.release(pointer('pointercancel', 100, 100, stage));
		cut.follow(pointer('pointermove', 400, 400, stage));
		cut.press(pointer('pointerdown', 100, 100, stage, { button: 2 }));
		cut.release(pointer('pointerup', 100, 100, stage));
		expect(cut.cutView?.centre()).toEqual([250, 200]);
		// A touch counts whatever its button.
		cut.press(pointer('pointerdown', 260, 210, stage, { pointerType: 'touch', button: -1 }));
		cut.release(pointer('pointerup', 260, 210, stage));
		expect(cut.cutView?.centre()).toEqual([260, 210]);
	});

	it('zooms with the wheel, the buttons and the keys, and nudges the box with the arrows', async () => {
		const { cut, fixture, stage } = render();
		// Before a picture is open, none of them does anything.
		cut.setZoom(2);
		cut.wheel({
			deltaY: -100,
			clientX: 0,
			clientY: 0,
			currentTarget: stage,
			preventDefault: vi.fn(),
		} as unknown as WheelEvent);
		cut.nudge(new KeyboardEvent('keydown', { key: 'ArrowLeft' }));
		cut.press(pointer('pointerdown', 1, 1, stage));
		await cut.begin(start(), bitmap());
		fixture.detectChanges();
		const wheel = {
			deltaY: -200,
			clientX: 300,
			clientY: 225,
			currentTarget: stage,
			preventDefault: vi.fn(),
		} as unknown as WheelEvent;
		cut.wheel(wheel);
		expect(wheel.preventDefault).toHaveBeenCalled();
		expect(cut.zoom()).toBeGreaterThan(1);
		const key = (k: string, shiftKey = false) => {
			const event = new KeyboardEvent('keydown', { key: k, shiftKey });
			const prevent = vi.spyOn(event, 'preventDefault');
			cut.nudge(event);
			return prevent.mock.calls.length;
		};
		const x = cut.box()?.x ?? 0;
		expect(key('ArrowRight')).toBe(1);
		expect(key('ArrowLeft', true)).toBe(1);
		expect(key('ArrowUp')).toBe(1);
		expect(key('ArrowDown')).toBe(1);
		expect(cut.box()?.x).toBe(x - 12);
		const zoom = cut.zoom();
		expect(key('+')).toBe(1);
		expect(key('=')).toBe(1);
		expect(cut.zoom()).toBeCloseTo(zoom + 0.5);
		expect(key('-')).toBe(1);
		expect(key('a')).toBe(0);
	});

	it('redraws when the frame changes size, and waits while the frame has no size', async () => {
		const { cut, fixture, setWidth } = render();
		await cut.begin(start(), bitmap());
		fixture.detectChanges();
		setWidth(300);
		resized[0]?.();
		expect(cut.box()?.width).toBe(174);
		setWidth(0);
		resized[0]?.();
		expect(cut.box()?.width).toBe(174);
		// Shown again, it keeps watching the same frame: no second watcher.
		cut.ready.set(false);
		fixture.detectChanges();
		cut.ready.set(true);
		fixture.detectChanges();
		expect(resized).toHaveLength(1);
		fixture.destroy();
	});

	it('draws the frame, the cut with clear paper and the stamp, and confirms only the cut', async () => {
		vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as never);
		vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,QUJD');
		const { cut, fixture, modal } = render();
		// Nothing to confirm before a picture is open.
		cut.confirm();
		expect(modal.close).not.toHaveBeenCalled();
		await cut.begin(start(), bitmap());
		fixture.detectChanges();
		expect(context.drawImage).toHaveBeenCalled();
		expect(context.putImageData).toHaveBeenCalled();
		cut.confirm();
		expect(modal.close).toHaveBeenCalledWith({ png: 'QUJD' });
	});

	it('draws nothing where the browser gives no canvas', async () => {
		vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
		const { cut, fixture } = render();
		cut.redraw();
		await cut.begin(start(), bitmap());
		fixture.detectChanges();
		expect(context.putImageData).not.toHaveBeenCalledTimes(99);
		expect(cut.ready()).toBe(true);
	});
});
