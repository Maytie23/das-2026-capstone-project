import { spawnSync } from 'node:child_process';
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMemoryRepository } from '../src/repositories/memory.js';
import { createSqliteRepository } from '../src/repositories/sqlite.js';
import { createAuthService } from '../src/services/authService.js';
import { createStaffProvisioningService } from '../src/services/staffProvisioningService.js';
import { verifyPassword } from '../src/lib/password.js';

const SECRET = 'test-secret-test-secret';
const projectRoot = fileURLToPath(new URL('../', import.meta.url));

for (const [name, makeRepository] of Object.entries({
  memory: createMemoryRepository,
  sqlite: createSqliteRepository,
})) {
  describe(`staff provisioning service (${name} repository)`, () => {
    it('does not allow public signup to create a staff account', async () => {
      const repository = makeRepository();
      const auth = createAuthService({ repository, authSecret: SECRET });

      await assert.rejects(
        auth.signup({
          name: 'Door staff',
          email: 'door@example.com',
          password: 'password-123',
          role: 'staff',
        }),
        { code: 'VALIDATION' },
      );
      assert.equal(await repository.findUserByEmail('door@example.com'), undefined);
      repository.close();
    });

    it('creates a hashed staff account and rejects a duplicate email', async () => {
      const repository = makeRepository();
      const { provision } = createStaffProvisioningService({ repository });
      const provisioned = await provision({
        name: 'Door staff',
        email: 'Door@Example.com',
        password: 'password-123',
      });

      assert.equal(provisioned.role, 'staff');
      assert.equal(provisioned.email, 'door@example.com');
      assert.ok(provisioned.id);
      assert.equal(Object.hasOwn(provisioned, 'passwordHash'), false);

      const stored = await repository.findUserById(provisioned.id);
      assert.equal(stored.role, 'staff');
      assert.notEqual(stored.passwordHash, 'password-123');
      assert.equal(await verifyPassword('password-123', stored.passwordHash), true);

      await assert.rejects(
        provision({ name: 'Another staffer', email: 'door@example.com', password: 'password-456' }),
        { code: 'EMAIL_TAKEN' },
      );
      repository.close();
    });
  });
}

describe('staff provisioning CLI', () => {
  const directories = [];
  after(() => {
    for (const directory of directories) rmSync(directory, { recursive: true, force: true });
  });

  it('uses the configured SQLite database and never prints the supplied password', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'staff-provision-'));
    directories.push(directory);
    const databasePath = join(directory, 'ticketing.db');
    const password = 'secure-test-password';
    const result = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/provision-staff.js'], {
      cwd: projectRoot,
      encoding: 'utf8',
      env: {
        ...process.env,
        DATABASE_PATH: databasePath,
        STAFF_NAME: 'Provisioned staff',
        STAFF_EMAIL: 'provisioned@example.com',
        STAFF_PASSWORD: password,
      },
    });

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Provisioned staff account/);
    assert.equal(`${result.stdout}${result.stderr}`.includes(password), false);

    const repository = createSqliteRepository({ path: databasePath });
    try {
      const user = await repository.findUserByEmail('provisioned@example.com');
      assert.equal(user.role, 'staff');
      assert.equal(await verifyPassword(password, user.passwordHash), true);
    } finally {
      repository.close();
    }
  });

  it('requires explicit provisioning variables before opening a database', () => {
    const directory = mkdtempSync(join(tmpdir(), 'staff-provision-missing-'));
    directories.push(directory);
    const databasePath = join(directory, 'ticketing.db');
    const result = spawnSync(process.execPath, ['scripts/provision-staff.js'], {
      cwd: projectRoot,
      encoding: 'utf8',
      env: {
        ...process.env,
        DATABASE_PATH: databasePath,
        STAFF_NAME: '',
        STAFF_EMAIL: '',
        STAFF_PASSWORD: '',
      },
    });

    assert.equal(result.status, 1);
    assert.match(result.stderr, /STAFF_NAME, STAFF_EMAIL, and STAFF_PASSWORD/);
    assert.equal(existsSync(databasePath), false);
  });
});

describe('demo seed safety', () => {
  const directories = [];
  after(() => {
    for (const directory of directories) rmSync(directory, { recursive: true, force: true });
  });

  it('creates local organizer and attendee demo accounts only after explicit opt-in', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'demo-seed-opt-in-'));
    directories.push(directory);
    const databasePath = join(directory, 'ticketing.db');
    const result = spawnSync(process.execPath, ['scripts/seed.js', '0'], {
      cwd: projectRoot,
      encoding: 'utf8',
      env: {
        ...process.env,
        DATABASE_PATH: databasePath,
        NODE_ENV: 'development',
        ALLOW_DEMO_SEED: 'true',
      },
    });

    assert.equal(result.status, 0, result.stderr);
    const repository = createSqliteRepository({ path: databasePath });
    try {
      assert.equal((await repository.findUserByEmail('organizer@demo.test')).role, 'organizer');
      assert.equal((await repository.findUserByEmail('attendee@demo.test')).role, 'attendee');
      assert.equal(await repository.findUserByEmail('staff@demo.test'), undefined);
    } finally {
      repository.close();
    }
  });

  it('requires an explicit local opt-in and always refuses production', () => {
    const directory = mkdtempSync(join(tmpdir(), 'demo-seed-safety-'));
    directories.push(directory);
    const databasePath = join(directory, 'ticketing.db');
    for (const [nodeEnv, allowDemoSeed] of [
      ['development', undefined],
      ['production', 'true'],
    ]) {
      const env = {
        ...process.env,
        DATABASE_PATH: databasePath,
        NODE_ENV: nodeEnv,
      };
      if (allowDemoSeed === undefined) delete env.ALLOW_DEMO_SEED;
      else env.ALLOW_DEMO_SEED = allowDemoSeed;
      const result = spawnSync(process.execPath, ['scripts/seed.js', '0'], {
        cwd: projectRoot,
        encoding: 'utf8',
        env,
      });

      assert.equal(result.status, 1);
      assert.match(result.stderr, /local-only/);
      assert.equal(`${result.stdout}${result.stderr}`.includes('demo-password-1'), false);
      assert.equal(existsSync(databasePath), false);
    }
  });
});

describe('bulk demo seed safety', () => {
  const directories = [];
  after(() => {
    for (const directory of directories) rmSync(directory, { recursive: true, force: true });
  });

  it('requires explicit opt-in and always refuses production', () => {
    for (const [nodeEnv, allowDemoSeed] of [
      ['development', undefined],
      ['production', 'true'],
    ]) {
      const directory = mkdtempSync(join(tmpdir(), 'bulk-demo-seed-safety-'));
      directories.push(directory);
      const databasePath = join(directory, 'ticketing.db');
      const env = {
        ...process.env,
        DATABASE_PATH: databasePath,
        NODE_ENV: nodeEnv,
      };
      if (allowDemoSeed === undefined) delete env.ALLOW_DEMO_SEED;
      else env.ALLOW_DEMO_SEED = allowDemoSeed;
      const result = spawnSync(process.execPath, ['scripts/seed-bulk.js', '1'], {
        cwd: projectRoot,
        encoding: 'utf8',
        env,
      });

      assert.equal(result.status, 1);
      assert.match(result.stderr, /bulk demo seed is local-only/);
      assert.equal(`${result.stdout}${result.stderr}`.includes('demo-password-1'), false);
      assert.equal(existsSync(databasePath), false);
    }
  });

  it('preserves bulk demo seeding with explicit opt-in outside production', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'bulk-demo-seed-opt-in-'));
    directories.push(directory);
    const databasePath = join(directory, 'ticketing.db');
    const result = spawnSync(process.execPath, ['scripts/seed-bulk.js', '1'], {
      cwd: projectRoot,
      encoding: 'utf8',
      env: {
        ...process.env,
        DATABASE_PATH: databasePath,
        NODE_ENV: 'development',
        ALLOW_DEMO_SEED: 'true',
      },
    });

    assert.equal(result.status, 0, result.stderr);
    const repository = createSqliteRepository({ path: databasePath });
    try {
      assert.equal((await repository.findUserByEmail('organizer@demo.test')).role, 'organizer');
      assert.equal((await repository.listEvents()).length, 1);
    } finally {
      repository.close();
    }
  });
});
