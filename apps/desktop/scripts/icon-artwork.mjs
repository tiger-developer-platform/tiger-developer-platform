/**
 * Tiger Developer Platform artwork: a database cylinder whose rings are tiger
 * stripes, with a code prompt badge (">_") at its top right. The geometry is
 * computed here; scripts/build-icons.mjs writes the SVG files and renders the
 * PNG/ICNS/ICO icons from them.
 *
 *   iconSvg()       Windows and Linux, 48 px and up: the tile fills the canvas
 *   iconSmallSvg()  Windows 16–32 px: bigger shapes, three stripes, bare chevron
 *   iconMacSvg()    macOS: the tile on the macOS icon grid, with a shadow
 *   faviconSvg()    no tile: UI header and browser tab
 */

const f = (n) => n.toFixed(1);

function cylinderParts({ cx, rx, ry, top, bottom, stripes }) {
  const ring = (y, t) => [cx + rx * Math.cos(t), y + ry * Math.sin(t)];

  /**
   * Tapered stripe that follows the cylinder's curvature from one edge inward:
   * full thickness at the edge, easing to a sharp point. `slope` lowers the tip.
   */
  const stripe = ([y, side, reach, width, slope]) => {
    const steps = 48;
    const start = side === 'left' ? Math.PI : 0;
    const end = side === 'left' ? Math.PI * (1 - reach) : Math.PI * reach;
    const upper = [], lower = [];
    for (let i = 0; i <= steps; i++) {
      const k = i / steps;
      const [x, ringY] = ring(y, start + (end - start) * k);
      const center = ringY + slope * k * k;
      const half = (width / 2) * Math.pow(1 - k, 0.8);
      upper.push([x, center - half]);
      lower.push([x, center + half]);
    }
    // Run past the silhouette so the clip path gives a clean edge.
    const edgeX = side === 'left' ? cx - rx - 24 : cx + rx + 24;
    const points = [[edgeX, upper[0][1]], ...upper, ...lower.reverse(), [edgeX, lower.at(-1)[1]]];
    return 'M' + points.map(([x, py]) => `${f(x)} ${f(py)}`).join(' L') + ' Z';
  };

  return {
    body: `M${cx - rx} ${top} V${bottom} A${rx} ${ry} 0 0 0 ${cx + rx} ${bottom} V${top} Z`,
    stripes: stripes.map(stripe).join(' '),
    lid: `<ellipse cx="${cx}" cy="${top}" rx="${rx}" ry="${ry}" fill="url(#lid)" />`,
    lidRing: (width) =>
      `<ellipse cx="${cx}" cy="${top + ry * 0.05}" rx="${f(rx * 0.7)}" ry="${f(ry * 0.62)}" fill="none" stroke="#3b82f6" stroke-opacity="0.45" stroke-width="${width}" />`,
  };
}

const gradients = `
    <linearGradient id="cylinder" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#ffffff" />
      <stop offset="0.4" stop-color="#e2e8f0" />
      <stop offset="1" stop-color="#94a3b8" />
    </linearGradient>
    <linearGradient id="lid" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#ffffff" />
      <stop offset="1" stop-color="#dbeafe" />
    </linearGradient>
    <linearGradient id="badge" x1="0.2" y1="0" x2="0.8" y2="1">
      <stop offset="0" stop-color="#fdba74" />
      <stop offset="0.45" stop-color="#f97316" />
      <stop offset="1" stop-color="#c2410c" />
    </linearGradient>`;

const tileGradients = `
    <linearGradient id="background" x1="0.15" y1="0" x2="0.85" y2="1">
      <stop offset="0" stop-color="#1e3a8a" />
      <stop offset="1" stop-color="#0b1533" />
    </linearGradient>
    <linearGradient id="gloss" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#ffffff" stop-opacity="0.09" />
      <stop offset="1" stop-color="#ffffff" stop-opacity="0" />
    </linearGradient>`;

const shadows = `
    <filter id="shadow" x="-10%" y="-10%" width="120%" height="125%">
      <feDropShadow dx="0" dy="14" stdDeviation="16" flood-color="#000000" flood-opacity="0.35" />
    </filter>`;

const softShadow = `
    <filter id="soft" x="-15%" y="-15%" width="130%" height="135%">
      <feDropShadow dx="0" dy="12" stdDeviation="14" flood-color="#000000" flood-opacity="0.4" />
    </filter>`;

/**
 * The badge sits over the cylinder's top right; a ring around it is cut out of
 * the cylinder (a mask, so it works on any background).
 */
function badgeParts({ cx, cy, r, gap, stroke, underscore }) {
  const s = r * 0.42; // chevron half height
  const x0 = cx - r * (underscore ? 0.42 : 0.2);
  const chevron = `M${f(x0)} ${f(cy - s)} L${f(x0 + s * 0.95)} ${f(cy)} L${f(x0)} ${f(cy + s)}`;
  const line = underscore
    ? `<path d="M${f(x0 + s * 1.3)} ${f(cy + s)} H${f(x0 + s * 2.25)}" />`
    : '';
  return {
    mask: (size) => `
    <mask id="cut" maskUnits="userSpaceOnUse" x="0" y="0" width="${size}" height="${size}">
      <rect width="${size}" height="${size}" fill="#ffffff" />
      <circle cx="${cx}" cy="${cy}" r="${r + gap}" fill="#000000" />
    </mask>`,
    shape: `
  <!-- Code prompt badge -->
  <circle cx="${cx}" cy="${cy}" r="${r}" fill="url(#badge)" />
  <circle cx="${cx}" cy="${cy}" r="${f(r - stroke * 0.18)}" fill="none" stroke="#ffffff" stroke-opacity="0.22" stroke-width="${f(stroke * 0.18)}" />
  <g fill="none" stroke="#ffffff" stroke-width="${stroke}" stroke-linecap="round" stroke-linejoin="round">
    <path d="${chevron}" />${line ? `\n    ${line}` : ''}
  </g>`,
  };
}

const cylinder = (parts, ringWidth, filter) => `
  <!-- Database cylinder with tiger stripes -->
  <g mask="url(#cut)">
    <g${filter ? ' filter="url(#soft)"' : ''}>
      <path d="${parts.body}" fill="url(#cylinder)" />
      <path clip-path="url(#body)" fill="#0f172a" d="${parts.stripes}" />
      ${parts.lid}
      ${parts.lidRing(ringWidth)}
    </g>
  </g>`;

const header = (text) => `  <!--
${text}
  -->`;

// --- Full artwork (1024 canvas, the tile fills it) ---

const full = cylinderParts({
  cx: 452, rx: 262, ry: 76, top: 340, bottom: 812,
  stripes: [
    [430, 'left', 0.54, 80, 32],
    [497, 'right', 0.46, 68, 26],
    [568, 'left', 0.4, 62, 22],
    [630, 'right', 0.56, 80, 32],
    [703, 'left', 0.5, 74, 28],
    [760, 'right', 0.38, 58, 18],
  ],
});
const fullBadge = badgeParts({ cx: 768, cy: 262, r: 168, gap: 30, stroke: 46, underscore: true });

const tile = (size, radius, filter) => `
  <!-- Background -->
  <rect width="${size}" height="${size}" rx="${radius}" fill="url(#background)"${filter ? ' filter="url(#shadow)"' : ''} />
  <rect width="${size}" height="${size / 2}" rx="${radius}" fill="url(#gloss)" />`;

const fullArtwork = (shadow) => `${tile(1024, 200, shadow)}
${cylinder(full, 11, true)}
${fullBadge.shape}`;

export const iconSvg = () => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">
${header(`    Tiger Developer Platform application icon for Windows and Linux (source):
    a database cylinder whose rings are tiger stripes, with a code prompt badge.
    The tile fills the canvas; sizes up to 32 px use icon-small.svg, macOS uses
    icon-mac.svg. Generated with the PNG/ICNS/ICO outputs by scripts/build-icons.mjs.`)}
  <defs>${tileGradients}${gradients}${softShadow}${fullBadge.mask(1024)}
    <clipPath id="body"><path d="${full.body}" /></clipPath>
  </defs>
${fullArtwork(false)}
</svg>
`;

// macOS: the same artwork scaled onto the 824 px tile of the macOS icon grid.
export const iconMacSvg = () => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">
${header(`    Tiger Developer Platform application icon for macOS: the artwork of
    icon.svg on the 824×824 tile of the macOS icon grid, with a shadow.
    Generated by scripts/build-icons.mjs.`)}
  <defs>${tileGradients}${gradients}${shadows}${softShadow}${fullBadge.mask(1024)}
    <clipPath id="body"><path d="${full.body}" /></clipPath>
  </defs>
  <g transform="translate(100 100) scale(${824 / 1024})">
${fullArtwork(true)}
  </g>
</svg>
`;

// --- Small artwork (16–32 px): bigger shapes, three bold stripes, no shadows ---

const small = cylinderParts({
  cx: 420, rx: 300, ry: 88, top: 360, bottom: 880,
  stripes: [
    [500, 'left', 0.6, 124, 36],
    [630, 'right', 0.6, 124, 36],
    [760, 'left', 0.56, 114, 30],
  ],
});
const smallBadge = badgeParts({ cx: 770, cy: 254, r: 214, gap: 40, stroke: 78, underscore: false });

export const iconSmallSvg = () => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">
${header(`    Tiger Developer Platform icon, simplified for 16–32 px (Windows .ico small
    sizes): bigger shapes, three bold stripes, a bare chevron and no shadows.
    Generated by scripts/build-icons.mjs.`)}
  <defs>${tileGradients}${gradients}${smallBadge.mask(1024)}
    <clipPath id="body"><path d="${small.body}" /></clipPath>
  </defs>
${tile(1024, 200, false)}
${cylinder(small, 20, false)}
${smallBadge.shape}
</svg>
`;

// --- Favicon: no tile ---

const mark = cylinderParts({
  cx: 430, rx: 330, ry: 96, top: 330, bottom: 900,
  stripes: [
    [480, 'left', 0.6, 136, 40],
    [626, 'right', 0.6, 136, 40],
    [772, 'left', 0.56, 124, 34],
  ],
});
const markBadge = badgeParts({ cx: 786, cy: 236, r: 200, gap: 40, stroke: 64, underscore: true });

export const faviconSvg = () => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="80 20 940 1000">
  <!-- Tiger Developer Platform mark (UI header and browser tab). Generated by apps/desktop/scripts/build-icons.mjs. -->
  <defs>${gradients}${markBadge.mask(1100)}
    <clipPath id="body"><path d="${mark.body}" /></clipPath>
  </defs>
${cylinder(mark, 24, false)}
${markBadge.shape}
</svg>
`;
