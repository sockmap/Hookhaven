export interface TextRun {
  text: string;
  marker: boolean;
}

const hiddenCharacters = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb]/g;

export function visibleRuns(text: string): TextRun[] {
  const runs: TextRun[] = [];
  let last = 0;
  for (const match of text.matchAll(hiddenCharacters)) {
    if (match[0] === "\r" && text[match.index + 1] === "\n") continue;
    if (match.index > last) runs.push({ text: text.slice(last, match.index), marker: false });
    const code = match[0].charCodeAt(0).toString(16).toUpperCase().padStart(4, "0");
    runs.push({ text: `U+${code}`, marker: true });
    last = match.index + match[0].length;
  }
  if (last < text.length) runs.push({ text: text.slice(last), marker: false });
  return runs;
}
