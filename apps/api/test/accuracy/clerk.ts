import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	MongoAdminUserRepository,
	MongoAdminUserRoleAssignmentRepository,
	MongoRoleRepository,
} from '@saha-textile/adapters-db-mongo';
import { AdminUser, AdminUserRoleAssignment, Role } from '@saha-textile/contracts';

import { addStaff } from './boot';
import { signIn, type SignedIn } from './over-http';

/** Signs in a member of staff who works at `worksAt` and may do `permissions`, and nothing else. */
export async function clerk(
	copy: NestFastifyApplication,
	id: string,
	permissions: string[],
	worksAt: string[],
): Promise<SignedIn> {
	const at = new Date().toISOString();
	await addStaff(copy, id, id, [], worksAt);
	const user = { id, email: `${id}@example.test`, displayName: id, role: 'admin', status: 'active' };
	await new MongoAdminUserRepository().save(AdminUser.parse(user));
	const role = { id: `role_${id}`, key: id.replaceAll('_', '-'), label: id, baseRole: 'admin', permissions };
	await new MongoRoleRepository().create(Role.parse({ ...role, createdAt: at, updatedAt: at }));
	await new MongoAdminUserRoleAssignmentRepository().assign(
		AdminUserRoleAssignment.parse({ id: `ura_${id}`, userId: id, roleId: role.id, assignedAt: at }),
	);
	return signIn(copy, id);
}
