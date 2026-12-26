import { type DisplayNode, type EdgeSurface, paint, radius, labelOffsets, imports } from './edges';
import { height, width, type Network } from './layout';
import { describeNode, isFolder } from './folders';
import { languageColor } from '../theme';

function safe(text: string) {
  return text
    .replace(/[\u0000-\u001f\ufffe\uffff]/g, '�')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function edges(net: Network, nodes: DisplayNode[], spatial: boolean, focus: number) {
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
  paint(surface, net, nodes, spatial, focus);
  return out.join('');
}

// Keep the whole graph in the export, including areas outside the viewport.
// Normalize the fit zoom so vector labels remain legible at any screen size.
export function graphSvg(net: Network, projected: DisplayNode[], zoom: number, spatial: boolean, focus: number) {
  if (!projected.length) throw new Error('No nodes to export');
  const xs = projected.map((p) => p.x);
  const ys = projected.map((p) => p.y);
  const left = Math.min(...xs),
    top = Math.min(...ys);
  const w = Math.ceil((Math.max(...xs) - left) / zoom + 340);
  const h = Math.ceil((Math.max(...ys) - top) / zoom + 172);
  const nodes = projected.map((p) => ({
    x: (p.x - left) / zoom + 170,
    y: (p.y - top) / zoom + 86,
    z: p.z,
    scale: p.scale / zoom,
  }));
  const labels = spatial ? labelOffsets(net, nodes, focus) : undefined;
  const order = nodes.map((_, i) => i).sort((i, j) => nodes[i].z - nodes[j].z);
  const markup = order.map((i) => {
    const { x, y } = nodes[i];
    const { language, path } = net.nodes[i];
    const limit = (s: string) => safe(s.length > 20 ? s.slice(0, 19) + '…' : s);
    const { name, subtitle } = describeNode(net.nodes[i]);
    const basename = limit(name);
    const folder = limit(subtitle);
    const color = isFolder(net.nodes[i]) ? '#ffc769' : languageColor(language);
    const border = focus === i ? imports : '#344153';
    const tag = labels?.get(i);
    const shape = spatial
      ? `
      <circle r="${radius(net, i, nodes[i])}" fill="${color}" stroke="${border}" stroke-width="2"/>
      ${tag ? `<text x="${tag.x}" y="${tag.y + 4}" text-anchor="middle" stroke="#0c1017" stroke-width="4" paint-order="stroke">${basename}</text>` : ''}`
      : `<rect x="${-width / 2}" y="${-height / 2}" width="${width}" height="${height}" rx="8" fill="#141a24" stroke="${border}"/>
      <circle cx="-72" r="5" fill="${color}"/>
      <text x="-59" y="-2" font-weight="bold">${basename}</text>
      <text x="-59" y="15" font-size="11" fill="#92a0b5">${folder}</text>`;
    return `<g transform="translate(${x},${y})"><title>${safe(path)}</title>${shape}</g>`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" font-family="sans-serif" font-size="12" fill="#e5ebf5">
    <title>Yggdrasil dependency graph</title>
    <rect width="100%" height="100%" fill="#0c1017"/>
    ${edges(net, nodes, spatial, focus)}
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
