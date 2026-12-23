import { Component } from '@angular/core';

import { RolePage } from '../role-page/role-page';

/** Edit role; a built-in role opens read only (Users and Roles brief, picture 7). */
@Component({
	selector: 'app-edit-role',
	templateUrl: './edit-role.html',
	styleUrls: ['./edit-role.scss'],
	imports: [RolePage],
})
export class EditRole {}
