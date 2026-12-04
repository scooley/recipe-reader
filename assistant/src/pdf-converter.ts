import type { ConvertedPdf } from "./converter.ts";

export async function withPdfAbort<T>(
  signal: AbortSignal,
  action: () => Promise<T>,
): Promise<T> {
  signal.throwIfAborted();
  let abort!: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
  });
  try {
    const result = await Promise.race([action(), cancelled]);
    signal.throwIfAborted();
    return result;
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

export interface PdfConverter {
  convert(
    attemptId: string,
    source: Uint8Array,
    signal: AbortSignal,
    deadline: number,
  ): Promise<ConvertedPdf>;
  receipt(
    attemptId: string,
    signal?: AbortSignal,
  ): Promise<{ phase: string } | null>;
  recover(
    attemptId: string,
    signal?: AbortSignal,
  ): Promise<{ phase: string }>;
}
