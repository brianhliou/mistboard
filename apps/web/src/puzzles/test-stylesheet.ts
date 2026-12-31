import { readFileSync } from 'node:fs';

const source = (path: string): string => readFileSync(`src/${path}`, 'utf8');

export function puzzlesStylesheet(): string {
  return source('puzzles.css').replace(/@import "\.\/([^"]+)";\n/g, (_, path: string) =>
    source(path),
  );
}

export function puzzlesStylesheetParts(...names: string[]): string {
  return names.map((name) => source(`puzzles/styles/${name}.css`)).join('\n');
}
