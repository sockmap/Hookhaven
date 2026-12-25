import { CopyIcon, FlagPennantIcon, ShieldCheckIcon, TrashIcon } from "@phosphor-icons/react";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import type { Inbox, RequestSummary } from "../shared/types.ts";
import { api, ApiError, takeToken } from "./api.ts";
import { PlainText } from "./BodyView.tsx";
import { Flag, Hoist } from "./flags.tsx";
import { RequestView, verdicts } from "./RequestView.tsx";
import { SignatureForm } from "./SignatureForm.tsx";

const refreshMs = 1500;
const hasToken = takeToken();

function Locked() {
  return (
    <main className="grid min-h-screen place-items-center bg-band p-6 text-band-ink">
      <div className="max-w-md">
        <img src="/logo.svg" alt="" width={72} height={72} />
        <h1 className="mt-5 font-sign text-3xl">This harbour is closed</h1>
        <p className="mt-3 text-lg">Open the full workbench address that Hookhaven printed when it started. It carries the token for this run.</p>
      </div>
    </main>
  );
}

function NewInbox({ onCreated }: { onCreated: (inbox: Inbox) => void }) {
  const [name, setName] = useState("");
  const [problem, setProblem] = useState("");
  const create = async (event: FormEvent) => {
    event.preventDefault();
    try {
      onCreated(await api<Inbox>("inboxes", "POST", { name }));
      setName("");
      setProblem("");
    } catch (error) {
      setProblem((error as Error).message);
    }
  };
  return (
    <form onSubmit={(event) => void create(event)} className="flex flex-wrap items-center gap-2">
      <input aria-label="New inbox name" placeholder="New inbox name" maxLength={60} value={name} onChange={(event) => setName(event.target.value)} className="field max-w-48" />
      <button className="swallowtail flex items-center gap-2 bg-alarm py-2.5 pr-7 pl-3 font-bold text-white">
        <FlagPennantIcon weight="duotone" size={20} /> Hoist
      </button>
      {problem && <span role="alert" className="font-bold">{problem}</span>}
    </form>
  );
}

function RequestRow({ request, selected, onSelect }: { request: RequestSummary; selected: boolean; onSelect: () => void }) {
  const { label, flag } = verdicts[request.verdict];
  return (
    <li>
      <button
        type="button"
        aria-current={selected}
        onClick={onSelect}
        className={`hoisted flex w-full items-center gap-3 border-b-2 border-white/20 px-4 py-3 text-left ${selected ? "bg-sun text-navy" : "text-white hover:bg-white/10"}`}
      >
        <span className="min-w-0 flex-1">
          <span className="block truncate font-mono text-xs font-bold"><PlainText text={`${request.method} ${request.path.slice(0, 200)}`} /></span>
          <span className="block text-sm">{new Date(request.receivedAt).toLocaleTimeString()} · {label}</span>
        </span>
        {flag && <Flag letter={flag} size={26} />}
      </button>
    </li>
  );
}

function InboxPanel({ inbox, onChanged, onDeleted }: { inbox: Inbox; onChanged: () => void; onDeleted: () => void }) {
  const [requests, setRequests] = useState<RequestSummary[] | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [notice, setNotice] = useState("");
  const [problem, setProblem] = useState("");
  const [revision, setRevision] = useState(0);

  const refresh = useCallback(async () => {
    try {
      setRequests(await api<RequestSummary[]>(`inboxes/${inbox.id}/requests`));
      setProblem("");
    } catch (error) {
      setProblem((error as Error).message);
    }
  }, [inbox.id]);

  useEffect(() => {
    const first = setTimeout(() => void refresh(), 0);
    const timer = setInterval(() => void refresh(), refreshMs);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [refresh]);

  const copy = () => {
    navigator.clipboard.writeText(inbox.url).then(
      () => setNotice("Copied"),
      () => setNotice("Copying was blocked; select the address instead"),
    );
  };
  const remove = () => {
    api(`inboxes/${inbox.id}`, "DELETE").then(onDeleted, (error: Error) => setProblem(error.message));
  };

  return (
    <>
      <section aria-label="Inbox" className="border-b-3 border-rule bg-panel px-4 py-4 sm:px-6">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
          <Hoist name={inbox.name} size={40} />
          <h1 className="min-w-0 font-sign text-2xl break-words"><PlainText text={inbox.name} /></h1>
          <button type="button" aria-expanded={settingsOpen} onClick={() => setSettingsOpen(!settingsOpen)} className="flex items-center gap-2 font-bold">
            <ShieldCheckIcon weight="duotone" size={24} /> Signature check
          </button>
          {confirming ? (
            <span className="flex items-center gap-3 font-bold">
              Delete inbox and its requests?
              <button type="button" onClick={remove} className="bg-alarm px-3 py-1 text-white">Delete</button>
              <button type="button" onClick={() => setConfirming(false)} className="underline">Keep</button>
            </span>
          ) : (
            <button type="button" onClick={() => setConfirming(true)} className="flex items-center gap-2 font-bold">
              <TrashIcon weight="duotone" size={24} /> Delete inbox
            </button>
          )}
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <code className="font-mono text-xs break-all">{inbox.url}</code>
          <button type="button" onClick={copy} aria-label="Copy address" title="Copy address"><CopyIcon weight="duotone" size={22} /></button>
          <span role="status">{notice}</span>
        </div>
        {settingsOpen && (
          <div className="mt-5 max-w-3xl">
            <SignatureForm
              inbox={inbox}
              onSaved={() => {
                setRevision(revision + 1);
                onChanged();
                void refresh();
              }}
            />
          </div>
        )}
      </section>
      <div className="grid flex-1 lg:grid-cols-[21rem_minmax(0,1fr)]">
        <nav aria-label="Requests" className={`bg-rail text-white ${selected === null ? "" : "hidden lg:block"}`}>
          {problem && <p role="alert" className="bg-alarm p-4 font-bold">{problem}</p>}
          {!requests && !problem && <p role="status" className="p-4">Loading requests…</p>}
          {requests?.length === 0 && <p className="p-4">Nothing caught yet. Point a sender at the address above; requests show up here by themselves.</p>}
          <ul>
            {requests?.map((request) => (
              <RequestRow key={request.id} request={request} selected={request.id === selected} onSelect={() => setSelected(request.id)} />
            ))}
          </ul>
        </nav>
        <main className={`min-w-0 ${selected === null ? "hidden lg:block" : ""}`}>
          {selected === null ? (
            <p className="p-6 text-lg text-muted">Pick a request to read it.</p>
          ) : (
            <RequestView
              key={selected}
              id={selected}
              revision={revision}
              onBack={() => setSelected(null)}
              onDeleted={() => {
                setSelected(null);
                void refresh();
              }}
            />
          )}
        </main>
      </div>
    </>
  );
}

function Workbench() {
  const [inboxes, setInboxes] = useState<Inbox[] | null>(null);
  const [active, setActive] = useState<number | null>(null);
  const [failure, setFailure] = useState<ApiError | null>(null);

  const load = useCallback(async () => {
    try {
      setInboxes(await api<Inbox[]>("inboxes"));
      setFailure(null);
    } catch (error) {
      setFailure(error as ApiError);
    }
  }, []);

  useEffect(() => {
    const first = setTimeout(() => void load(), 0);
    return () => clearTimeout(first);
  }, [load]);

  if (failure?.status === 401) return <Locked />;
  const inbox = inboxes?.find(({ id }) => id === active) ?? inboxes?.[0];
  return (
    <div className="flex min-h-screen flex-col">
      <header className="flex flex-wrap items-center gap-x-6 gap-y-3 border-b-3 border-rule bg-band px-4 py-3 text-band-ink sm:px-6">
        <span className="flex items-center gap-3 font-sign text-xl"><img src="/logo.svg" alt="" width={36} height={36} /> Hookhaven</span>
        <NewInbox
          onCreated={(created) => {
            setActive(created.id);
            void load();
          }}
        />
        <nav aria-label="Inboxes" className="flex flex-wrap gap-3">
          {inboxes?.map((entry) => (
            <button
              key={entry.id}
              type="button"
              aria-current={entry.id === inbox?.id}
              onClick={() => setActive(entry.id)}
              className={`flex max-w-60 items-center gap-2 border-b-4 py-1 font-bold ${entry.id === inbox?.id ? "border-alarm" : "border-transparent"}`}
            >
              <Hoist name={entry.name} size={20} />
              <span className="truncate"><PlainText text={entry.name} /></span>
            </button>
          ))}
        </nav>
      </header>
      {failure && <p role="alert" className="bg-alarm p-4 font-bold text-white">{failure.message} <button type="button" className="underline" onClick={() => void load()}>Try again</button></p>}
      {!inboxes && !failure && <p role="status" className="p-6">Opening the harbour…</p>}
      {inboxes?.length === 0 && (
        <main className="p-6 sm:p-10">
          <Hoist name="Hey" size={72} />
          <h1 className="mt-6 font-sign text-2xl">No inboxes yet</h1>
          <p className="mt-2 max-w-lg text-lg">Name one above, for example after the service that will call it. You get a private address that catches every request sent to it.</p>
        </main>
      )}
      {inbox && <InboxPanel key={inbox.id} inbox={inbox} onChanged={() => void load()} onDeleted={() => void load()} />}
    </div>
  );
}

export function App() {
  return hasToken ? <Workbench /> : <Locked />;
}
