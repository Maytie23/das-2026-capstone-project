import { DomainError } from '../domain/errors.js';
import { verifyToken } from '../lib/token.js';

export function createGuards({ authSecret, now = Date.now, repository }) {
  function bearerToken(request) {
    const header = request.headers.authorization;
    const match = typeof header === 'string' ? /^Bearer\s+(.+)$/i.exec(header) : null;
    return match ? match[1].trim() : null;
  }

  function tokenClaims(request) {
    const token = bearerToken(request);
    if (!token) return null;
    const claims = verifyToken(token, authSecret, { now });
    if (!claims) throw new DomainError('UNAUTHENTICATED', 'Your session is not valid. Log in again.');
    return claims;
  }

  // No token: null (the caller is anonymous). A token that is not valid: an error.
  async function optionalUser(request) {
    const claims = tokenClaims(request);
    if (!claims) return null;
    const currentUser = await repository.findUserById(claims.sub);
    if (!currentUser) throw new DomainError('UNAUTHENTICATED', 'Your account is no longer available');
    return { id: currentUser.id, role: currentUser.role };
  }

  function requireUser(request) {
    const claims = tokenClaims(request);
    if (!claims) throw new DomainError('UNAUTHENTICATED', 'Log in first');
    return { id: claims.sub };
  }

  async function requireRole(request, ...roles) {
    const identity = requireUser(request);
    const currentUser = await repository.findUserById(identity.id);
    if (!currentUser) throw new DomainError('UNAUTHENTICATED', 'Your account is no longer available');
    if (!roles.includes(currentUser.role)) {
      throw new DomainError('FORBIDDEN', `Only ${roles.join(' or ')} accounts can do that`);
    }
    return { id: currentUser.id, role: currentUser.role };
  }

  async function requireCurrentRole(request, ...roles) {
    return requireRole(request, ...roles);
  }

  async function requireAssignedStaffForEvent(request, eventId) {
    const staff = await requireCurrentRole(request, 'staff');
    if (!(await repository.isStaffAssignedToEvent(eventId, staff.id))) {
      throw new DomainError('FORBIDDEN', 'You are not assigned to this event');
    }
    return staff;
  }

  return {
    optionalUser,
    requireUser,
    requireRole,
    requireCurrentRole,
    requireAssignedStaffForEvent,
  };
}
