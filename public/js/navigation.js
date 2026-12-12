import { el } from './ui.js';
import { session } from './session.js';

export function navigationItemsForUser(user) {
  const items = [{ label: 'Events', href: '/' }];

  if (user?.role === 'attendee') items.push({ label: 'My Tickets', href: '/tickets' });
  if (user?.role === 'organizer') items.push({ label: 'Organizer Dashboard', href: '/organizer' });
  if (user?.role === 'staff') items.push({ label: 'Staff Check-in', href: '/checkin' });

  if (user && ['attendee', 'organizer', 'staff'].includes(user.role)) {
    items.push({ label: 'Log out', action: 'logout' });
  } else {
    items.push({ label: 'Log in', href: '/login' }, { label: 'Sign up', href: '/signup' });
  }
  return items;
}

export async function initializeNavigation({
  document: pageDocument = globalThis.document,
  activeSession = session,
  location = globalThis.location,
} = {}) {
  const nav = pageDocument?.querySelector('#account-navigation');
  if (!nav) return;

  let user = null;
  let verificationError = null;
  try {
    user = await activeSession.getCurrentUser();
  } catch {
    verificationError = 'Could not verify your session. Some actions may require you to log in again.';
  }

  const items = navigationItemsForUser(user).map((item) => {
    if (item.action === 'logout') {
      return el('button', {
        type: 'button',
        class: 'nav-button',
        text: item.label,
        onclick: () => {
          try {
            activeSession.clear();
            location.assign('/');
          } catch {
            nav.append(el('span', { role: 'alert', text: 'Could not clear the session. Please try again.' }));
          }
        },
      });
    }
    return el('a', { href: item.href, text: item.label });
  });

  if (verificationError) items.push(el('span', { role: 'status', text: verificationError }));
  nav.replaceChildren(...items);
}

initializeNavigation();
