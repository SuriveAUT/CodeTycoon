import { safeToken } from './sanitize.js';

// id und Klassen landen in Attributen: nur sichere Zeichen (Ressourcen-Schlüssel können aus dem Spielstand kommen)
export function getIcon(id, cls = '') {
  const classes = String(cls ?? '').split(/\s+/).map(safeToken).filter(Boolean).join(' ');
  return `<svg class="icon ${classes}"><use href="#icon-${safeToken(id)}"></use></svg>`;
}

export function resIcon(res, cls = '') {
  return getIcon(res, `res-${safeToken(res)} ${cls}`);
}

import { CATEGORIES } from '../data/buildings.js';

export const CATEGORY_ICONS = Object.fromEntries(CATEGORIES.map(c => [c.id, c.icon]));
