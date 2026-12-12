const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SIGNUP_ROLES = new Set(['attendee', 'organizer']);

export function validateSignupFields({ name, email, password, confirmPassword, role = 'attendee' }) {
  if ([name, email, password, confirmPassword].some((value) => typeof value !== 'string' || value.trim() === '')) {
    return 'Complete all required fields.';
  }
  if (!EMAIL_PATTERN.test(email.trim())) return 'Enter a valid email address.';
  if (password.length < 8 || password.length > 200) return 'Password must be between 8 and 200 characters.';
  if (password !== confirmPassword) return 'Passwords do not match.';
  if (!SIGNUP_ROLES.has(role)) return 'Choose attendee or organizer.';
  return null;
}

export function createSignupPayload({ name, email, password, role = 'attendee' }) {
  return {
    name: name.trim(),
    email: email.trim(),
    password,
    role,
  };
}

export function authenticationErrorMessage(error, flow) {
  if (error?.code === 'INVALID_CREDENTIALS') return 'Email or password is incorrect.';
  if (error?.code === 'EMAIL_TAKEN') return 'An account with that email already exists. Try logging in.';
  if (error?.code === 'NETWORK_ERROR') return 'Could not connect to the server. Check your connection and try again.';
  if (error?.code === 'UNAUTHENTICATED') return 'Your session is invalid or has expired. Please log in again.';
  if (error?.code === 'VALIDATION') {
    return flow === 'signup'
      ? 'Check your name, email, role, and password. Passwords must be at least 8 characters.'
      : 'Enter a valid email address and password.';
  }
  return 'We could not complete that request. Please try again.';
}

export function safeReturnTo(value) {
  if (value === '/tickets') return value;
  if (value === '/checkin') return value;
  if (typeof value !== 'string' || !value.startsWith('/event?') || value.includes('\\')) return null;

  try {
    const url = new URL(value, 'https://ticketing.invalid');
    const id = url.searchParams.get('id');
    if (url.origin !== 'https://ticketing.invalid' || url.pathname !== '/event' || !id?.trim()) return null;
    return `/event?id=${encodeURIComponent(id)}`;
  } catch {
    return null;
  }
}

export function authPageUrl(path, returnTo) {
  if (path !== '/login' && path !== '/signup') throw new TypeError('Unsupported authentication page');
  const safeTarget = safeReturnTo(returnTo);
  return safeTarget ? `${path}?returnTo=${encodeURIComponent(safeTarget)}` : path;
}

export function destinationForUser(user, returnTo) {
  if (user?.role === 'attendee') {
    const destination = safeReturnTo(returnTo);
    return destination && destination !== '/checkin' ? destination : '/tickets';
  }
  if (user?.role === 'organizer') return '/organizer';
  if (user?.role === 'staff') return '/checkin';
  return '/';
}

export async function getAuthenticatedDestination(getCurrentUser, returnTo) {
  const user = await getCurrentUser();
  return user ? destinationForUser(user, returnTo) : null;
}
