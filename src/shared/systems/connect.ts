import {
  systemLimits,
  type ForeignKey,
  type SystemLink,
  type SystemNode,
  type SystemsResult,
} from '../systems.js';

function keys(label: string) {
  const name = label.toLowerCase();
  return name.includes('.') ? [name, name.split('.').pop()!] : [name];
}

export function connect(result: SystemsResult) {
  const targets = new Map<string, SystemNode[]>();
  const parts = new Map<number, string[]>();
  function register(key: string, node: SystemNode) {
    const candidates = targets.get(key) ?? [];
    candidates.push(node);
    targets.set(key, candidates);
  }
  function routeKey(item: SystemNode) {
    return 'route/' + item.method + '/' + parts.get(item.id)!.length;
  }
  for (const item of result.nodes) {
    if (item.dynamic) continue;
    if (item.kind === 'route' || item.kind === 'request') {
      parts.set(item.id, item.label.split('/'));
      if (item.kind === 'route') register(routeKey(item), item);
    } else if (item.kind === 'table') {
      const names = new Set(keys(item.label));
      if (item.model) names.add(item.model.toLowerCase());
      for (const name of names) register('table/' + name, item);
    } else if (item.kind === 'subscriber') register('topic/' + item.label, item);
  }
  let checked = 0;
  function pair(source: SystemNode, key: string, kind: SystemLink['kind'], ref?: ForeignKey) {
    const matches: SystemNode[] = [];
    for (const target of targets.get(key) ?? []) {
      if (++checked > systemLimits.comparisons || result.links.length + matches.length >= systemLimits.links)
        return false;
      if (kind === 'calls') {
        const request = parts.get(source.id)!;
        const pattern = parts.get(target.id)!;
        if (!pattern.every((part, i) => part === request[i] || (part[0] === ':' && !!request[i]))) continue;
      }
      matches.push(target);
    }
    for (const target of matches) {
      result.links.push({
        from: source.id,
        to: target.id,
        kind,
        line: ref?.line ?? source.line,
        ambiguous: kind !== 'delivers' && matches.length > 1,
        ...(ref?.column ? { column: ref.column } : {}),
        ...(ref?.target ? { target: ref.target } : {}),
      });
    }
    return true;
  }
  for (const item of result.nodes) {
    if (item.dynamic) continue;
    let ok = true;
    switch (item.kind) {
      case 'request':
        ok = pair(item, routeKey(item), 'calls');
        break;
      case 'read':
      case 'write':
        ok = pair(item, 'table/' + item.label.toLowerCase(), item.kind === 'read' ? 'reads' : 'writes');
        break;
      case 'publisher':
        ok = pair(item, 'topic/' + item.label, 'delivers');
        break;
      case 'table':
        for (const ref of item.references ?? []) {
          ok = pair(item, 'table/' + ref.table.toLowerCase(), 'references', ref);
          if (!ok) break;
        }
    }
    if (!ok) {
      result.limited = true;
      break;
    }
  }
}
