import { randomBytes } from "node:crypto";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import { defaultCustomScheme } from "../shared/providers.ts";
import type { HeaderPair, RequestSummary, SignatureVerdict, VerificationSettings } from "../shared/types.ts";

export type StoredVerification = Omit<VerificationSettings, "secretHints"> & { secrets: string[] };

export interface StoredInbox {
  id: number;
  name: string;
  address: string;
  verification: StoredVerification;
}

export interface NewRequest {
  inboxId: number;
  receivedAt: number;
  method: string;
  target: string;
  httpVersion: string;
  headers: HeaderPair[];
  body: Buffer;
  bodySize: number;
  truncated: boolean;
  respondedStatus: number;
  bodyMs: number;
  verdict: SignatureVerdict;
}

export interface StoredRequest extends RequestSummary, Pick<NewRequest, "httpVersion" | "headers" | "body" | "bodyMs"> {}

type Row = Record<string, SQLOutputValue>;

export const requestsPerInbox = 500;

const schema = `
CREATE TABLE IF NOT EXISTS inboxes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  address TEXT NOT NULL UNIQUE,
  verification TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  inbox_id INTEGER NOT NULL REFERENCES inboxes(id) ON DELETE CASCADE,
  received_at INTEGER NOT NULL,
  method TEXT NOT NULL,
  target TEXT NOT NULL,
  http_version TEXT NOT NULL,
  headers TEXT NOT NULL,
  body BLOB NOT NULL,
  body_size INTEGER NOT NULL,
  truncated INTEGER NOT NULL,
  responded_status INTEGER NOT NULL,
  body_ms REAL NOT NULL,
  verdict TEXT NOT NULL,
  stored_size INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS requests_by_inbox ON requests(inbox_id, id, stored_size);
`;

function toInbox(row: Row): StoredInbox {
  return {
    id: Number(row.id),
    name: String(row.name),
    address: String(row.address),
    verification: JSON.parse(String(row.verification)) as StoredVerification,
  };
}

function pathWithinInbox(target: string): string {
  return target.replace(/^https?:\/\/[^/?#]*/i, "").replace(/^\/in\/[A-Za-z0-9_-]+/, "") || "/";
}

function toRequest(row: Row): StoredRequest {
  const headers = JSON.parse(String(row.headers)) as HeaderPair[];
  const target = String(row.target);
  return {
    id: Number(row.id),
    inboxId: Number(row.inbox_id),
    receivedAt: Number(row.received_at),
    method: String(row.method),
    target,
    path: pathWithinInbox(target),
    contentType: headers.find(([name]) => name.toLowerCase() === "content-type")?.[1] ?? "",
    bodySize: Number(row.body_size),
    truncated: row.truncated === 1,
    respondedStatus: Number(row.responded_status),
    verdict: String(row.verdict) as SignatureVerdict,
    httpVersion: String(row.http_version),
    headers,
    body: Buffer.from((row.body as Uint8Array | undefined) ?? []),
    bodyMs: Number(row.body_ms),
  };
}

export class Store {
  private readonly database: DatabaseSync;
  private readonly storageLimit: number;

  constructor(path: string, storageLimit: number) {
    this.storageLimit = storageLimit;
    this.database = new DatabaseSync(path);
    this.database.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON; PRAGMA busy_timeout = 3000");
    this.database.exec(schema);
  }

  close(): void {
    this.database.close();
  }

  createInbox(name: string): StoredInbox {
    const verification: StoredVerification = { provider: "none", secrets: [], toleranceSeconds: 300, custom: defaultCustomScheme };
    const { lastInsertRowid } = this.database
      .prepare("INSERT INTO inboxes (name, address, verification) VALUES (?, ?, ?)")
      .run(name, randomBytes(18).toString("base64url"), JSON.stringify(verification));
    return this.inbox(Number(lastInsertRowid))!;
  }

  inboxes(): StoredInbox[] {
    return this.database.prepare("SELECT * FROM inboxes ORDER BY id").all().map(toInbox);
  }

  inbox(id: number): StoredInbox | null {
    const row = this.database.prepare("SELECT * FROM inboxes WHERE id = ?").get(id);
    return row ? toInbox(row) : null;
  }

  inboxByAddress(address: string): StoredInbox | null {
    const row = this.database.prepare("SELECT * FROM inboxes WHERE address = ?").get(address);
    return row ? toInbox(row) : null;
  }

  saveVerification(id: number, verification: StoredVerification): void {
    this.database.prepare("UPDATE inboxes SET verification = ? WHERE id = ?").run(JSON.stringify(verification), id);
  }

  deleteInbox(id: number): boolean {
    return this.database.prepare("DELETE FROM inboxes WHERE id = ?").run(id).changes === 1;
  }

  countRequests(inboxId: number): number {
    return Number(this.database.prepare("SELECT count(*) AS total FROM requests WHERE inbox_id = ?").get(inboxId)!.total);
  }

  usedBytes(): number {
    return Number(this.database.prepare("SELECT coalesce(sum(stored_size), 0) AS bytes FROM requests").get()!.bytes);
  }

  addRequest(request: NewRequest): number {
    const headers = JSON.stringify(request.headers);
    const storedSize = request.body.length + Buffer.byteLength(headers) + Buffer.byteLength(request.target) + 200;
    const { lastInsertRowid } = this.database
      .prepare(
        "INSERT INTO requests (inbox_id, received_at, method, target, http_version, headers, body, body_size, truncated, responded_status, body_ms, verdict, stored_size) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        request.inboxId,
        request.receivedAt,
        request.method,
        request.target,
        request.httpVersion,
        headers,
        request.body,
        request.bodySize,
        request.truncated ? 1 : 0,
        request.respondedStatus,
        request.bodyMs,
        request.verdict,
        storedSize,
      );
    this.enforceLimits(request.inboxId);
    return Number(lastInsertRowid);
  }

  private enforceLimits(inboxId: number): void {
    this.database
      .prepare("DELETE FROM requests WHERE inbox_id = ? AND id <= coalesce((SELECT id FROM requests WHERE inbox_id = ? ORDER BY id DESC LIMIT 1 OFFSET ?), 0)")
      .run(inboxId, inboxId, requestsPerInbox);
    while (this.usedBytes() > this.storageLimit) {
      this.database.exec("DELETE FROM requests WHERE id = (SELECT min(id) FROM requests)");
    }
  }

  recordVerdict(id: number, verdict: SignatureVerdict): void {
    this.database.prepare("UPDATE requests SET verdict = ? WHERE id = ?").run(verdict, id);
  }

  summaries(inboxId: number): RequestSummary[] {
    return this.database
      .prepare(
        "SELECT id, inbox_id, received_at, method, target, http_version, headers, body_size, truncated, responded_status, body_ms, verdict FROM requests WHERE inbox_id = ? ORDER BY id DESC",
      )
      .all(inboxId)
      .map((row) => {
        const { body: _body, headers: _headers, httpVersion: _version, bodyMs: _duration, ...summary } = toRequest(row);
        return summary;
      });
  }

  request(id: number): StoredRequest | null {
    const row = this.database.prepare("SELECT * FROM requests WHERE id = ?").get(id);
    return row ? toRequest(row) : null;
  }

  deleteRequest(id: number): boolean {
    return this.database.prepare("DELETE FROM requests WHERE id = ?").run(id).changes === 1;
  }
}
