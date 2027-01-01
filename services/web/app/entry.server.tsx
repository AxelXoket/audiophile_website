import { renderToReadableStream } from "react-dom/server";
import { ServerRouter, type EntryContext } from "react-router";
import { report } from "./report.server";

export const handleError = (error: unknown, { request }: { request: Request }) => report(error, request);

export default async function render(request: Request, status: number, headers: Headers, context: EntryContext) {
  const nonce = request.headers.get("X-Document-Nonce");
  if (!nonce || !/^[A-Za-z0-9+/]{32}$/.test(nonce)) return new Response(null, { status: 400 });
  const body = await renderToReadableStream(<ServerRouter context={context} url={request.url} nonce={nonce} />,
    { nonce, signal: request.signal, onError: error => report(error, request) });
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set("Cache-Control", "private, no-store");
  return new Response(body, { status, headers });
}
