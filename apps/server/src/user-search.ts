export type UserSearch = { handle: string | null; text: string };

// "user:<handle>" in a search box narrows the results to that author; whatever
// is left is the text to look for. The last one named wins.
export function splitUserSearch(query: string | undefined): UserSearch {
  let handle: string | null = null;
  const text = (query ?? '')
    .replace(/(^|\s)user:@?([A-Za-z0-9_-]+)(?=\s|$)/gi, (_match, _gap, name: string) => {
      handle = name;
      return ' ';
    })
    .replace(/\s+/g, ' ')
    .trim();
  return { handle, text };
}
