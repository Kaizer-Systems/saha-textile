import { Component, inject, input, provideAppInitializer, viewChild, type AfterViewInit } from '@angular/core';
import { TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { applicationConfig, moduleMetadata, type Meta, type StoryObj } from '@storybook/angular';

import adminWords from '../../../admin/public/assets/i18n/en.json';
import { SignatureCut } from '../../../admin/src/app/shared/ui/signature-cut/signature-cut';

/** A scan of a signature on white paper: a loop of blue ink drawn on a canvas, as a picture file. */
async function scan(width: number, height: number): Promise<File> {
	const canvas = document.createElement('canvas');
	canvas.width = width;
	canvas.height = height;
	const g = canvas.getContext('2d') as CanvasRenderingContext2D;
	g.fillStyle = '#f6f4ee';
	g.fillRect(0, 0, width, height);
	g.strokeStyle = '#1b3a8c';
	g.lineWidth = Math.max(3, height / 60);
	g.lineCap = 'round';
	g.beginPath();
	g.moveTo(width * 0.3, height * 0.6);
	g.bezierCurveTo(width * 0.35, height * 0.25, width * 0.42, height * 0.75, width * 0.48, height * 0.45);
	g.bezierCurveTo(width * 0.52, height * 0.3, width * 0.56, height * 0.7, width * 0.7, height * 0.5);
	g.stroke();
	const blob = await new Promise<Blob>((resolve) => canvas.toBlob((b) => resolve(b as Blob), 'image/png'));
	return new File([blob], 'signature-scan.png', { type: 'image/png' });
}

/** Opens the pop-up the way a document does: for one scan and the stamp's line. */
@Component({
	selector: 'storybook-signature-cut-stage',
	imports: [SignatureCut],
	template: `
		<section
			class="storybookComponentStage theme-modal"
			style="max-width: 980px"
		>
			<div class="modal-content"><app-signature-cut /></div>
		</section>
	`,
})
class SignatureCutStage implements AfterViewInit {
	readonly size = input<[number, number]>([1800, 900]);
	private readonly cut = viewChild.required(SignatureCut);

	ngAfterViewInit(): void {
		const [width, height] = this.size();
		void scan(width, height).then((file) =>
			this.cut().begin({
				file,
				forLine: 'For K.R. Marketing',
				who: 'Rajesh Agarwal, Proprietor',
			}),
		);
	}
}

/**
 * The pop-up that cuts a signature from a scan or phone photo.
 *
 * The picture shows in the browser and nothing is uploaded. Staff move and zoom the picture under a
 * wide box, and Confirm keeps only the box, 900 by 300 pixels, with the paper made clear. Beside it
 * are the file that will be saved and how it stamps on a document.
 */
const meta = {
	title: 'Admin/Media/Signature Cut',
	component: SignatureCut,
	tags: ['autodocs'],
	decorators: [
		applicationConfig({
			providers: [
				provideAppInitializer(() => {
					inject(TranslocoService).setTranslation(adminWords, 'en', { merge: true });
				}),
			],
		}),
		moduleMetadata({
			imports: [SignatureCutStage],
			providers: [{ provide: NgbActiveModal, useValue: { close: () => undefined, dismiss: () => undefined } }],
		}),
	],
	parameters: { application: 'admin' },
	render: (args) => ({
		props: args,
		template: `<storybook-signature-cut-stage />`,
	}),
} satisfies Meta<SignatureCut>;

export default meta;
type Story = StoryObj<SignatureCut>;

/** A good scan: the box starts in the middle, and the cut and its stamp preview follow every move. */
export const FromAScan: Story = {};

/** A picture smaller than the cut: the pop-up says so instead of cutting. */
export const PictureTooSmall: Story = {
	render: () => ({
		template: `<storybook-signature-cut-stage [size]="[600, 200]" />`,
	}),
};
