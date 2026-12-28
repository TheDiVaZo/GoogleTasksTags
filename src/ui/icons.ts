const SVG_NS = 'http://www.w3.org/2000/svg';

function createSvg(pathD: string, size = 20, extraAttrs: Record<string, string> = {}): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'currentColor');
  svg.setAttribute('aria-hidden', 'true');
  for (const [key, val] of Object.entries(extraAttrs)) {
    svg.setAttribute(key, val);
  }
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', pathD);
  svg.appendChild(path);
  return svg;
}

export const Icons = {
  paperclip(size = 18): SVGSVGElement {
    return createSvg(
      'M20.5 11 11 20.5a6 6 0 0 1-8.5-8.5l10-10a4 4 0 0 1 5.7 5.7L8.7 17.2a2 2 0 0 1-2.8-2.8L15 5.3',
      size, { fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8', 'stroke-linecap': 'round' },
    );
  },

  tasks(size = 20): SVGSVGElement {
    return createSvg('M20 12a8 8 0 1 1-5.2-7.5l1.55-1.54A10 10 0 1 0 22 12c0-1.18-.2-2.26-.57-3.27l-1.61 1.61c.12.54.18 1.09.18 1.66zM6.4 10.8 5 12.2l5 5L22 5.3l-1.4-1.4L10 14.4z', size);
  },

  addTask(size = 20): SVGSVGElement {
    return createSvg(
      'M12 21a9 9 0 1 1 4.4-16.85M7 11.5l3.5 3.5L21 4.5M18.5 13v9M14 17.5h9',
      size,
      { fill: 'none', stroke: 'currentColor', 'stroke-width': '2' },
    );
  },

  dragGrip(size = 18): SVGSVGElement {
    return createSvg('M8 4h3v3H8zM14 4h3v3h-3zM8 10h3v3H8zM14 10h3v3h-3zM8 16h3v3H8zM14 16h3v3h-3z', size);
  },

  filterSearch(size = 20): SVGSVGElement {
    return createSvg(
      'M15.5 14h-.79l-.28-.27A6.47 6.47 0 0 0 16 9.5 6.5 6.5 0 1 0 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z',
      size,
    );
  },

  labelTag(size = 20): SVGSVGElement {
    return createSvg(
      'M17.63 5.84C17.27 5.33 16.67 5 16 5L5 5.01C3.9 5.01 3 5.9 3 7v10c0 1.1.9 1.99 2 1.99L16 19c.67 0 1.27-.33 1.63-.84L22 12l-4.37-6.16zM16 17H5V7h11l3.55 5L16 17z',
      size,
    );
  },

  checkboxUnchecked(size = 20): SVGSVGElement {
    return createSvg(
      'M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 18c-4.42 0-8-3.58-8-8s3.58-8 8-8 8 3.58 8 8-3.58 8-8 8z',
      size,
    );
  },

  checkboxChecked(size = 20): SVGSVGElement {
    return createSvg('M9 16.17 4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z', size);
  },

  starOutline(size = 18): SVGSVGElement {
    return createSvg(
      'M22 9.24l-7.19-.62L12 2 9.19 8.63 2 9.24l5.46 4.73L5.82 21 12 17.27 18.18 21l-1.63-7.03L22 9.24zM12 15.4l-3.76 2.27 1-4.28-3.32-2.88 4.38-.38L12 6.1l1.71 4.04 4.38.38-3.32 2.88 1 4.28L12 15.4z',
      size,
    );
  },

  starFilled(size = 18): SVGSVGElement {
    return createSvg(
      'M12 17.27 18.18 21l-1.64-7.03L22 9.24l-7.19-.61L12 2 9.19 8.63 2 9.24l5.46 4.73L5.82 21z',
      size,
    );
  },

  deadline(size = 18): SVGSVGElement {
    return createSvg(
      'M20.7 9.7a9 9 0 1 1-6.4-6.4M17.3 11a5.4 5.4 0 1 1-4.3-4.3' +
      'M13.5 12a1.5 1.5 0 1 1-1.5-1.5M12 12l6.3-6.3M17.5 6.5V4.4L20 2v2h2l-2.4 2.5z',
      size, { fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' },
    );
  },

  calendar(size = 18): SVGSVGElement {
    return createSvg(
      'M19 4h-1V2h-2v2H8V2H6v2H5c-1.11 0-1.99.9-1.99 2L3 20a2 2 0 0 0 2 2h14c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2zm0 16H5V10h14v10zm0-12H5V6h14v2z',
      size,
    );
  },

  schedule(size = 16): SVGSVGElement {
    return createSvg(
      'M11.99 2C6.47 2 2 6.48 2 12s4.47 10 9.99 10C17.52 22 22 17.52 22 12S17.52 2 11.99 2zM12 20c-4.42 0-8-3.58-8-8s3.58-8 8-8 8 3.58 8 8-3.58 8-8 8zm.5-13H11v6l5.25 3.15.75-1.23-4.5-2.67z',
      size,
    );
  },

  addSubtask(size = 18): SVGSVGElement {
    return createSvg(
      'M19 15l-6 6-1.42-1.42L15.17 16H4V4h2v10h9.17l-3.59-3.58L13 9l6 6z',
      size,
    );
  },

  openParent(size = 18): SVGSVGElement {
    return createSvg(
      'M9 3 3 9l6 6M4 9h11a5 5 0 0 1 5 5v6',
      size, { fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' },
    );
  },

  edit(size = 18): SVGSVGElement {
    return createSvg('M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04a1 1 0 0 0 0-1.41l-2.34-2.34a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z', size);
  },

  palette(size = 18): SVGSVGElement {
    return createSvg(
      'M12 2a10 10 0 1 0 0 20c1.8 0 3-1.6 2.3-3.3l-.5-1.2c-.3-.8.2-1.5 1-1.5H17a5 5 0 0 0 5-5c0-5-4.7-9-10-9Z' +
      'M5.5 10a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3Zm3-5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3Z' +
      'M14.5 5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3Zm3.5 4a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3Z',
      size, { 'fill-rule': 'evenodd' },
    );
  },

  trash(size = 18): SVGSVGElement {
    return createSvg(
      'M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z',
      size,
    );
  },

  close(size = 18): SVGSVGElement {
    return createSvg(
      'M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z',
      size,
    );
  },

  refresh(size = 18): SVGSVGElement {
    return createSvg(
      'M17.65 6.35A7.958 7.958 0 0 0 12 4c-4.42 0-7.99 3.58-7.99 8s3.57 8 7.99 8c3.73 0 6.84-2.55 7.73-6h-2.08A5.99 5.99 0 0 1 12 18c-3.31 0-6-2.69-6-6s2.69-6 6-6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z',
      size,
    );
  },

  chevronDown(size = 18): SVGSVGElement {
    return createSvg('M7.41 8.59 12 13.17l4.59-4.58L18 10l-6 6-6-6 1.41-1.41z', size);
  },

  chevronRight(size = 18): SVGSVGElement {
    return createSvg('M8.59 16.59 13.17 12 8.59 7.41 10 6l6 6-6 6-1.41-1.41z', size);
  },

  plus(size = 14): SVGSVGElement {
    return createSvg('M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z', size);
  },

  list(size = 14): SVGSVGElement {
    return createSvg(
      'M3 13h2v-2H3v2zm0 4h2v-2H3v2zm0-8h2V7H3v2zm4 4h14v-2H7v2zm0 4h14v-2H7v2zM7 7v2h14V7H7z',
      size,
    );
  },
};
