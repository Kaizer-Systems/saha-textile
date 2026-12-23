import { Component } from '@angular/core';

import { PersonPage } from '../person-page/person-page';

/** Edit user: the person page for someone who has joined (Users and Roles brief, picture 4). */
@Component({
	selector: 'app-edit-user',
	templateUrl: './edit-user.html',
	styleUrls: ['./edit-user.scss'],
	imports: [PersonPage],
})
export class EditAdminUser {}
