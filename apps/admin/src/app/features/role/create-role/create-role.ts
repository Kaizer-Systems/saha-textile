import { Component } from '@angular/core';

import { RolePage } from '../role-page/role-page';

/** Add role, from nothing or from a copy of another role (Users and Roles brief, picture 9). */
@Component({
	selector: 'app-create-role',
	templateUrl: './create-role.html',
	styleUrls: ['./create-role.scss'],
	imports: [RolePage],
})
export class CreateRole {}
