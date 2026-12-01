import { deepStrictEqual, rejects } from "node:assert/strict";
import { sha256 } from "../src/documents.ts";
import { readPdfBundle } from "../src/pdf-bundle.ts";
import { HttpError } from "../src/errors.ts";

const attemptId = "00000000-0000-4000-8000-000000000001";
const source = new TextEncoder().encode("%PDF-1.7 synthetic input");
const encode = (value: unknown) =>
  new TextEncoder().encode(JSON.stringify(value));
const signal = new AbortController().signal;

function checksum(header: Uint8Array) {
  header.fill(32, 148, 156);
  const sum = header.reduce((sum, byte) => sum + byte, 0);
  header.set(
    new TextEncoder().encode(sum.toString(8).padStart(6, "0") + "\0 "),
    148,
  );
}
function tar(files: [string, Uint8Array][]): Uint8Array {
  const blocks: Uint8Array[] = [];
  for (const [name, data] of files) {
    const header = new Uint8Array(512);
    header.set(new TextEncoder().encode(name));
    header.set(
      new TextEncoder().encode(
        data.length.toString(8).padStart(11, "0") + "\0",
      ),
      124,
    );
    header[156] = 48;
    header.set(new TextEncoder().encode("ustar\u000000"), 257);
    checksum(header);
    blocks.push(header, data, new Uint8Array((512 - data.length % 512) % 512));
  }
  blocks.push(new Uint8Array(1024));
  const result = new Uint8Array(
    blocks.reduce((sum, block) => sum + block.length, 0),
  );
  let at = 0;
  for (const block of blocks) {
    result.set(block, at);
    at += block.length;
  }
  return result;
}

function fixture() {
  const png = Uint8Array.fromBase64(
    "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAC0lEQVR4nGNgQAYAAA4AAamRc7EAAAAASUVORK5CYII=",
  );
  const extraction = encode({
    page: 1,
    markdown: "Mix.",
    lines: [{ id: "p1-l1", text: "Mix.", bbox: [0, 0, 1, 1] }],
    links: [],
    textStatus: "extracted",
  });
  const artifact = (path: string, bytes: Uint8Array) => ({
    path,
    size: bytes.length,
    sha256: sha256(bytes),
  });
  const manifest = {
    schema: 1,
    mode: "pymupdf-heuristic",
    versions: { pymupdf: "2.1", pymupdf4llm: "2.1" },
    source: { size: source.length, sha256: sha256(source) },
    textCharacters: 4,
    rawCharacters: 4,
    artifactBytes: extraction.length + png.length,
    pages: [{
      page: 1,
      widthPoints: 1.5,
      heightPoints: 1.5,
      extraction: artifact("pages/1.json", extraction),
      image: { ...artifact("pages/1.png", png), width: 2, height: 2, dpi: 96 },
    }],
  };
  const status = {
    schema: 1,
    attemptId,
    sourceSha256: sha256(source),
    status: "succeeded",
    code: "ok",
  };
  const files: [string, Uint8Array][] = [
    ["result.json", encode(status)],
    ["manifest.json", encode(manifest)],
    ["pages/1.json", extraction],
    ["pages/1.png", png],
  ];
  return { files, png, extraction, status };
}

async function* stream(bytes: Uint8Array) {
  for (let at = 0; at < bytes.length; at += 137) {
    yield bytes.subarray(at, at + 137);
  }
}

Deno.test("USTAR result streams preserve exact evidence bytes and reuse converter validation", async () => {
  const test = fixture();
  const converted = await readPdfBundle(
    stream(tar(test.files)),
    source,
    attemptId,
    signal,
  );
  deepStrictEqual(converted.pages[0].extraction, test.extraction);
  deepStrictEqual(converted.pages[0].image, test.png);
  deepStrictEqual(converted.pages[0].evidence.markdown, "Mix.");
});

Deno.test("bundle reader rejects traversal, extension headers, link entries, oversized headers and corrupted checksums before payload reads", async () => {
  for (
    const change of [
      (header: Uint8Array) => {
        header.fill(0, 0, 100);
        header.set(new TextEncoder().encode("../result.json"));
      },
      (header: Uint8Array) => {
        header[156] = 120;
      },
      (header: Uint8Array) => {
        header[156] = 50;
      },
      (header: Uint8Array) => {
        header.set(new TextEncoder().encode("77777777777\0"), 124);
      },
    ]
  ) {
    const bytes = tar(fixture().files);
    const header = bytes.subarray(0, 512);
    change(header);
    checksum(header);
    await rejects(
      () => readPdfBundle(stream(bytes), source, attemptId, signal),
      (error) =>
        error instanceof HttpError &&
        error.code === "invalid_conversion_bundle",
    );
  }
  const bytes = tar(fixture().files);
  bytes[10] ^= 1;
  await rejects(() => readPdfBundle(stream(bytes), source, attemptId, signal));
});

Deno.test("bundle reader rejects wrong attempt, tampered evidence, truncation and trailing files", async () => {
  const bytes = tar(fixture().files);
  await rejects(() =>
    readPdfBundle(stream(bytes), source, attemptId.replace(/1$/, "2"), signal)
  );
  const test = fixture();
  test.files[2][1][5] ^= 1;
  await rejects(
    () => readPdfBundle(stream(tar(test.files)), source, attemptId, signal),
    (error) =>
      error instanceof HttpError && error.code === "invalid_conversion",
  );
  await rejects(() =>
    readPdfBundle(
      stream(bytes.subarray(0, bytes.length - 1024)),
      source,
      attemptId,
      signal,
    )
  );
  await rejects(() =>
    readPdfBundle(
      stream(tar([...fixture().files, ["extra", encode({})]])),
      source,
      attemptId,
      signal,
    )
  );
});

Deno.test("worker failures remain failures and aborted consumers close their result stream", async () => {
  const test = fixture();
  const failed = encode({ ...test.status, status: "failed", code: "timeout" });
  await rejects(
    () =>
      readPdfBundle(
        stream(tar([["result.json", failed]])),
        source,
        attemptId,
        signal,
      ),
    (error) => error instanceof HttpError && error.code === "pdf_worker_failed",
  );
  let closed = false;
  async function* bad() {
    try {
      yield new Uint8Array(512);
    } finally {
      closed = true;
    }
  }
  await rejects(() => readPdfBundle(bad(), source, attemptId, signal));
  deepStrictEqual(closed, true);
  const abort = AbortSignal.abort();
  await rejects(
    () => readPdfBundle(stream(tar(test.files)), source, attemptId, abort),
    (error) => error instanceof DOMException && error.name === "AbortError",
  );
});
