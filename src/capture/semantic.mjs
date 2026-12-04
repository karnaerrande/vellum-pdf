
import { MAX_DOM_DEPTH } from '../util/binary.mjs';

function toRoman(num) {
  if (num <= 0 || num >= 4000) return String(num);
  const table = [
    [1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'],
    [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'],
    [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']
  ];
  let out = '';
  let v = num;
  for (const [val, sym] of table) {
    while (v >= val) {
      out += sym;
      v -= val;
    }
  }
  return out;
}

function toAlpha(num) {
  if (num <= 0) return String(num);
  let out = '';
  let v = num;
  while (v > 0) {
    v--;
    out = String.fromCharCode(97 + (v % 26)) + out;
    v = Math.floor(v / 26);
  }
  return out;
}

function computeListIndex(li, win) {
  if (li.hasAttribute('value')) {
    const explicit = parseInt(li.getAttribute('value'), 10);
    if (Number.isFinite(explicit)) return explicit;
  }
  const parent = li.parentElement;
  if (!parent) return 1;
  const reversed = parent.hasAttribute('reversed');
  const siblings = Array.from(parent.children).filter(
    c => c.tagName === 'LI' && win.getComputedStyle(c).display !== 'none'
  );
  const startAttr = parent.hasAttribute('start') ? parseInt(parent.getAttribute('start'), 10) : NaN;
  let current = Number.isFinite(startAttr) ? startAttr : reversed ? siblings.length : 1;
  for (const sib of siblings) {
    if (sib.hasAttribute('value')) {
      const v = parseInt(sib.getAttribute('value'), 10);
      if (Number.isFinite(v)) current = v;
    }
    if (sib === li) return current;
    current += reversed ? -1 : 1;
  }
  return 1;
}

function resolveListMarker(el, st, win) {
  if (st.display !== 'list-item') return null;
  const type = st.listStyleType || 'none';
  if (type === 'none') return null;
  if (st.listStyleImage && st.listStyleImage !== 'none') return { unsupportedImage: true };
  if (type === 'disc') return { kind: 'disc', text: '•' };
  if (type === 'circle') return { kind: 'circle', text: '◦' };
  if (type === 'square') return { kind: 'square', text: '▪' };
  const idx = computeListIndex(el, win);
  if (type === 'decimal') return { kind: 'text', text: `${idx}.` };
  if (type === 'decimal-leading-zero') return { kind: 'text', text: `${String(idx).padStart(2, '0')}.` };
  if (type === 'lower-alpha' || type === 'lower-latin') return { kind: 'text', text: `${toAlpha(idx)}.` };
  if (type === 'upper-alpha' || type === 'upper-latin') return { kind: 'text', text: `${toAlpha(idx).toUpperCase()}.` };
  if (type === 'lower-roman') return { kind: 'text', text: `${toRoman(idx).toLowerCase()}.` };
  if (type === 'upper-roman') return { kind: 'text', text: `${toRoman(idx)}.` };
  return { kind: 'disc', text: '•' };
}

const VALID_STRUCT_ROLES = new Set([
  'Document', 'Part', 'Art', 'Sect', 'Div', 'BlockQuote', 'Caption',
  'H', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'P',
  'L', 'LI', 'Lbl', 'LBody',
  'Table', 'THead', 'TBody', 'TFoot', 'TR', 'TH', 'TD',
  'Span', 'Quote', 'Note', 'Reference', 'Code', 'Link', 'Figure', 'Formula'
]);

const ARIA_ROLE_MAP = {
  article: 'Art',
  region: 'Sect',
  main: 'Sect',
  navigation: 'Sect',
  complementary: 'Sect',
  banner: 'Div',
  contentinfo: 'Div',
  group: 'Div',
  list: 'L',
  listitem: 'LI',
  table: 'Table',
  grid: 'Table',
  rowgroup: 'TBody',
  row: 'TR',
  columnheader: 'TH',
  rowheader: 'TH',
  cell: 'TD',
  gridcell: 'TD',
  img: 'Figure',
  figure: 'Figure',
  blockquote: 'BlockQuote',
  code: 'Code',
  link: 'Link',
  paragraph: 'P'
};

// DOM-order semantic capture with list Lbl/LBody, <figure>, ARIA roles, and table Headers/ID mapping.
function semanticCapture(root) {
  const nodes = [];
  const map = new WeakMap();
  const lblMap = new WeakMap();
  const issues = [];
  const doc = root.ownerDocument;
  const win = doc.defaultView;

  const create = (role, parent, extra = {}) => {
    const id = nodes.length;
    nodes.push({ id, role, parent, kids: [], ...extra });
    if (parent !== null) nodes[parent].kids.push(id);
    return id;
  };

  const documentId = create('Document', null);
  const lang = root.closest('[lang]')?.lang || doc.documentElement.lang || '';
  if (!lang) issues.push('Document language missing');

  const tagRoles = {
    ARTICLE: 'Art', SECTION: 'Sect', MAIN: 'Sect', NAV: 'Sect', ASIDE: 'Sect',
    HEADER: 'Div', FOOTER: 'Div',
    H1: 'H1', H2: 'H2', H3: 'H3', H4: 'H4', H5: 'H5', H6: 'H6',
    P: 'P', UL: 'L', OL: 'L', LI: 'LI',
    TABLE: 'Table', THEAD: 'THead', TBODY: 'TBody', TFOOT: 'TFoot', TR: 'TR', TH: 'TH', TD: 'TD', CAPTION: 'Caption',
    BLOCKQUOTE: 'BlockQuote', FIGURE: 'Figure', FIGCAPTION: 'Caption',
    A: 'Link', IMG: 'Figure', CODE: 'Code',
    SPAN: 'Span', STRONG: 'Span', EM: 'Span', B: 'Span', I: 'Span', S: 'Span', DEL: 'Span', MARK: 'Span'
  };

  function walk(el, parent, hidden = false, depth = 0) {
    if (depth > MAX_DOM_DEPTH) throw Error('DOM nesting exceeds maximum supported depth');
    if (el.nodeType === 3) {
      if (el.data.trim() || (el.data.includes(' ') && el.parentElement && win.getComputedStyle(el.parentElement).display.startsWith('inline'))) {
        map.set(el, hidden ? null : create('Span', parent));
      } else {
        map.set(el, hidden ? null : parent);
      }
      return;
    }
    if (el.nodeType !== 1) return;
    const st = win.getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden' || st.visibility === 'collapse' || Number(st.opacity) === 0) return;

    hidden = hidden || el.getAttribute('aria-hidden') === 'true';
    const tag = el.tagName.toUpperCase();
    const aria = el.getAttribute('role')?.trim().toLowerCase();
    const decorative = (tag === 'IMG' && el.getAttribute('alt') === '') || aria === 'presentation' || aria === 'none';

    if (hidden || (tag === 'IMG' && el.getAttribute('alt') === '')) {
      map.set(el, null);
      for (const child of el.childNodes) walk(child, parent, true, depth + 1);
      return;
    }

    let role = tagRoles[tag] || (tag === 'SVG' ? 'Figure' : st.display.startsWith('inline') ? 'Span' : 'Div');
    if (aria) {
      if (aria === 'presentation' || aria === 'none') {
        role = 'Div';
      } else if (aria === 'heading') {
        const lvl = Math.min(6, Math.max(1, parseInt(el.getAttribute('aria-level') || '2', 10) || 2));
        role = 'H' + lvl;
      } else if (ARIA_ROLE_MAP[aria]) {
        role = ARIA_ROLE_MAP[aria];
      } else {
        issues.push('ARIA role not mapped: ' + aria);
      }
    }

    // Avoid nested /Figure inside /Figure when <figure> wraps an <svg> or <img> alongside <figcaption>
    if ((tag === 'SVG' || tag === 'IMG') && nodes[parent]?.role === 'Figure') {
      const alt = el.getAttribute('alt') ?? el.getAttribute('aria-label') ?? el.querySelector?.('title')?.textContent;
      if (alt && !nodes[parent].alt) nodes[parent].alt = alt;
      map.set(el, parent);
      return;
    }

    const extra = {};
    if (el.hasAttribute('lang') && el.lang) extra.lang = el.lang;
    if (role === 'Figure') {
      const figCaption = tag === 'FIGURE' ? el.querySelector('figcaption')?.textContent?.trim() : null;
      const childGraphicAlt = tag === 'FIGURE'
        ? (el.querySelector('[alt]')?.getAttribute('alt') || el.querySelector('[aria-label]')?.getAttribute('aria-label') || el.querySelector('svg title')?.textContent)
        : null;
      const alt = el.getAttribute('alt') ?? el.getAttribute('aria-label') ?? el.querySelector?.('title')?.textContent ?? childGraphicAlt ?? figCaption;
      if (alt) extra.alt = alt;
      else issues.push('Figure missing alternative text');
    }

    if (role === 'TH') {
      const scope = (el.getAttribute('scope') || '').toLowerCase();
      if (scope === 'row' || scope === 'rowgroup' || aria === 'rowheader') extra.scope = 'Row';
      else if (scope === 'col' || scope === 'colgroup' || aria === 'columnheader') extra.scope = 'Column';
      else if (scope === 'both') extra.scope = 'Both';
      else issues.push('Table header scope not explicit');
      if (el.id) extra.elemId = el.id;
    }
    if (role === 'TH' || role === 'TD') {
      extra.rowSpan = el.rowSpan || 1;
      extra.colSpan = el.colSpan || 1;
      if (el.hasAttribute('headers')) {
        const hdrs = el.getAttribute('headers').trim().split(/\s+/).filter(Boolean);
        if (hdrs.length) extra.headers = hdrs;
      }
    }

    const id = create(role, parent, extra);
    map.set(el, id);
    let target = id;
    if (role === 'LI') {
      const marker = resolveListMarker(el, st, win);
      if (marker?.unsupportedImage) {
        issues.push('Custom list-style-image marker not captured as Lbl');
      } else if (marker) {
        const lblId = create('Lbl', id);
        lblMap.set(el, lblId);
      }
      target = create('LBody', id);
    }
    if (tag === 'IMG' || tag === 'SVG') return;
    for (const child of el.childNodes) walk(child, target, hidden, depth + 1);
  }

  walk(root, documentId, false, 0);
  return { nodes, map, lblMap, lang, issues };
}

export { toRoman, toAlpha, computeListIndex, resolveListMarker, VALID_STRUCT_ROLES, ARIA_ROLE_MAP, semanticCapture };
