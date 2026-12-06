import * as api from '../api.js';
import { el, clear, formatMoney, formatDate } from '../ui.js';
import { createLatestRequestRunner } from '../latestRequest.js';

const form = document.querySelector('#filters');
const list = document.querySelector('#events');
const status = document.querySelector('#status');
const citySelect = document.querySelector('#city');
const runLatestRequest = createLatestRequestRunner();

function readFilters() {
  const data = new FormData(form);
  const maxNaira = data.get('maxPrice');
  return {
    q: data.get('q'),
    city: data.get('city'),
    from: data.get('from') || undefined,
    to: data.get('to') || undefined,
    sort: data.get('sort'),
    onlyAvailable: data.get('onlyAvailable') === 'on',
    // The screen takes naira; the API takes whole cents. Convert once, here.
    maxPriceCents: maxNaira === '' ? undefined : Math.round(Number(maxNaira) * 100),
  };
}

function card(event) {
  const hasPrice = Number.isSafeInteger(event.minPriceCents);
  return el('li', { class: 'card' }, [
    el('h2', {}, [el('a', { href: `/event?id=${encodeURIComponent(event.id)}`, text: event.title })]),
    el('p', { class: 'meta', text: `${event.city} · ${event.venue}` }),
    el('p', { class: 'meta', text: formatDate(event.startsAt) }),
    el('p', { class: 'price', text: hasPrice ? `From ${formatMoney(event.minPriceCents)}` : 'Price not available' }),
    event.seatsLeft === 0
      ? el('p', { class: 'badge badge-soldout', text: 'Sold out' })
      : el('p', { class: 'meta', text: `${event.seatsLeft} seats left` }),
  ]);
}

async function load() {
  status.textContent = 'Loading events…';
  clear(list);
  await runLatestRequest(
    () => api.listEvents(readFilters()),
    ({ events }) => {
      clear(list);
      if (events.length === 0) {
        status.textContent = 'No events match. Try changing the filters.';
        return;
      }
      status.textContent = `${events.length} event(s) found`;
      list.append(...events.map(card));
    },
    (error) => {
      clear(list);
      status.textContent = `Could not load events: ${error.message}`;
    },
  );
}

async function fillCities() {
  try {
    const { events } = await api.listEvents();
    const cities = [...new Set(events.map((e) => e.city))].sort();
    citySelect.append(...cities.map((city) => el('option', { value: city, text: city })));
  } catch (error) {
    status.textContent = `Could not load event cities: ${error.message}`;
  }
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  load();
});
for (const id of ['city', 'from', 'to', 'sort', 'onlyAvailable']) {
  document.querySelector(`#${id}`).addEventListener('change', load);
}

await fillCities();
load();
