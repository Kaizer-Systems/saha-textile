import { isPlatformBrowser } from '@angular/common';
import { Component, PLATFORM_ID, inject } from '@angular/core';

import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { languageFlag, languageName } from '@saha-textile/core-domain/languages';

import { ActiveLanguages, CHOSEN_LANGUAGE_KEY, chosenLanguage } from '@core/i18n/active-languages';
import { ClickOutsideDirective } from '@shared/directives/out-side-directive';
import { Button } from '@shared/ui/button/button';

export interface ILanguage {
	language: string;
	code: string;
	icon: string;
}

@Component({
	selector: 'app-languages',
	templateUrl: './languages.html',
	styleUrls: ['./languages.scss'],
	imports: [ClickOutsideDirective, Button, TranslocoPipe],
})
export class Languages {
	private translate = inject(TranslocoService);
	private platformId = inject<Object>(PLATFORM_ID);

	private readonly activeLanguages = inject(ActiveLanguages);

	public active: boolean = false;
	/**
	 * The page-language menu: the languages the Admin switch lets staff use (Settings › Languages),
	 * each in its own name, with the theme's flag. Languages only being written for the shop are not
	 * offered here (Option 1, 2026-11-15).
	 */
	public languages: ILanguage[] = this.activeLanguages.adminList().map((code) => ({
		language: languageName(code),
		code,
		icon: languageFlag(code),
	}));

	public selectedLanguage: ILanguage = this.languages[0]!;

	constructor() {
		if (isPlatformBrowser(this.platformId)) {
			// A saved language that is no longer offered falls back to English; the answer is always one of the list.
			const code = chosenLanguage(this.languages.map((language) => language.code));
			this.selectedLanguage = this.languages.find((language) => language.code === code)!;
			this.translate.setActiveLang(this.selectedLanguage.code);
		}
	}

	selectLanguage(language: ILanguage) {
		this.active = false;
		this.translate.setActiveLang(language.code);
		this.selectedLanguage = language;
		localStorage.setItem(CHOSEN_LANGUAGE_KEY, JSON.stringify(this.selectedLanguage));
	}

	clickHeaderOnMobile() {
		this.active = !this.active;
	}

	hideDropdown() {
		this.active = false;
	}
}
