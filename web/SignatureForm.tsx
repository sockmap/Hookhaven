import { type FormEvent, useState } from "react";
import { builtInSchemes, schemeFor } from "../shared/providers.ts";
import type { CustomScheme, Inbox, ProviderId } from "../shared/types.ts";
import { api } from "./api.ts";

const textFields: [keyof CustomScheme, string][] = [
  ["signatureHeader", "Signature header"],
  ["prefix", "Prefix before the signature"],
  ["template", "Signed text, using {body}, {timestamp}, {id}"],
  ["timestampHeader", "Timestamp header"],
  ["idHeader", "Id header"],
];
const choiceFields: [keyof CustomScheme, string, string[]][] = [
  ["algorithm", "Hash", ["sha256", "sha1", "sha384", "sha512"]],
  ["encoding", "Signature encoding", ["hex", "base64", "base64url"]],
  ["secretEncoding", "Secret format", ["utf8", "hex", "base64", "whsec"]],
  ["timestampUnit", "Timestamp unit", ["s", "ms"]],
];

export function SignatureForm({ inbox, onSaved }: { inbox: Inbox; onSaved: () => void }) {
  const [provider, setProvider] = useState<ProviderId>(inbox.verification.provider);
  const [custom, setCustom] = useState(inbox.verification.custom);
  const [tolerance, setTolerance] = useState(String(inbox.verification.toleranceSeconds));
  const [secret, setSecret] = useState("");
  const [message, setMessage] = useState<{ text: string; failed: boolean } | null>(null);
  const scheme = schemeFor(provider, custom);
  const [hint] = inbox.verification.secretHints;

  const chooseProvider = (next: ProviderId) => {
    setProvider(next);
    const chosen = schemeFor(next, custom);
    if (chosen) setTolerance(String(chosen.defaultTolerance));
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    try {
      await api(`inboxes/${inbox.id}/verification`, "PUT", {
        provider,
        custom,
        toleranceSeconds: tolerance === "" ? null : Number(tolerance),
        ...(secret ? { secret } : {}),
      });
      setSecret("");
      setMessage({ text: "Saved. Stored requests were checked again.", failed: false });
      onSaved();
    } catch (error) {
      setMessage({ text: (error as Error).message, failed: true });
    }
  };

  return (
    <form onSubmit={(event) => void save(event)} className="grid gap-4 sm:grid-cols-2">
      <label className="font-bold">
        Sender
        <select className="field" value={provider} onChange={(event) => chooseProvider(event.target.value as ProviderId)}>
          <option value="none">Do not check signatures</option>
          {Object.values(builtInSchemes).map((option) => (
            <option key={option.provider} value={option.provider}>{option.label}</option>
          ))}
          <option value="custom">Custom HMAC</option>
        </select>
      </label>
      {scheme && (
        <>
          <label className="font-bold">
            Signing secret
            <input className="field font-mono" type="password" autoComplete="off" value={secret} placeholder={hint ? `Saved: ${hint}` : ""} onChange={(event) => setSecret(event.target.value)} />
          </label>
          <p className="text-muted sm:col-span-2">{scheme.summary}</p>
          {scheme.timestamp && (
            <label className="font-bold">
              Accepted age in seconds (0 turns this off)
              <input className="field" type="number" min={0} value={tolerance} onChange={(event) => setTolerance(event.target.value)} />
            </label>
          )}
        </>
      )}
      {provider === "custom" && (
        <>
          {textFields.map(([key, label]) => (
            <label key={key} className="font-bold">
              {label}
              <input className="field font-mono" value={custom[key]} onChange={(event) => setCustom({ ...custom, [key]: event.target.value })} />
            </label>
          ))}
          {choiceFields.map(([key, label, options]) => (
            <label key={key} className="font-bold">
              {label}
              <select className="field" value={custom[key]} onChange={(event) => setCustom({ ...custom, [key]: event.target.value })}>
                {options.map((option) => <option key={option}>{option}</option>)}
              </select>
            </label>
          ))}
        </>
      )}
      <div className="flex flex-wrap items-center gap-4 sm:col-span-2">
        <button className="bg-alarm px-5 py-2 font-bold text-white">Save signature check</button>
        <span role="status" className={message?.failed ? "font-bold text-alarm-text" : ""}>{message?.text}</span>
      </div>
    </form>
  );
}
