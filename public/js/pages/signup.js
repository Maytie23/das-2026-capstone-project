import * as api from '../api.js';
import {
  authPageUrl,
  authenticationErrorMessage,
  createSignupPayload,
  destinationForUser,
  getAuthenticatedDestination,
  validateSignupFields,
} from '../authForm.js';
import { session } from '../session.js';

const form = document.querySelector('#signup-form');
const message = document.querySelector('#form-message');
const submit = form.querySelector('button[type="submit"]');
const returnTo = new URLSearchParams(location.search).get('returnTo');
document.querySelector('#login-link').href = authPageUrl('/login', returnTo);

try {
  const destination = await getAuthenticatedDestination(() => session.getCurrentUser(), returnTo);
  if (destination) location.assign(destination);
} catch (error) {
  message.textContent = authenticationErrorMessage(error, 'signup');
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  message.textContent = '';

  const data = new FormData(form);
  const input = {
    name: data.get('name'),
    email: data.get('email'),
    password: data.get('password'),
    confirmPassword: data.get('confirmPassword'),
    role: data.get('role'),
  };
  const validationMessage = validateSignupFields(input);
  if (validationMessage) {
    message.textContent = validationMessage;
    return;
  }

  submit.disabled = true;
  submit.textContent = 'Creating account…';
  try {
    await api.signup(createSignupPayload(input));
    const user = await session.getCurrentUser();
    if (!user) {
      message.textContent = 'Your account was created, but the session could not be verified. Please log in.';
      return;
    }
    location.assign(destinationForUser(user, returnTo));
  } catch (error) {
    message.textContent = authenticationErrorMessage(error, 'signup');
  } finally {
    submit.disabled = false;
    submit.textContent = 'Sign up';
  }
});
