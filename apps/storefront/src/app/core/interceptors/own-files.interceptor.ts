import {
	HttpErrorResponse,
	HttpEvent,
	HttpHandler,
	HttpInterceptor,
	HttpRequest,
	HttpResponse,
} from '@angular/common/http';
import { Injectable } from '@angular/core';

import { Observable, defer } from 'rxjs';

import { runtimeConfig } from '@core/config/runtime-config';

import { isOwnAddress, ownFilePath, readOwnFile } from '../../../server/own-files';

/**
 * Server renders only. A request to the shop's own site (its settings files and dictionaries under `/assets/`) is
 * answered from the server's own disk and never leaves the process; the browser still loads them from the site.
 * Anything else at the shop's own address is answered 404 here, so a page drawn on the server never makes a request
 * to the site's public address. The API keeps its own address, even where it shares the site's.
 */
@Injectable()
export class OwnFilesInterceptor implements HttpInterceptor {
	intercept(request: HttpRequest<unknown>, next: HttpHandler): Observable<HttpEvent<unknown>> {
		if (request.url.startsWith(runtimeConfig.apiUrl) || !isOwnAddress(request.url, runtimeConfig.siteUrl)) {
			return next.handle(request);
		}
		return defer(() => fromDisk(request));
	}
}

async function fromDisk(request: HttpRequest<unknown>): Promise<HttpResponse<unknown>> {
	const path = request.method === 'GET' ? ownFilePath(request.url, runtimeConfig.siteUrl) : null;
	const bytes = path ? await readOwnFile(path) : null;
	if (!bytes) throw new HttpErrorResponse({ status: 404, statusText: 'Not Found', url: request.url });
	let body: unknown;
	try {
		body = bodyOf(bytes, request.responseType);
	} catch (error) {
		throw new HttpErrorResponse({ error, status: 500, statusText: 'Unreadable file', url: request.url });
	}
	return new HttpResponse({ body, status: 200, statusText: 'OK', url: request.url });
}

/** The file as the request asked for it, as Angular's own backend would hand it over. */
function bodyOf(bytes: Buffer, type: HttpRequest<unknown>['responseType']): unknown {
	// A copy in this realm's own typed array: `Buffer`'s backing store can be shared and Angular checks the type.
	if (type === 'arraybuffer') return new Uint8Array(bytes).buffer;
	if (type === 'blob') return new Blob([new Uint8Array(bytes)]);
	const text = bytes.toString('utf8');
	if (type === 'text') return text;
	return text === '' ? null : JSON.parse(text);
}
