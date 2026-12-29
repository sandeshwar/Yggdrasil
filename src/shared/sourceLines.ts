/** Map UTF-16 parser offsets to one-based index locations. Only CR, LF and
 * CRLF separate indexed lines, even when the parser recognizes U+2028/2029. */
export function sourceLocations(source: string) {
  const starts = [0];
  for (let i = 0; i < source.length; i++) {
    const c = source.charCodeAt(i);
    if (c !== 10 && c !== 13) continue;
    if (c === 13 && source.charCodeAt(i + 1) === 10) i++;
    starts.push(i + 1);
  }
  function lineAt(offset: number) {
    let low = 0,
      high = starts.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (starts[mid] <= offset) low = mid + 1;
      else high = mid;
    }
    return low;
  }
  function positionAt(offset: number) {
    const line = lineAt(offset);
    return { line, column: offset - starts[line - 1] + 1 };
  }
  return { lineAt, positionAt };
}

export function sourceLines(source: string) {
  return sourceLocations(source).lineAt;
}
