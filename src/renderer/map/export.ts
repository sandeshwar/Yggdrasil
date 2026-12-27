import { type DisplayNode, type EdgeSurface, paint, radius, labelOffsets } from './edges';
import { cubeFaces, type Orientation } from './cube';
import { height, width, initialOrientation, type Network } from './layout';
import { isFolder } from './folders';
import { measureMap, type Lens } from './lenses';
import { languageColor, themes, type Scheme, type ThemeColors } from '../theme';

function safe(text: string) {
  return text
    .replace(/[\u0000-\u001f\ufffe\uffff]/g, '�')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function edges(
  net: Network,
  nodes: DisplayNode[],
  spatial: boolean,
  focus: number,
  orientation: Orientation,
  colors: ThemeColors,
) {
  let path = '';
  const out: string[] = [];
  const xy = (...values: number[]) => values.map((n) => +n.toFixed(2)).join(' ');
  const surface: EdgeSurface = {
    strokeStyle: '',
    fillStyle: '',
    lineWidth: 1,
    globalAlpha: 1,
    beginPath() {
      path = '';
    },
    moveTo(x, y) {
      path += 'M' + xy(x, y);
    },
    lineTo(x, y) {
      path += 'L' + xy(x, y);
    },
    bezierCurveTo(...points) {
      path += 'C' + xy(...points);
    },
    arc(x, y, r) {
      // The edge painter uses complete circles for connection ports.
      path += `M${xy(x - r, y)}A${xy(r, r, 0, 1, 0, x + r, y)}A${xy(r, r, 0, 1, 0, x - r, y)}`;
    },
    stroke() {
      out.push(
        `<path d="${path}" stroke="${this.strokeStyle}" stroke-width="${this.lineWidth}" fill="none" opacity="${this.globalAlpha}"/>`,
      );
    },
    fill() {
      out.push(`<path d="${path}" fill="${this.fillStyle}" opacity="${this.globalAlpha}"/>`);
    },
  };
  paint(surface, net, nodes, spatial, focus, orientation, colors);
  return out.join('');
}

// Keep the whole graph in the export, including areas outside the viewport.
// Normalize the fit zoom so vector labels remain legible at any screen size.
export function graphSvg(
  net: Network,
  projected: DisplayNode[],
  zoom: number,
  spatial: boolean,
  focus: number,
  orientation: Orientation = initialOrientation,
  scheme: Scheme = 'light',
  lens: Lens = 'language',
) {
  const colors = themes[scheme];
  const overlay = measureMap(net, lens, scheme);
  if (!projected.length) throw new Error('No nodes to export');
  const xs = projected.map((p) => p.x);
  const ys = projected.map((p) => p.y);
  const left = Math.min(...xs),
    top = Math.min(...ys);
  // Side labels need room for the projected block and the full tag.
  const margin = spatial ? 230 : 170;
  const w = Math.ceil((Math.max(...xs) - left) / zoom + margin * 2);
  const h = Math.ceil((Math.max(...ys) - top) / zoom + 172);
  const nodes = projected.map((p) => ({
    x: (p.x - left) / zoom + margin,
    y: (p.y - top) / zoom + 86,
    z: p.z,
    scale: p.scale / zoom,
  }));
  const labels = spatial ? labelOffsets(net, nodes, focus) : undefined;
  const order = nodes.map((_, i) => i).sort((i, j) => nodes[i].z - nodes[j].z);
  const faces = spatial ? cubeFaces(orientation) : [];
  const markup = order.map((i) => {
    const { x, y } = nodes[i];
    const { language, path } = net.nodes[i];
    const limit = (s: string) => safe(s.length > 20 ? s.slice(0, 19) + '…' : s);
    const { name, subtitle, context } = net.descriptions[i];
    const basename = limit(!spatial && context && isFolder(net.nodes[i]) ? name + ' · ' + subtitle : name);
    const folder = limit(context || subtitle);
    const color = isFolder(net.nodes[i]) ? colors.folder : languageColor(language, scheme);
    const selected = focus === i;
    const metric = overlay?.measures[i];
    const tint = metric?.color ?? (selected ? colors.signal : color);
    const tag = labels?.get(i);
    const scale = radius(net, i, nodes[i]);
    const block = faces
      .map(({ points, axis }) => {
        const polygon = `<polygon transform="scale(${scale})" points="${points}"`;
        return `${polygon} fill="${tint}" stroke="${tint}" stroke-width=".04"/>
        ${polygon} fill="${axis === 0 ? 'black' : 'white'}" opacity="${[0.24, 0.58, 0][axis]}"/>`;
      })
      .join('');
    const shape = spatial
      ? `
      ${block}
      ${metric ? `<text y="3" font-family="monospace" font-size="10" text-anchor="middle" stroke="${tint}" stroke-width="3" paint-order="stroke" fill="${colors.inverse}">${safe(metric.badge)}</text>` : ''}
      ${tag ? `<text x="${tag.x}" y="${tag.y + (context ? -3 : 4)}" text-anchor="middle" stroke="${colors.paper}" stroke-width="4" paint-order="stroke">${basename}${context ? `<tspan x="${tag.x}" dy="14">${limit(context)}</tspan>` : ''}</text>` : ''}`
      : `<rect x="${-width / 2}" y="${-height / 2}" width="${width}" height="${height}" rx="4" fill="${selected ? colors.ink : colors.panel}" stroke="${colors.outline}"/>
      ${metric ? `<rect x="-84" y="-11" width="22" height="22" rx="3" fill="${tint}"/><text x="-73" y="4" font-family="monospace" font-size="10" text-anchor="middle" fill="${colors.inverse}">${safe(metric.badge)}</text>` : `<circle cx="-72" r="5" fill="${tint}"/>`}
      <text x="-59" y="-2" fill="${selected ? colors.inverse : colors.ink}" font-weight="bold">${basename}</text>
      <text x="-59" y="15" font-size="11" fill="${selected ? colors.secondary : colors.dim}">${folder}</text>`;
    return `<g transform="translate(${x},${y})"><title>${safe(path)}${isFolder(net.nodes[i]) ? ' · ' + safe(subtitle) : ''}${metric ? ' · ' + safe(metric.description) : ''}</title>${shape}</g>`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" font-family="sans-serif" font-size="12" fill="${colors.ink}">
    <title>Yggdrasil dependency graph</title>
    <rect width="100%" height="100%" fill="${colors.paper}"/>
    ${overlay ? `<text x="16" y="20" font-weight="bold">${safe(overlay.title + ' · ' + overlay.summary + ' in view')}</text><desc>${safe(overlay.description)}</desc>` : ''}
    ${edges(net, nodes, spatial, focus, orientation, colors)}
    ${markup.join('')}
  </svg>`;
}

export function downloadGraph(source: string) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([source], { type: 'image/svg+xml;charset=utf-8' }));
  link.download = 'dependencies.svg';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}
