import {
	Component,
	DestroyRef,
	ElementRef,
	computed,
	effect,
	inject,
	signal,
	untracked,
	viewChild,
} from '@angular/core';

import { TranslocoModule } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';

import { heicToJpeg } from '@core/media-library/heic';

import { CLICK_PX, CUT, CutView, ZOOM_MAX, clearPaper } from './cut-view';

/** What the picker was opened for: the scan, and how the stamp's line reads on this document. */
export interface SignatureCutStart {
	file: File;
	/** "For K.R. Marketing" above a seller's signature line; empty for a payroll document's. */
	forLine: string;
	/** The signatory and their designation, under the line. */
	who: string;
}

/** The picker's answer: the cut as a base64 PNG, 900 × 300 px with clear paper. */
export interface SignatureCutResult {
	png: string;
}

/** A picture's pixels the picker works on: a phone photo, a scan, or one turned from HEIC. */
interface Picture {
	source: CanvasImageSource;
	width: number;
	height: number;
}

const isHeic = (file: File) => /image\/hei[cf]/i.test(file.type) || /\.(heic|heif)$/i.test(file.name);

/**
 * Pick the signature (payroll documents brief PD6, revisions 4–6, approved 2 Dec 2026): the scan shows in the browser
 * and nothing is uploaded; the picture moves and zooms under a wide box; Confirm cuts out only the box at 900 × 300
 * with the paper made clear. Beside it, the file that will be saved and how it stamps on the document.
 */
@Component({
	selector: 'app-signature-cut',
	templateUrl: './signature-cut.html',
	styleUrls: ['./signature-cut.scss'],
	imports: [TranslocoModule],
})
export class SignatureCut {
	readonly modal = inject(NgbActiveModal);
	private readonly destroyRef = inject(DestroyRef);

	private readonly stage = viewChild<ElementRef<HTMLElement>>('stage');
	private readonly view = viewChild<ElementRef<HTMLCanvasElement>>('view');
	private readonly cutCanvas = viewChild<ElementRef<HTMLCanvasElement>>('cut');
	private readonly stampCanvas = viewChild<ElementRef<HTMLCanvasElement>>('stamp');

	readonly start$ = signal<SignatureCutStart | null>(null);
	readonly problem = signal<string | null>(null);
	readonly ready = signal(false);
	/** Bumped on every move, so the box, the zoom and the readout redraw. */
	private readonly tick = signal(0);
	readonly dragKind = signal<'box' | 'picture' | null>(null);
	readonly zoomMax = ZOOM_MAX;

	private picture: Picture | null = null;
	cutView: CutView | null = null;
	private drag: {
		kind: 'box' | 'picture';
		x: number;
		y: number;
		fromX: number;
		fromY: number;
		moved: boolean;
	} | null = null;
	private observer: ResizeObserver | null = null;

	readonly box = computed(() => {
		this.tick();
		const v = this.cutView;
		return v ? { x: v.boxX, y: v.boxY, width: v.boxWidth, height: v.boxHeight } : null;
	});
	readonly zoom = computed(() => (this.tick(), this.cutView?.zoom ?? 1));
	readonly zoomMin = computed(() => (this.tick(), this.cutView?.zoomMin ?? 1));
	readonly covers = computed(() => {
		this.tick();
		const cut = this.cutView?.cut();
		return {
			width: Math.round(cut?.width ?? 0).toLocaleString('en-IN'),
			height: Math.round(cut?.height ?? 0).toLocaleString('en-IN'),
			pictureWidth: (this.picture?.width ?? 0).toLocaleString('en-IN'),
			pictureHeight: (this.picture?.height ?? 0).toLocaleString('en-IN'),
		};
	});
	readonly soft = computed(() => (this.tick(), this.cutView?.soft() ?? false));

	constructor() {
		this.destroyRef.onDestroy(() => this.observer?.disconnect());
		// The frame appears once the picture is open; it is watched from then on.
		effect(() => {
			const stage = this.stage();
			if (stage && this.ready() && !this.observer)
				untracked(() => this.watch(stage.nativeElement, this.cutView as CutView));
		});
	}

	/** Opens a picture; a HEIC photo is turned into a JPEG in the browser first. Nothing is sent anywhere. */
	async begin(
		start: SignatureCutStart,
		decode: (file: Blob) => Promise<ImageBitmap> = createImageBitmap,
	): Promise<void> {
		this.start$.set(start);
		try {
			const file = isHeic(start.file) ? await heicToJpeg(start.file) : start.file;
			const bitmap = await decode(file);
			if (bitmap.width < CUT.width || bitmap.height < CUT.height) {
				this.problem.set('sigcut_too_small');
				return;
			}
			this.picture = { source: bitmap, width: bitmap.width, height: bitmap.height };
			this.cutView = new CutView(bitmap.width, bitmap.height);
			this.ready.set(true);
		} catch {
			this.problem.set('sigcut_cant_open');
		}
	}

	/** The frame's size sets the box; a new size keeps the box over the same spot. */
	private watch(stage: HTMLElement, view: CutView): void {
		const fit = () => {
			const { width, height } = stage.getBoundingClientRect();
			if (!width) return;
			if (!view.frameWidth) {
				view.measure(width, height);
				view.place(width / 2, height / 2, view.width / 2, view.height / 2);
			} else view.resize(width, height);
			this.redraw();
		};
		this.observer = new ResizeObserver(fit);
		this.observer.observe(stage);
		fit();
	}

	/** Where on the frame an event happened; the frame is the element listening. */
	private point(event: Event & { clientX: number; clientY: number }): [number, number] {
		const frame = (event.currentTarget as HTMLElement).getBoundingClientRect();
		return [event.clientX - frame.left, event.clientY - frame.top];
	}

	/** A press on the box will move the box; anywhere else, the picture. */
	press(event: PointerEvent): void {
		if (!this.cutView || (event.pointerType === 'mouse' && event.button !== 0)) return;
		(event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
		const [x, y] = this.point(event);
		const box = this.cutView.onBox(x, y);
		this.drag = {
			kind: box ? 'box' : 'picture',
			x,
			y,
			fromX: box ? this.cutView.boxX : this.cutView.pictureX,
			fromY: box ? this.cutView.boxY : this.cutView.pictureY,
			moved: false,
		};
	}

	follow(event: PointerEvent): void {
		const drag = this.drag;
		if (!drag) return;
		const view = this.cutView as CutView;
		const [x, y] = this.point(event);
		const dx = x - drag.x;
		const dy = y - drag.y;
		if (!drag.moved) {
			if (Math.hypot(dx, dy) < CLICK_PX) return;
			drag.moved = true;
			this.dragKind.set(drag.kind);
		}
		if (drag.kind === 'box') view.moveBox(drag.fromX + dx, drag.fromY + dy);
		else view.movePicture(drag.fromX + dx, drag.fromY + dy);
		this.redraw();
	}

	/** Let go: a press that hardly moved is a click, and the box centres there. */
	release(event: PointerEvent): void {
		const drag = this.drag;
		this.drag = null;
		this.dragKind.set(null);
		if (!drag || drag.moved || event.type !== 'pointerup') return;
		(this.cutView as CutView).centreAt(drag.x, drag.y);
		this.redraw();
	}

	/** The wheel and a trackpad pinch zoom at the pointer. */
	wheel(event: WheelEvent): void {
		if (!this.cutView) return;
		event.preventDefault();
		const [x, y] = this.point(event);
		this.cutView.zoomTo(this.cutView.zoom * Math.exp(-event.deltaY * 0.0025), x, y);
		this.redraw();
	}

	/** The − and + buttons and the slider zoom around the box's centre. */
	setZoom(value: number): void {
		if (!this.cutView) return;
		this.cutView.zoomTo(value, ...this.cutView.centre());
		this.redraw();
	}

	/** Arrow keys move the box (Shift for bigger steps); + and − zoom. */
	nudge(event: KeyboardEvent): void {
		const view = this.cutView;
		if (!view) return;
		const step = event.shiftKey ? 16 : 4;
		const moves: Record<string, [number, number]> = {
			ArrowLeft: [-step, 0],
			ArrowRight: [step, 0],
			ArrowUp: [0, -step],
			ArrowDown: [0, step],
		};
		const move = moves[event.key];
		if (move) view.moveBox(view.boxX + move[0], view.boxY + move[1]);
		else if (event.key === '+' || event.key === '=') view.zoomTo(view.zoom + 0.25, ...view.centre());
		else if (event.key === '-') view.zoomTo(view.zoom - 0.25, ...view.centre());
		else return;
		event.preventDefault();
		this.redraw();
	}

	/** Draws the frame, the cut with clear paper and the stamp, and moves the box. */
	redraw(): void {
		this.tick.update((n) => n + 1);
		const view = this.cutView;
		const picture = this.picture;
		const canvas = this.view()?.nativeElement;
		const cutCanvas = this.cutCanvas()?.nativeElement;
		if (!view || !picture || !canvas || !cutCanvas) return;
		const dpr = window.devicePixelRatio;
		canvas.width = Math.round(view.frameWidth * dpr);
		canvas.height = Math.round(view.frameHeight * dpr);
		const g = canvas.getContext('2d');
		if (g) {
			g.setTransform(dpr * view.scale, 0, 0, dpr * view.scale, dpr * view.pictureX, dpr * view.pictureY);
			g.imageSmoothingQuality = 'high';
			g.drawImage(picture.source, 0, 0);
		}
		const cut = view.cut();
		const c = cutCanvas.getContext('2d', { willReadFrequently: true });
		if (c) {
			c.clearRect(0, 0, CUT.width, CUT.height);
			c.imageSmoothingQuality = 'high';
			c.drawImage(picture.source, cut.x, cut.y, cut.width, cut.height, 0, 0, CUT.width, CUT.height);
			const pixels = c.getImageData(0, 0, CUT.width, CUT.height);
			clearPaper(pixels.data);
			c.putImageData(pixels, 0, 0);
		}
		const stamp = this.stampCanvas()?.nativeElement;
		const s = stamp?.getContext('2d');
		if (stamp && s) {
			s.clearRect(0, 0, stamp.width, stamp.height);
			s.drawImage(cutCanvas, 0, 0, stamp.width, stamp.height);
		}
	}

	/** Confirm: only the cut leaves, as a PNG with clear paper; the picture stays on this device. */
	confirm(): void {
		const cutCanvas = this.cutCanvas()?.nativeElement;
		if (!cutCanvas || !this.ready()) return;
		const png = cutCanvas.toDataURL('image/png').replace(/^data:image\/png;base64,/, '');
		this.modal.close({ png } satisfies SignatureCutResult);
	}
}
