import { DATABASE_PATH } from '../src/config.js';
import { createSqliteRepository } from '../src/repositories/sqlite.js';
import { createStaffProvisioningService } from '../src/services/staffProvisioningService.js';

const { STAFF_NAME: name, STAFF_EMAIL: email, STAFF_PASSWORD: password } = process.env;
if (!name || !email || !password) {
  console.error('Set STAFF_NAME, STAFF_EMAIL, and STAFF_PASSWORD to provision a staff account.');
  process.exit(1);
}

const repository = createSqliteRepository({ path: DATABASE_PATH });
try {
  const { provision } = createStaffProvisioningService({ repository });
  const staff = await provision({ name, email, password });
  console.log(`Provisioned staff account ${staff.id} (${staff.email}).`);
} catch (error) {
  console.error(`Staff provisioning failed: ${error.message}`);
  process.exitCode = 1;
} finally {
  repository.close();
}
