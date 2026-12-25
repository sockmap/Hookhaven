import { ArrowLeftIcon, CheckCircleIcon, InfoIcon, TrashIcon, XCircleIcon } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import type { Diagnosis, RequestDetail, SignatureVerdict } from "../shared/types.ts";
import { api, bodyBytes } from "./api.ts";
import { BodyView, Pairs, PlainText } from "./BodyView.tsx";
import { Flag } from "./flags.tsx";

export const verdicts: Record<SignatureVerdict, { label: string; flag: string | null }> = {
  valid: { label: "Signature valid", flag: "C" },
  invalid: { label: "Signature invalid", flag: "N" },
  stale: { label: "Outside accepted age", flag: "Y" },
  missing: { label: "Signature missing", flag: "N" },
  unchecked: { label: "Not checked", flag: null },
};

const certainties: Record<Diagnosis["certainty"], string> = {
  proven: "",
  indicated: "This is a likely cause, not a proven one.",
  undetermined: "The cause cannot be known from the request alone.",
};
const outcomeIcons = { pass: CheckCircleIcon, fail: XCircleIcon, info: InfoIcon };

function DiagnosisView({ diagnosis }: { diagnosis: Diagnosis }) {
  const { flag } = verdicts[diagnosis.verdict];
  return (
    <section aria-label="Signature result" className="border-3 border-rule bg-panel p-4">
      <h3 className="flex items-center gap-3 text-xl font-bold">
        {flag && <Flag letter={flag} size={34} />}
        {diagnosis.headline}
      </h3>
      {certainties[diagnosis.certainty] && <p className="mt-2">{certainties[diagnosis.certainty]}</p>}
      <ul className="mt-3 space-y-3">
        {diagnosis.steps.map((step, index) => {
          const Icon = outcomeIcons[step.outcome];
          return (
            <li key={index} className="flex gap-3">
              <Icon weight="duotone" size={24} aria-label={step.outcome} className={`shrink-0 ${step.outcome === "fail" ? "text-alarm-text" : ""}`} />
              <div className="min-w-0 break-words">
                <strong>{step.title}</strong>
                <p className="text-muted"><PlainText text={step.detail} /></p>
              </div>
            </li>
          );
        })}
      </ul>
      {diagnosis.expected && diagnosis.verdict === "invalid" && (
        <div className="mt-4">
          <Pairs pairs={[["Expected", diagnosis.expected], ...diagnosis.received.map((value): [string, string] => ["Received", value])]} />
        </div>
      )}
    </section>
  );
}

interface Loaded {
  detail: RequestDetail;
  bytes: Uint8Array;
}

export function RequestView({ id, revision, onBack, onDeleted }: { id: number; revision: number; onBack: () => void; onDeleted: () => void }) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [problem, setProblem] = useState("");

  useEffect(() => {
    let current = true;
    Promise.all([api<RequestDetail>(`requests/${id}`), bodyBytes(id)]).then(
      ([detail, bytes]) => current && setLoaded({ detail, bytes }),
      (error: Error) => current && setProblem(error.message),
    );
    return () => {
      current = false;
    };
  }, [id, revision]);

  const remove = () => {
    api(`requests/${id}`, "DELETE").then(onDeleted, (error: Error) => setProblem(error.message));
  };

  const back = (
    <button type="button" onClick={onBack} className="flex items-center gap-2 font-bold lg:hidden">
      <ArrowLeftIcon weight="duotone" size={22} /> All requests
    </button>
  );
  if (problem) return <div className="space-y-4 p-5">{back}<p role="alert" className="font-bold text-alarm-text">{problem}</p></div>;
  if (!loaded) return <p className="p-5" role="status">Loading the request…</p>;
  const { detail, bytes } = loaded;
  return (
    <article className="hoisted min-w-0 space-y-6 p-4 sm:p-6">
      {back}
      <header className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h2 className="font-mono text-base font-bold break-all"><PlainText text={`${detail.method} ${detail.path}`} /></h2>
          <p className="mt-1 text-muted">
            {new Date(detail.receivedAt).toLocaleString()} · HTTP {detail.httpVersion} · {detail.bodySize.toLocaleString("en")} bytes in {detail.bodyMs.toFixed(1)} ms · answered {detail.respondedStatus}
          </p>
          {detail.truncated && <p className="font-bold text-alarm-text">The body was larger than the limit. Only the first part is stored.</p>}
        </div>
        <button type="button" onClick={remove} aria-label="Delete this request" title="Delete this request" className="p-1">
          <TrashIcon weight="duotone" size={26} />
        </button>
      </header>
      <DiagnosisView diagnosis={detail.diagnosis} />
      <section aria-label="Body" className="border-3 border-rule bg-panel p-4">
        <h3 className="mb-3 text-xl font-bold">Body</h3>
        <BodyView key={id} bytes={bytes} contentType={detail.contentType} />
      </section>
      <section aria-label="Headers" className="border-3 border-rule bg-panel p-4">
        <h3 className="mb-3 text-xl font-bold">Headers</h3>
        <Pairs pairs={detail.headers} />
      </section>
    </article>
  );
}
