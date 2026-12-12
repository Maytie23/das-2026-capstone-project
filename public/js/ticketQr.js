import { qrcode } from './qr.js';

const TOKEN_PATTERN = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const MAX_TOKEN_LENGTH = 2048;
const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';
const QUIET_ZONE = 4;

export function isTicketToken(value) {
  return typeof value === 'string'
    && value.length <= MAX_TOKEN_LENGTH
    && TOKEN_PATTERN.test(value);
}

export function createTicketQr(token, { document = globalThis.document, encoder = qrcode } = {}) {
  if (!isTicketToken(token)) throw new TypeError('Ticket token is invalid');

  const code = encoder(0, 'M');
  code.addData(token, 'Byte');
  code.make();
  const moduleCount = code.getModuleCount();
  const size = moduleCount + QUIET_ZONE * 2;
  const svg = document.createElementNS(SVG_NAMESPACE, 'svg');
  svg.setAttribute('viewBox', `0 0 ${size} ${size}`);
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', 'Signed ticket QR code');
  svg.setAttribute('shape-rendering', 'crispEdges');

  const background = document.createElementNS(SVG_NAMESPACE, 'rect');
  background.setAttribute('width', String(size));
  background.setAttribute('height', String(size));
  background.setAttribute('fill', '#fff');

  let pathData = '';
  for (let row = 0; row < moduleCount; row += 1) {
    for (let column = 0; column < moduleCount; column += 1) {
      if (code.isDark(row, column)) {
        pathData += `M${column + QUIET_ZONE} ${row + QUIET_ZONE}h1v1h-1z`;
      }
    }
  }
  const modules = document.createElementNS(SVG_NAMESPACE, 'path');
  modules.setAttribute('d', pathData);
  modules.setAttribute('fill', '#000');
  svg.append(background, modules);
  return svg;
}
