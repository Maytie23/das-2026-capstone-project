import { DomainError } from '../domain/errors.js';
import { newId } from '../domain/ids.js';
import { requireText } from '../domain/validation.js';
import { hashPassword } from '../lib/password.js';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const publicStaff = ({ id, name, email, role }) => ({ id, name, email, role });

export function createStaffProvisioningService({ repository }) {
  return {
    async provision(input) {
      if (input === null || typeof input !== 'object' || Array.isArray(input)) {
        throw new DomainError('VALIDATION', 'Staff details must be an object');
      }

      const name = requireText(input.name, 'name');
      const email = requireText(input.email, 'email').toLowerCase();
      if (email.length > 254 || !EMAIL.test(email)) {
        throw new DomainError('VALIDATION', 'email must be a valid address');
      }
      if (typeof input.password !== 'string' || input.password.length < 8 || input.password.length > 200) {
        throw new DomainError('VALIDATION', 'password must be 8 to 200 characters');
      }
      if (await repository.findUserByEmail(email)) {
        throw new DomainError('EMAIL_TAKEN', 'That email is already registered');
      }

      const user = {
        id: newId(),
        name,
        email,
        role: 'staff',
        passwordHash: await hashPassword(input.password),
      };
      try {
        await repository.insertUser(user);
      } catch (error) {
        if (/UNIQUE/i.test(String(error.message))) {
          throw new DomainError('EMAIL_TAKEN', 'That email is already registered');
        }
        throw error;
      }
      return publicStaff(user);
    },
  };
}
