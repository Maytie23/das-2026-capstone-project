import { DomainError } from './errors.js';

export const WAITLIST_OFFER_WINDOW_MS = 10 * 60 * 1000;

export function validateWaitlistQuantity(quantity) {
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 10) {
    throw new DomainError('VALIDATION', 'quantity must be between 1 and 10');
  }
  return quantity;
}
