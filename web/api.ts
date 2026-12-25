let token = "";

export function takeToken(): boolean {
  const fromAddress = new URLSearchParams(location.hash.slice(1)).get("token");
  if (fromAddress) {
    sessionStorage.setItem("hookhaven-token", fromAddress);
    history.replaceState(null, "", location.pathname);
  }
  token = sessionStorage.getItem("hookhaven-token") ?? "";
  return token !== "";
}

export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function call(path: string, method: string, body?: unknown): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(`/api/${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch {
    throw new ApiError(0, "Hookhaven is not answering. Is it still running?");
  }
  if (response.ok) return response;
  const problem = (await response.json().catch(() => ({}))) as { error?: string };
  throw new ApiError(response.status, problem.error ?? "The request failed.");
}

export async function api<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  return (await (await call(path, method, body)).json()) as T;
}

export async function bodyBytes(id: number): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await (await call(`requests/${id}/body`, "GET")).arrayBuffer());
}
