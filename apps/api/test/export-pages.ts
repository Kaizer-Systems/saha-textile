import { DocumentFormatsService } from '../src/documents/document-formats.service';
import { PurchaseOrderDocument } from '../src/purchasing/purchase-order-document';

/** The documents an export asks, with the shipping page and fonts and only what draws them given. */
export function exportPages(renderer: object, company = 'K.R. Marketing') {
	const own = { renderer, paperwork: new PurchaseOrderDocument() };
	return {
		seller: async () => ({ name: company, lines: [] }),
		renderPage: (page: never) => DocumentFormatsService.prototype.renderPage.call(own as never, page),
	};
}
