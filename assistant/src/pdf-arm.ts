import type { TokenCredential } from "@azure/identity";
import { HttpError } from "./errors.ts";
import { withPdfAbort } from "./pdf-converter.ts";

export interface PdfArmReply {
  status: number;
  body: unknown;
  headers: Headers;
}

function failure(): never {
  throw new HttpError(
    503,
    "aci_pdf_transport",
    "ACI ARM request failed or its outcome is uncertain",
  );
}

export async function pdfArmRequest(
  credential: TokenCredential,
  request: typeof fetch,
  method: "GET" | "PUT" | "DELETE",
  path: string,
  apiVersion: string,
  signal: AbortSignal,
  body?: unknown,
): Promise<PdfArmReply> {
  // Callers further restrict paths to their exact resource/operation scope.
  if (
    !/^\/subscriptions\/[a-f0-9-]{36}\/[a-zA-Z0-9/_.:-]+$/.test(path) ||
    path.slice(1).split("/").some((part) =>
      !part || part === "." || part === ".."
    ) ||
    !/^\d{4}-\d{2}-\d{2}$/.test(apiVersion)
  ) failure();
  const bounded = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
  try {
    return await withPdfAbort(bounded, async () => {
      const token = await credential.getToken(
        "https://management.azure.com/.default",
        { abortSignal: bounded },
      );
      if (!token?.token) failure();
      bounded.throwIfAborted();
      const response = await request(
        `https://management.azure.com${path}?api-version=${apiVersion}`,
        {
          method,
          redirect: "error",
          signal: bounded,
          headers: {
            authorization: `Bearer ${token.token}`,
            "content-type": "application/json",
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        },
      );
      const reader = response.body?.getReader();
      const chunks: Uint8Array[] = [];
      let length = 0;
      try {
        bounded.throwIfAborted();
        if (reader) {
          while (true) {
            const { done, value } = await withPdfAbort(
              bounded,
              () => reader.read(),
            );
            if (done) break;
            length += value.length;
            if (length > 256 * 1024) failure();
            chunks.push(value);
          }
        }
      } finally {
        if (reader) {
          await reader.cancel();
          reader.releaseLock();
        }
      }
      const bytes = new Uint8Array(length);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.length;
      }
      return {
        status: response.status,
        headers: response.headers,
        body: length
          ? JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes))
          : null,
      };
    });
  } catch (error) {
    if (signal.aborted) throw signal.reason;
    if (error instanceof HttpError) throw error;
    failure();
  }
}
