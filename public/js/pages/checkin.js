import * as api from '../api.js';
import { authPageUrl } from '../authForm.js';
import { session } from '../session.js';

const accessStatus = document.querySelector('#checkin-access-status');
const content = document.querySelector('#checkin-content');
const form = document.querySelector('#checkin-form');
const eventInput = document.querySelector('#checkin-event-id');
const tokenInput = document.querySelector('#checkin-token');
const resultStatus = document.querySelector('#checkin-status');
const submitButton = document.querySelector('#checkin-submit');
const clearButton = document.querySelector('#checkin-clear');
const DEFAULT_SUBMIT_TEXT = 'Check in attendee';
let submitting = false;

function showResult(message, kind = '') {
  resultStatus.className = `status checkin-result${kind ? ` ${kind}` : ''}`;
  resultStatus.textContent = message;
}

function firstUseTime(value) {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) return null;
  return new Date(value).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
}

function checkInErrorMessage(error) {
  switch (error?.code) {
    case 'INVALID':
      return 'Rejected: this ticket token is invalid or belongs to a different event. Check the event ID and scan the ticket again.';
    case 'FORBIDDEN':
      return 'Rejected: your staff account is not assigned to this event, or your access has changed. Ask the organizer to verify the assignment.';
    case 'INVALID_STATE':
      return 'Rejected: this booking is not eligible. Only paid, non-expired bookings that have not been cancelled or refunded can be checked in.';
    case 'ALREADY_CHECKED_IN': {
      const time = firstUseTime(error.details?.checkedInAt);
      return time
        ? `Already checked in. Original check-in time: ${time}.`
        : 'Already checked in. The original check-in time is unavailable.';
    }
    case 'RATE_LIMITED':
      return 'Too many check-in attempts. Wait briefly before trying again.';
    case 'VALIDATION':
      return 'Check the event ID and ticket token, then try again.';
    case 'NETWORK_ERROR':
      return 'Could not connect to the server. Check your connection before scanning again.';
    default:
      return 'Check-in could not be completed. Verify the ticket status before retrying.';
  }
}

function successMessage(result, eventId) {
  if (
    !result
    || result.status !== 'checked_in'
    || typeof result.reference !== 'string'
    || result.reference.trim() === ''
    || result.eventId !== eventId
    || !firstUseTime(result.checkedInAt)
  ) {
    return null;
  }
  return `Success: booking ${result.reference} checked in. First check-in time: ${firstUseTime(result.checkedInAt)}.`;
}

function redirectToLogin() {
  location.assign(authPageUrl('/login', '/checkin'));
}

async function submitCheckIn(event) {
  event.preventDefault();
  if (submitting) return;

  const eventId = eventInput.value.trim();
  const token = tokenInput.value.trim();
  if (!eventId || !token) {
    showResult('Enter the event ID and scan or paste a ticket token.', 'checkin-error');
    return;
  }

  submitting = true;
  submitButton.disabled = true;
  clearButton.disabled = true;
  eventInput.disabled = true;
  tokenInput.disabled = true;
  submitButton.textContent = 'Checking in…';
  showResult('Checking ticket…');

  try {
    const result = await api.checkIn(eventId, token);
    const message = successMessage(result, eventId);
    showResult(
      message ?? 'The server returned an unexpected response. Check the booking status before retrying.',
      message ? 'checkin-success' : 'checkin-error',
    );
  } catch (error) {
    if (error?.status === 401 || error?.code === 'UNAUTHENTICATED') {
      redirectToLogin();
      return;
    }
    showResult(checkInErrorMessage(error), 'checkin-error');
  } finally {
    submitting = false;
    submitButton.disabled = false;
    clearButton.disabled = false;
    eventInput.disabled = false;
    tokenInput.disabled = false;
    submitButton.textContent = DEFAULT_SUBMIT_TEXT;
  }
}

function clearForNextAttendee() {
  if (submitting) return;
  tokenInput.value = '';
  showResult('');
  tokenInput.focus();
}

async function initializeCheckInPage() {
  let user;
  try {
    user = await session.getCurrentUser();
  } catch {
    accessStatus.textContent = 'Could not verify your staff session. Check your connection and reload this page.';
    return;
  }

  if (!user) {
    redirectToLogin();
    return;
  }
  if (user.role !== 'staff') {
    accessStatus.textContent = 'Staff accounts only. This account cannot use the check-in page.';
    return;
  }

  accessStatus.textContent = 'Staff account verified. Use an event assigned to you.';
  content.hidden = false;
  form.addEventListener('submit', submitCheckIn);
  clearButton.addEventListener('click', clearForNextAttendee);
  tokenInput.focus();
}

export const pageReady = initializeCheckInPage();
