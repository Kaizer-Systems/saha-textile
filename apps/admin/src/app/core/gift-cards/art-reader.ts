import { Injectable } from '@angular/core';

import { ART_HEIGHT, ART_WIDTH, type ArtFacts } from './gift-card-words';

/** A chosen picture, read in the browser: its real size and kind, a link to show it, and its words area's pixels. */
export interface ArtReading {
	facts: ArtFacts;
	url: string;
	/** The left half's words area (the template's), scaled down, as RGBA. */
	pixels: Uint8ClampedArray;
}

/** The kind the bytes really are, from their first bytes: PNG or JPEG, else what the browser said. */
export function realType(head: Uint8Array, claimed: string): string {
	if (head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47) return 'image/png';
	if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'image/jpeg';
	return claimed === 'image/png' || claimed === 'image/jpeg' ? 'other' : claimed || 'other';
}

/** The words area of the template, as fractions of the card: left 4.7% to 50%, top 18% to 68%. */
const WORDS = { x: 0.047, y: 0.18, width: 0.45, height: 0.5 } as const;

/**
 * Reads a design's picture in the browser for Add a design's checks (brief "Designs" step 3), and draws the template the
 * "Download the template" link gives: 2048 × 1292 with the 96 px safe margin, the 120 px corners, the words' half and
 * the code's place. The server checks the picture again when it is saved.
 */
@Injectable({ providedIn: 'root' })
export class ArtReader {
	async read(file: File): Promise<ArtReading> {
		const head = new Uint8Array(await file.slice(0, 8).arrayBuffer());
		const url = URL.createObjectURL(file);
		const image = await this.load(url);
		const facts: ArtFacts = {
			width: image.naturalWidth,
			height: image.naturalHeight,
			bytes: file.size,
			type: realType(head, file.type),
		};
		return { facts, url, pixels: this.wordsArea(image) };
	}

	private load(url: string): Promise<HTMLImageElement> {
		return new Promise((resolve, reject) => {
			const image = new Image();
			image.onload = () => resolve(image);
			image.onerror = () => reject(new Error('gift_card_art_unreadable'));
			image.src = url;
		});
	}

	private wordsArea(image: HTMLImageElement): Uint8ClampedArray {
		const canvas = document.createElement('canvas');
		canvas.width = 200;
		canvas.height = 220;
		const context = canvas.getContext('2d');
		if (!context) return new Uint8ClampedArray();
		const w = image.naturalWidth;
		const h = image.naturalHeight;
		context.drawImage(image, w * WORDS.x, h * WORDS.y, w * WORDS.width, h * WORDS.height, 0, 0, 200, 220);
		return context.getImageData(0, 0, 200, 220).data;
	}

	/** The template, as a PNG. */
	template(): Promise<Blob> {
		const canvas = document.createElement('canvas');
		canvas.width = ART_WIDTH;
		canvas.height = ART_HEIGHT;
		const g = canvas.getContext('2d') as CanvasRenderingContext2D;
		g.fillStyle = '#ffffff';
		g.fillRect(0, 0, ART_WIDTH, ART_HEIGHT);
		g.strokeStyle = '#343a40';
		g.lineWidth = 4;
		g.beginPath();
		g.roundRect(2, 2, ART_WIDTH - 4, ART_HEIGHT - 4, 80);
		g.stroke();
		g.setLineDash([18, 12]);
		g.strokeRect(96, 96, ART_WIDTH - 192, ART_HEIGHT - 192);
		g.strokeStyle = '#c0392b';
		for (const [x, y] of [
			[0, 0],
			[ART_WIDTH, 0],
			[0, ART_HEIGHT],
			[ART_WIDTH, ART_HEIGHT],
		] as const) {
			g.beginPath();
			g.arc(x, y, 120, 0, Math.PI * 2);
			g.stroke();
		}
		g.strokeStyle = '#2b6cb0';
		g.strokeRect(96, 232, ART_WIDTH / 2 - 96, 650);
		g.strokeRect(ART_WIDTH - 96 - 540, ART_HEIGHT - 96 - 90, 540, 90);
		g.setLineDash([]);
		g.fillStyle = '#343a40';
		g.font = '600 40px system-ui, sans-serif';
		g.fillText('Safe margin: 96 px on every side', 120, 160);
		g.fillText('Our name, the amount and the names: keep it calm', 120, 560);
		g.fillText('Your illustration (right half)', ART_WIDTH / 2 + 160, ART_HEIGHT / 2);
		g.fillText('Code (emails, print)', ART_WIDTH - 600, ART_HEIGHT - 140);
		g.fillStyle = '#c0392b';
		g.fillText('Corners are cut: nothing within 120 px of a corner', 120, ART_HEIGHT - 40);
		g.fillStyle = '#343a40';
		g.fillText('2048 × 1292 px · 1.585 : 1 · corners rounded at 80 px', ART_WIDTH - 1060, 70);
		return new Promise((resolve, reject) =>
			canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('template'))), 'image/png'),
		);
	}
}
