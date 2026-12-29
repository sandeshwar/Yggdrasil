// Only syntax. Storage adapters still have to check membership and stamps.
export function validIndexedPath(path: unknown): path is string {
  return (
    typeof path === 'string' &&
    path.length <= 4096 &&
    !/[\x00-\x1f\\:\uFFFD]/.test(path) &&
    path.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

export function validLine(line: number) {
  return Number.isSafeInteger(line) && line >= 1 && line <= 2_000_000;
}

export function optionalLine(line: number | undefined) {
  return line === undefined || validLine(line);
}
