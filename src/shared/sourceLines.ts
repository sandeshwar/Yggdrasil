/** Lezer offsets refer to UTF-16 code units. Keep line numbers one-based
 * across LF, CRLF and older files with bare CR terminators. */
export function sourceLines(source: string) {
  const starts = [0];
  for (let i = 0; i < source.length; i++) {
    const c = source.charCodeAt(i);
    if (c !== 10 && c !== 13) continue;
    if (c === 13 && source.charCodeAt(i + 1) === 10) i++;
    starts.push(i + 1);
  }
  return (offset: number) => {
    let low = 0,
      high = starts.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (starts[mid] <= offset) low = mid + 1;
      else high = mid;
    }
    return low;
  };
}
