import * as api from '../api.js';
import {
  authPageUrl,
  authenticationErrorMessage,
  destinationForUser,
  getAuthenticatedDestination,
} from '../authForm.js';
import { session } from '../session.js';

const form = document.querySelector('#login-form');
const message = document.querySelector('#form-message');
const submit = form.querySelector('button[type="submit"]');
const returnTo = new URLSearchParams(location.search).get('returnTo');
document.querySelector('#signup-link').href = authPageUrl('/signup', returnTo);

try {
  const destination = await getAuthenticatedDestination(() => session.getCurrentUser(), returnTo);
  if (destination) location.assign(destination);
} catch (error) {
  message.textContent = authenticationErrorMessage(error, 'login');
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  message.textContent = '';
  const data = new FormData(form);
  const email = data.get('email');
  const password = data.get('password');
  if (typeof email !== 'string' || email.trim() === '' || typeof password !== 'string' || password === '') {
    message.textContent = 'Enter your email address and password.';
    return;
  }

  submit.disabled = true;
  submit.textContent = 'Logging in…';
  try {
    await api.login({ email: email.trim(), password });
    const user = await session.getCurrentUser();
    if (!user) {
      message.textContent = 'Your session could not be verified. Please try logging in again.';
      return;
    }
    location.assign(destinationForUser(user, returnTo));
  } catch (error) {
    message.textContent = authenticationErrorMessage(error, 'login');
  } finally {
    submit.disabled = false;
    submit.textContent = 'Log in';
  }
});
