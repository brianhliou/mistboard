// Text-level pruning for the article dictionaries. It reads the shape Biome
// prints (one entry per two-space-indented key) instead of the TypeScript
// compiler API, which TypeScript 7 no longer exports from `typescript`.

const KEY = /^ {2}('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|[A-Za-z_$][\w$]*):/;

function keyText(literal) {
  if (literal[0] !== "'" && literal[0] !== '"') return literal;
  return new Function(`return ${literal}`)();
}

/** Drop every entry of the named object literals whose key is in `orphanKeys`.
 *  Comments stay. Returns the new source and the keys that were removed. */
export function pruneDictionaryEntries(source, orphanKeys, dictionaryNames) {
  const opening = new RegExp(`^const (?:${dictionaryNames.join('|')})\\b.*= \\{$`);
  const kept = [];
  const removed = [];
  let inside = false;
  let dropping = false;
  for (const line of source.split('\n')) {
    if (!inside) {
      inside = opening.test(line);
      kept.push(line);
      continue;
    }
    if (line === '};') {
      inside = false;
      dropping = false;
    } else if (/^ {2}\S/.test(line)) {
      const match = KEY.exec(line);
      const key = match ? keyText(match[1]) : null;
      dropping = key !== null && orphanKeys.has(key);
      if (dropping) removed.push(key);
    }
    if (!dropping) kept.push(line);
  }
  return { source: kept.join('\n'), removed };
}
