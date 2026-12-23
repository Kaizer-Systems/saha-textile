import { Component } from '@angular/core';

import { PersonPage } from '../person-page/person-page';

/** Add user: the person page, sending one invitation (Users and Roles brief, picture 2). */
@Component({
	selector: 'app-create-user',
	templateUrl: './create-user.html',
	styleUrls: ['./create-user.scss'],
	imports: [PersonPage],
})
export class CreateAdminUser {}
