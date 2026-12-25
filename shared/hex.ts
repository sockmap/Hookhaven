export interface HexRow {
  offset: string;
  bytes: string[];
  ascii: string;
}

export const hexRowSize = 16;

export function hexRows(bytes: Uint8Array, start: number, end: number): HexRow[] {
  const rows: HexRow[] = [];
  for (let offset = start; offset < Math.min(end, bytes.length); offset += hexRowSize) {
    const slice = bytes.subarray(offset, Math.min(offset + hexRowSize, end));
    rows.push({
      offset: offset.toString(16).padStart(8, "0"),
      bytes: Array.from(slice, (byte) => byte.toString(16).padStart(2, "0")),
      ascii: Array.from(slice, (byte) => (byte >= 32 && byte < 127 ? String.fromCharCode(byte) : ".")).join(""),
    });
  }
  return rows;
}
