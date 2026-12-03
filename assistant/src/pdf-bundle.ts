import { type ConvertedPdf, readConvertedPdf } from "./converter.ts";
import { sha256 } from "./documents.ts";
import { HttpError } from "./errors.ts";

export const MAX_PDF_BUNDLE_BYTES = 128 * 1024 * 1024 + 256 * 1024;

function invalid(): never {
  throw new HttpError(
    502,
    "invalid_conversion_bundle",
    "Invalid converter result bundle",
  );
}

// Only consume the worker's regular-file USTAR subset; never extract to disk.
export async function readPdfBundle(
  stream: AsyncIterable<Uint8Array>,
  source: Uint8Array,
  attemptId: string,
  signal: AbortSignal,
): Promise<ConvertedPdf> {
  source = source.slice();
  const iterator = stream[Symbol.asyncIterator]();
  let chunk: Uint8Array = new Uint8Array();
  let offset = 0;
  let received = 0;
  let ended = false;
  const exact = async (size: number): Promise<Uint8Array> => {
    signal.throwIfAborted();
    const bytes = new Uint8Array(size);
    let written = 0;
    while (written < size) {
      signal.throwIfAborted();
      if (offset === chunk.length) {
        const next = await iterator.next();
        if (next.done) invalid();
        if (!(next.value instanceof Uint8Array) || !next.value.length) {
          invalid();
        }
        received += next.value.length;
        if (received > MAX_PDF_BUNDLE_BYTES) invalid();
        chunk = next.value;
        offset = 0;
      }
      const count = Math.min(size - written, chunk.length - offset);
      bytes.set(chunk.subarray(offset, offset + count), written);
      offset += count;
      written += count;
    }
    return bytes;
  };
  const octal = (bytes: Uint8Array): number => {
    const text = new TextDecoder("ascii").decode(bytes);
    if (!/^[0-7]+[\0 ]$/.test(text)) invalid();
    const result = Number.parseInt(text, 8);
    if (!Number.isSafeInteger(result)) invalid();
    return result;
  };
  const file = async (
    path: string,
    maximumBytes: number,
  ): Promise<Uint8Array> => {
    const header = await exact(512);
    const nameEnd = header.indexOf(0);
    if (
      nameEnd < 1 || nameEnd >= 100 ||
      new TextDecoder("ascii").decode(header.subarray(0, nameEnd)) !== path ||
      header.subarray(nameEnd, 100).some((byte) => byte !== 0) ||
      header[156] !== 48 ||
      header.subarray(157, 257).some((byte) => byte !== 0) ||
      new TextDecoder("ascii").decode(header.subarray(257, 265)) !==
        "ustar\u000000" ||
      header.subarray(345, 512).some((byte) => byte !== 0)
    ) invalid();
    const checksum = header.reduce(
      (sum, byte, index) => sum + (index >= 148 && index < 156 ? 32 : byte),
      0,
    );
    if (octal(header.subarray(148, 155)) !== checksum || header[155] !== 32) {
      invalid();
    }
    const size = octal(header.subarray(124, 136));
    if (size < 1 || size > maximumBytes) invalid();
    const bytes = await exact(size);
    const padding = await exact((512 - size % 512) % 512);
    if (padding.some((byte) => byte !== 0)) invalid();
    return bytes;
  };
  try {
    let status: unknown;
    try {
      status = JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(
          await file("result.json", 2048),
        ),
      );
    } catch (error) {
      if (error instanceof SyntaxError || error instanceof TypeError) invalid();
      throw error;
    }
    if (!status || typeof status !== "object" || Array.isArray(status)) {
      invalid();
    }
    const value = status as Record<string, unknown>;
    if (
      Object.keys(value).sort().join(",") !==
        "attemptId,code,schema,sourceSha256,status" ||
      value.schema !== 1 || value.attemptId !== attemptId ||
      value.sourceSha256 !== sha256(source)
    ) invalid();
    if (value.status !== "succeeded" || value.code !== "ok") {
      const failures = [
        "invalid_pdf",
        "encrypted_pdf",
        "unsupported_scan",
        "page_limit",
        "text_limit",
        "evidence_limit",
        "artifact_limit",
        "conversion_failed",
        "resource_limit",
        "unsupported_platform",
        "timeout",
        "termination_uncertain",
      ];
      if (
        value.status !== "failed" || typeof value.code !== "string" ||
        !failures.includes(value.code)
      ) {
        invalid();
      }
      throw new HttpError(422, "pdf_worker_failed", "PDF conversion failed", {
        reason: value.code,
      });
    }
    const converted = await readConvertedPdf(source, file, signal);
    let trailer = 0;
    while (true) {
      signal.throwIfAborted();
      if (offset < chunk.length) {
        if (chunk.subarray(offset).some((byte) => byte !== 0)) invalid();
        trailer += chunk.length - offset;
        offset = chunk.length;
        if (trailer > 10_240) invalid();
      }
      const next = await iterator.next();
      if (next.done) break;
      if (!(next.value instanceof Uint8Array) || !next.value.length) invalid();
      received += next.value.length;
      if (received > MAX_PDF_BUNDLE_BYTES) invalid();
      chunk = next.value;
      offset = 0;
    }
    if (trailer < 1024 || trailer % 512) invalid();
    ended = true;
    return converted;
  } finally {
    if (!ended) await iterator.return?.();
  }
}
