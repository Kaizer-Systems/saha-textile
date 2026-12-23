import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
	HTTP_INTERCEPTORS,
	HttpClient,
	HttpErrorResponse,
	provideHttpClient,
	withInterceptorsFromDi,
} from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { firstValueFrom } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { runtimeConfig } from '@core/config/runtime-config';
import { TranslocoHttpLoader } from '@core/i18n/transloco-loader';
import { SettingService } from '@data-access/services/setting.service';
import { SiteConfigService } from '@data-access/services/site-config.service';

import { OwnFilesInterceptor } from './own-files.interceptor';
import { environment } from '../../../../public/environments/environment';
import { config } from '../../app.config.server';

const files = vi.hoisted(() => ({ folder: undefined as string | null | undefined }));

vi.mock('../../../server/own-files', async (original) => {
	const real = await original<typeof import('../../../server/own-files')>();
	return {
		...real,
		readOwnFile: (path: string) =>
			files.folder === undefined ? real.readOwnFile(path) : real.readOwnFile(path, files.folder),
	};
});

/** The shop's public address in these tests; the API sits elsewhere, as in every deployment. */
const SITE = 'https://shop.test';
const API = 'https://api.test';
const disk = (path: string) => JSON.parse(readFileSync(join(process.cwd(), 'public', path), 'utf8')) as unknown;
const held = { ...runtimeConfig, env: { ...environment } };

let http: HttpClient;
let network: HttpTestingController;

beforeEach(() => {
	Object.assign(runtimeConfig, { siteUrl: SITE, apiUrl: API });
	Object.assign(environment, { apiUrl: API, baseURL: `${SITE}/`, URL: `${SITE}/assets/data` });
	files.folder = undefined;
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideHttpClient(withInterceptorsFromDi()),
			provideHttpClientTesting(),
			{ provide: HTTP_INTERCEPTORS, useClass: OwnFilesInterceptor, multi: true },
		],
	});
	http = TestBed.inject(HttpClient);
	network = TestBed.inject(HttpTestingController);
});

afterEach(() => {
	const { env, ...config } = held;
	Object.assign(runtimeConfig, config);
	Object.assign(environment, env);
});

describe('the page server and its own public address', () => {
	it('is wired into every server render', () => {
		expect(config.providers).toContainEqual({
			provide: HTTP_INTERCEPTORS,
			useClass: OwnFilesInterceptor,
			multi: true,
		});
	});

	it('reads the settings files and the dictionaries from its own disk, with no request to its public address', async () => {
		const siteConfig = firstValueFrom(TestBed.inject(SiteConfigService).getSiteConfig());
		const setting = firstValueFrom(TestBed.inject(SettingService).getSettingOption());
		const english = firstValueFrom(TestBed.inject(TranslocoHttpLoader).getTranslation('en'));
		const bengali = firstValueFrom(TestBed.inject(TranslocoHttpLoader).getTranslation('bn'));

		expect(await siteConfig).toEqual(disk('assets/data/site-config.json'));
		expect(await setting).toEqual(disk('assets/data/setting.json'));
		expect(await english).toEqual(disk('assets/i18n/en.json'));
		expect(await bengali).toEqual(disk('assets/i18n/bn.json'));
		// Nothing reached the network: the testing backend saw no request at all.
		network.expectNone(() => true);
		network.verify();
	});

	it('answers any other address on its own site with a 404, never with a request', async () => {
		for (const url of [
			`${SITE}/assets/data/missing.json`,
			`${SITE}/config.json`,
			`${SITE}/assets/../config.json`,
			`${SITE}/assets/%2e%2e/config.json`,
			`${SITE}/assets/data%2fsetting.json`,
			'/assets/data/missing.json',
		]) {
			await expect(firstValueFrom(http.get(url))).rejects.toMatchObject({ status: 404, url });
		}
		await expect(firstValueFrom(http.post(`${SITE}/assets/data/setting.json`, {}))).rejects.toMatchObject({
			status: 404,
		});
		network.verify();
	});

	it('answers 404 when the server has no public folder', async () => {
		files.folder = null;
		await expect(firstValueFrom(http.get(`${SITE}/assets/data/setting.json`))).rejects.toBeInstanceOf(
			HttpErrorResponse,
		);
		network.verify();
	});

	it('hands the file over as text, bytes or a blob when asked, and a broken file as an error', async () => {
		const raw = readFileSync(join(process.cwd(), 'public/assets/data/setting.json'));
		await expect(
			firstValueFrom(http.get(`${SITE}/assets/data/setting.json`, { responseType: 'text' })),
		).resolves.toBe(raw.toString('utf8'));
		const bytes = await firstValueFrom(
			http.get(`${SITE}/assets/data/setting.json`, { responseType: 'arraybuffer' }),
		);
		expect(Buffer.from(bytes).equals(raw)).toBe(true);
		const blob = await firstValueFrom(http.get(`${SITE}/assets/data/setting.json`, { responseType: 'blob' }));
		expect(blob.size).toBe(raw.length);
		// A file that is not JSON fails like a broken answer; an empty one reads as nothing.
		const folder = mkdtempSync(join(tmpdir(), 'st-own-files-'));
		try {
			mkdirSync(join(folder, 'assets'));
			writeFileSync(join(folder, 'assets/broken.json'), '{ not json');
			writeFileSync(join(folder, 'assets/empty.json'), '');
			files.folder = folder;
			await expect(firstValueFrom(http.get(`${SITE}/assets/broken.json`))).rejects.toMatchObject({ status: 500 });
			await expect(firstValueFrom(http.get(`${SITE}/assets/empty.json`))).resolves.toBeNull();
		} finally {
			rmSync(folder, { recursive: true, force: true });
		}
		network.verify();
	});

	it('leaves the API and every other host to the network', () => {
		http.get(`${API}/catalog/home`).subscribe();
		http.get('https://elsewhere.test/assets/data/setting.json').subscribe();
		network.expectOne(`${API}/catalog/home`).flush({});
		network.expectOne('https://elsewhere.test/assets/data/setting.json').flush({});
		network.verify();
	});

	it('leaves the API to the network where it shares the site address', () => {
		runtimeConfig.apiUrl = `${SITE}/api`;
		http.get(`${SITE}/api/catalog/home`).subscribe();
		network.expectOne(`${SITE}/api/catalog/home`).flush({});
		network.verify();
	});
});
