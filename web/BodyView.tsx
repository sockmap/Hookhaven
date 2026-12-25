import { useState } from "react";
import { type BodyKind, decodeUtf8, detectBodyKind } from "../shared/body-kind.ts";
import { parseFormPairs, parseMultipart } from "../shared/forms.ts";
import { hexRows } from "../shared/hex.ts";
import { parseJsonTree, serializeJson } from "../shared/json-tree.ts";
import { visibleRuns } from "../shared/visible-text.ts";

const textPage = 50_000;
const hexPage = 4096;
type View = "json" | "form" | "multipart" | "text" | "hex";
const labels: Record<View, string> = { json: "JSON", form: "Form", multipart: "Multipart", text: "Text", hex: "Hex" };

export function PlainText({ text }: { text: string }) {
  return visibleRuns(text).map((run, index) =>
    run.marker ? (
      <mark key={index} className="bg-sun px-1 text-navy">{run.text}</mark>
    ) : (
      <span key={index}>{run.text}</span>
    ),
  );
}

export function Pairs({ pairs }: { pairs: [string, string][] }) {
  return (
    <dl className="font-mono text-xs">
      {pairs.map(([name, value], index) => (
        <div key={index} className="grid gap-x-4 border-b-2 border-rule/30 py-2 sm:grid-cols-[14rem_1fr]">
          <dt className="font-bold break-all"><PlainText text={name} /></dt>
          <dd className="break-all whitespace-pre-wrap"><PlainText text={value} /></dd>
        </div>
      ))}
    </dl>
  );
}

function More({ shown, total, onMore }: { shown: number; total: number; onMore: () => void }) {
  if (shown >= total) return null;
  return (
    <button type="button" onClick={onMore} className="mt-3 bg-sun px-3 py-2 font-bold text-navy">
      Show more ({shown.toLocaleString("en")} of {total.toLocaleString("en")})
    </button>
  );
}

function TextBlock({ text }: { text: string }) {
  const [shown, setShown] = useState(textPage);
  return (
    <>
      <pre tabIndex={0} aria-label="Body text" className="max-h-[32rem] overflow-auto font-mono text-xs leading-6 break-all whitespace-pre-wrap">
        <PlainText text={text.slice(0, shown)} />
      </pre>
      <More shown={shown} total={text.length} onMore={() => setShown(shown + textPage)} />
    </>
  );
}

function HexBlock({ bytes }: { bytes: Uint8Array }) {
  const [shown, setShown] = useState(hexPage);
  const lines = hexRows(bytes, 0, shown).map((row) => `${row.offset}  ${row.bytes.join(" ").padEnd(47)}  ${row.ascii}`);
  return (
    <>
      <pre tabIndex={0} aria-label="Body bytes" className="max-h-[32rem] overflow-auto font-mono text-xs leading-6">{lines.join("\n")}</pre>
      <More shown={shown} total={bytes.length} onMore={() => setShown(shown + hexPage)} />
    </>
  );
}

function JsonBlock({ text }: { text: string }) {
  const parsed = parseJsonTree(text.replace(/^\ufeff/, ""));
  if (parsed.ok) return <TextBlock text={serializeJson(parsed.node, { indent: 2, itemSeparator: ",", keySeparator: ": " })} />;
  return (
    <>
      <p className="mb-3 font-bold text-alarm-text">Not valid JSON: {parsed.message} at character {parsed.offset}.</p>
      <TextBlock text={text} />
    </>
  );
}

function MultipartBlock({ contentType, bytes }: { contentType: string; bytes: Uint8Array }) {
  const parsed = parseMultipart(contentType, bytes);
  if (!parsed.ok) return <p className="font-bold text-alarm-text">{parsed.message}</p>;
  return (
    <div className="space-y-5">
      {!parsed.complete && <p className="font-bold text-alarm-text">The closing boundary is missing.</p>}
      {parsed.parts.slice(0, 50).map((part, index) => {
        const text = decodeUtf8(part.content);
        return (
          <section key={index} className="border-l-8 border-sun pl-3">
            <h4 className="font-bold break-all">
              <PlainText text={part.name ?? "Unnamed part"} />
              {part.filename !== null && <> (file <PlainText text={part.filename} />)</>}
            </h4>
            {text === null ? <HexBlock bytes={part.content} /> : <TextBlock text={text} />}
          </section>
        );
      })}
      {parsed.parts.length > 50 && <p>Showing 50 of {parsed.parts.length} parts. The hex view has everything.</p>}
    </div>
  );
}

function viewsFor(kind: BodyKind): View[] {
  if (kind === "binary") return ["hex", "text"];
  if (kind === "json" || kind === "form" || kind === "multipart") return [kind, "text", "hex"];
  return ["text", "hex"];
}

export function BodyView({ bytes, contentType }: { bytes: Uint8Array; contentType: string }) {
  const views = viewsFor(detectBodyKind(contentType, bytes));
  const [view, setView] = useState<View>(views[0]!);
  if (bytes.length === 0) return <p className="text-muted">This request has no body.</p>;
  const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
  return (
    <>
      <div className="mb-4 flex flex-wrap gap-2" role="group" aria-label="Body view">
        {views.map((option) => (
          <button
            key={option}
            type="button"
            aria-pressed={view === option}
            onClick={() => setView(option)}
            className={`swallowtail py-1 pr-6 pl-3 font-bold ${view === option ? "bg-alarm text-white" : "bg-deck text-ink"}`}
          >
            {labels[option]}
          </button>
        ))}
      </div>
      {view === "json" && <JsonBlock text={text} />}
      {view === "form" && <Pairs pairs={parseFormPairs(text)} />}
      {view === "multipart" && <MultipartBlock contentType={contentType} bytes={bytes} />}
      {view === "text" && <TextBlock text={text} />}
      {view === "hex" && <HexBlock bytes={bytes} />}
    </>
  );
}
