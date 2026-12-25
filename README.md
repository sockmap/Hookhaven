# <img src="web/public/logo.svg" alt="" width="36" height="36"> Hookhaven

**A safe harbour for your webhooks.** Hookhaven runs on your own machine, catches the HTTP requests a service sends, and tells you why a signature does not match.

- Named inboxes with unguessable addresses. Method, path, query, header order and spelling, and raw body are kept exactly.
- New requests appear in the browser by themselves (the page asks every 1.5 seconds).
- Body views for JSON, form, multipart, text and hex. Large JSON numbers keep all their digits.
- Signature checks for GitHub, Stripe, Slack, Shopify, Standard Webhooks and Linear, plus an HMAC layout you define.
- Failure explanations that separate what is proven, what is likely, and what cannot be known.
- Storage in SQLite through Node's built-in `node:sqlite`. The server has no runtime packages.

## Run

Needs Node 24 or newer (developed and tested on Node 26).

```sh
npm ci
npm run build
npm start
```

```text
Workbench  http://127.0.0.1:42300/#token=<new for every run>
Webhooks   http://127.0.0.1:42301/in/<address>
Press Ctrl+C to stop.
```

Open the workbench address, name an inbox, and send something to it:

```sh
curl -d '{"hello":"harbour"}' -H 'Content-Type: application/json' http://127.0.0.1:42301/in/<address>/any/path
```

The answer is `{"received":true}`. For options such as ports, data folder and size limits, run `node dist/server/cli.js --help`.

## What a failed signature tells you

An HMAC only shows that something differs. Hookhaven therefore tries common mistakes and reports a cause as proven only when the signature fits after undoing it:

| Proven | How |
| --- | --- |
| Body changed | It fits after undoing a JSON reformat, a line ending change, an added or removed final line break, or a byte order mark |
| Wrong secret | It fits the secret of another inbox, or the same secret with other whitespace, prefix or decoding |
| Wrong hash or encoding | The digest fits, but is written differently or uses another hash |
| Old timestamp | The signature is valid, but its signed time is outside the accepted age |

Stripe can add unsigned hints about the secret and body to its header. Those are shown as likely causes, never as proof. Everything else is reported as unknown.

## Security

- The workbench always listens on 127.0.0.1. Its API needs a token that is new for every run, checks the `Host` header and refuses requests from other origins.
- Webhooks arrive on a separate port, so nothing sent there shares an origin with the workbench.
- Captured content is only ever shown as text. A strict Content Security Policy with Trusted Types backs this up, and hidden or direction-changing characters are made visible.
- By default bodies are limited to 5 MiB, an inbox to 500 requests and all stored requests to 256 MiB. The oldest go first.

## Test

```sh
npm test
npm run typecheck
npm run lint
npm run build
npm run test:browser
```

The browser run needs Microsoft Edge and the free ports 42300 and 42301. Test signatures come from a separate HMAC written from RFC 2104, with secrets made up during the run. That HMAC is checked against RFC 4231, and verification is also checked against GitHub's published example.

## Limits

- Every accepted request gets the same `200` answer. There is no replay, export, comparison, search or custom response.
- Signing secrets are stored unencrypted in the database in your data folder. The workbench never shows them again after saving.
- Node parses the HTTP, so requests it considers malformed are refused, methods it does not know are not accepted, and chunked bodies are stored after decoding.
- Requests that are cut off before the body ends are not stored. Compressed bodies are kept as sent and not unpacked.
- To receive webhooks from the internet you need your own tunnel to the webhook port.

## Licence

MIT
