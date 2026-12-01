import {
  BlobSASPermissions,
  BlobServiceClient,
  generateBlobSASQueryParameters,
  SASProtocol,
  type UserDelegationKey,
} from "npm:@azure/storage-blob@12.34.0";
import type { TokenCredential } from "npm:@azure/identity@4.14.1";
import { sha256 } from "./documents.ts";
import { HttpError } from "./errors.ts";
import { MAX_PDF_BUNDLE_BYTES, readPdfBundle } from "./pdf-bundle.ts";

const idPattern =
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
export const BLOB_RETIREMENT_MS = 30_000;

export interface PdfBlobReceipt {
  schema: 1;
  attemptId: string;
  container: string;
  createdAt: string;
  expiresAt: string;
  sourceSha256: string;
  sourceSize: number;
}

export function pdfBlobMetadata(
  receipt: PdfBlobReceipt,
): Record<string, string> {
  validatePdfBlobReceipt(receipt);
  return {
    rrpdf: "1",
    attemptid: receipt.attemptId,
    expiresat: receipt.expiresAt,
  };
}

export function validatePdfBlobReceipt(receipt: PdfBlobReceipt): void {
  if (
    receipt.schema !== 1 || !idPattern.test(receipt.attemptId) ||
    receipt.container !== `rrpdf-${receipt.attemptId}` ||
    !/^[a-f0-9]{64}$/.test(receipt.sourceSha256) ||
    !Number.isSafeInteger(receipt.sourceSize) || receipt.sourceSize < 8 ||
    receipt.sourceSize > 25 * 1024 * 1024 ||
    !Number.isFinite(Date.parse(receipt.createdAt)) ||
    !Number.isFinite(Date.parse(receipt.expiresAt)) ||
    new Date(receipt.createdAt).toISOString() !== receipt.createdAt ||
    new Date(receipt.expiresAt).toISOString() !== receipt.expiresAt ||
    Date.parse(receipt.expiresAt) <= Date.parse(receipt.createdAt) ||
    Date.parse(receipt.expiresAt) - Date.parse(receipt.createdAt) > 95_000
  ) {
    throw new HttpError(
      503,
      "pdf_handoff_state",
      "Invalid PDF handoff receipt",
    );
  }
}

export interface PdfScratch {
  create(receipt: PdfBlobReceipt, signal: AbortSignal): Promise<void>;
  upload(
    receipt: PdfBlobReceipt,
    source: Uint8Array,
    signal: AbortSignal,
  ): Promise<void>;
  delegationKey(
    start: Date,
    end: Date,
    signal: AbortSignal,
  ): Promise<UserDelegationKey>;
  result(
    receipt: PdfBlobReceipt,
    signal: AbortSignal,
  ): AsyncIterable<Uint8Array>;
  deleteContainer(receipt: PdfBlobReceipt, signal: AbortSignal): Promise<void>;
  absent(receipt: PdfBlobReceipt, signal: AbortSignal): Promise<boolean>;
}

export class PdfBlobGrant {
  readonly #configuration: string;
  constructor(
    readonly expiresAt: string,
    configuration: string,
  ) {
    this.#configuration = configuration;
  }
  // Explicit escape hatch for ACI secureValue only, never receipts or diagnostics.
  toSecureJson(): string {
    return this.#configuration;
  }
  toJSON(): string {
    return "[redacted PDF Blob grant]";
  }
  [Symbol.for("Deno.customInspect")](): string {
    return this.toJSON();
  }
  [Symbol.for("nodejs.util.inspect.custom")](): string {
    return this.toJSON();
  }
}

export class PdfBlobHandoff {
  constructor(
    private readonly scratch: PdfScratch,
    private readonly account: string,
    private readonly endpointIp: string,
    private readonly now: () => number = Date.now,
  ) {
    const parts = endpointIp.split(".").map(Number);
    if (
      !/^[a-z0-9]{3,24}$/.test(account) || parts.length !== 4 ||
      !parts.every((part) =>
        Number.isInteger(part) && part >= 0 && part <= 255
      ) ||
      parts.join(".") !== endpointIp ||
      !(parts[0] === 10 ||
        (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
        (parts[0] === 192 && parts[1] === 168))
    ) {
      throw new Error(
        "PDF handoff requires a canonical account name and RFC1918 private endpoint IPv4 address",
      );
    }
  }

  async prepare(
    attemptId: string,
    source: Uint8Array,
    workDeadline: number,
    record: (receipt: Readonly<PdfBlobReceipt>) => Promise<void>,
    signal: AbortSignal,
  ): Promise<{ receipt: PdfBlobReceipt; grant: PdfBlobGrant }> {
    const now = this.now();
    if (
      !idPattern.test(attemptId) || !Number.isSafeInteger(workDeadline) ||
      workDeadline <= now || workDeadline - now > 95_000
    ) {
      throw new HttpError(
        503,
        "pdf_handoff_deadline",
        "Invalid or expired PDF work deadline",
      );
    }
    workDeadline = Math.floor(workDeadline / 1000) * 1000;
    if (workDeadline <= now) {
      throw new HttpError(
        503,
        "pdf_handoff_deadline",
        "PDF work deadline expired",
      );
    }
    if (
      source.length < 8 || source.length > 25 * 1024 * 1024 ||
      new TextDecoder().decode(source.subarray(0, 5)) !== "%PDF-"
    ) {
      throw new HttpError(
        415,
        "invalid_pdf",
        "Expected PDF bytes no larger than 25 MiB",
      );
    }
    const bytes = source.slice();
    const receipt: PdfBlobReceipt = {
      schema: 1,
      attemptId,
      container: `rrpdf-${attemptId}`,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(workDeadline).toISOString(),
      sourceSha256: sha256(bytes),
      sourceSize: bytes.length,
    };
    const bounded = AbortSignal.any([
      signal,
      AbortSignal.timeout(workDeadline - now),
    ]);
    const active = () => {
      bounded.throwIfAborted();
      if (this.now() >= workDeadline) {
        throw new HttpError(
          503,
          "pdf_handoff_deadline",
          "PDF work deadline expired",
        );
      }
    };
    active();
    // Must durably reserve this never-reused attempt before any remote write.
    await record(Object.freeze({ ...receipt }));
    active();
    await this.scratch.create(receipt, bounded);
    active();
    await this.scratch.upload(receipt, bytes, bounded);
    active();
    const key = await this.scratch.delegationKey(
      new Date(now - 300_000),
      new Date(workDeadline),
      bounded,
    );
    active();
    const signed = (blobName: string, permissions: string) => {
      const sas = generateBlobSASQueryParameters(
        {
          containerName: receipt.container,
          blobName,
          permissions: BlobSASPermissions.parse(permissions),
          protocol: SASProtocol.Https,
          expiresOn: new Date(workDeadline),
        },
        key,
        this.account,
      ).toString();
      return `https://${this.account}.blob.core.windows.net/${receipt.container}/${blobName}?${sas}`;
    };
    const config = JSON.stringify({
      schema: 1,
      attemptId,
      account: this.account,
      endpointIp: this.endpointIp,
      expiresAt: receipt.expiresAt,
      sourceSha256: receipt.sourceSha256,
      sourceSize: receipt.sourceSize,
      inputUrl: signed("source.pdf", "r"),
      resultUrl: signed("result.tar", "c"),
    });
    return { receipt, grant: new PdfBlobGrant(receipt.expiresAt, config) };
  }

  async read(receipt: PdfBlobReceipt, source: Uint8Array, signal: AbortSignal) {
    validatePdfBlobReceipt(receipt);
    if (
      source.length !== receipt.sourceSize ||
      sha256(source) !== receipt.sourceSha256
    ) {
      throw new HttpError(
        502,
        "pdf_handoff_source",
        "PDF does not match its handoff receipt",
      );
    }
    const remaining = Date.parse(receipt.expiresAt) - this.now();
    if (remaining <= 0) {
      throw new HttpError(
        503,
        "pdf_handoff_deadline",
        "PDF work deadline expired",
      );
    }
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(remaining)]);
    return await readPdfBundle(
      this.scratch.result(receipt, bounded),
      source,
      receipt.attemptId,
      bounded,
    );
  }

  async retire(
    receipt: PdfBlobReceipt,
    observedAt: number | null,
    recordRetiring: (observedAt: number) => Promise<void>,
    signal: AbortSignal,
  ): Promise<"pending" | "retired"> {
    validatePdfBlobReceipt(receipt);
    signal.throwIfAborted();
    if (observedAt === null) {
      await this.scratch.deleteContainer(receipt, signal);
      await recordRetiring(this.now());
      return "pending";
    }
    if (
      !Number.isSafeInteger(observedAt) ||
      observedAt < Date.parse(receipt.createdAt) || observedAt > this.now()
    ) {
      throw new HttpError(
        503,
        "pdf_handoff_state",
        "Invalid Blob retirement observation",
      );
    }
    if (this.now() - observedAt < BLOB_RETIREMENT_MS) return "pending";
    return await this.scratch.absent(receipt, signal) ? "retired" : "pending";
  }
}

function status(error: unknown): number | undefined {
  return error && typeof error === "object" && "statusCode" in error &&
      typeof error.statusCode === "number"
    ? error.statusCode
    : undefined;
}

async function safe<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch {
    throw new HttpError(
      503,
      "pdf_blob_transport",
      "PDF Blob operation failed or its outcome is uncertain; reconcile the receipt",
    );
  }
}

export class AzurePdfScratch implements PdfScratch {
  readonly client: BlobServiceClient;
  constructor(account: string, credential: TokenCredential) {
    if (!/^[a-z0-9]{3,24}$/.test(account)) {
      throw new Error("Invalid scratch account name");
    }
    this.client = new BlobServiceClient(
      `https://${account}.blob.core.windows.net`,
      credential,
      { retryOptions: { maxTries: 1 } },
    );
  }
  async create(receipt: PdfBlobReceipt, signal: AbortSignal): Promise<void> {
    await safe(() =>
      this.client.getContainerClient(receipt.container).create({
        metadata: pdfBlobMetadata(receipt),
        abortSignal: signal,
      })
    );
  }
  async upload(
    receipt: PdfBlobReceipt,
    source: Uint8Array,
    signal: AbortSignal,
  ): Promise<void> {
    await safe(() =>
      this.client.getContainerClient(receipt.container).getBlockBlobClient(
        "source.pdf",
      ).upload(source, source.length, {
        abortSignal: signal,
        conditions: { ifNoneMatch: "*" },
        blobHTTPHeaders: { blobContentType: "application/pdf" },
      })
    );
  }
  async delegationKey(
    start: Date,
    end: Date,
    signal: AbortSignal,
  ): Promise<UserDelegationKey> {
    return await safe(() =>
      this.client.getUserDelegationKey(start, end, { abortSignal: signal })
    );
  }
  async *result(
    receipt: PdfBlobReceipt,
    signal: AbortSignal,
  ): AsyncIterable<Uint8Array> {
    validatePdfBlobReceipt(receipt);
    const response = await safe(() =>
      this.client.getContainerClient(receipt.container).getBlobClient(
        "result.tar",
      ).download(0, undefined, { abortSignal: signal })
    );
    const body = response.readableStreamBody;
    if (!body) {
      throw new HttpError(
        502,
        "invalid_conversion_bundle",
        "Missing converter result stream",
      );
    }
    try {
      if (
        response.contentLength === undefined || response.contentLength < 1024 ||
        response.contentLength > MAX_PDF_BUNDLE_BYTES ||
        (response.contentEncoding && response.contentEncoding !== "identity")
      ) {
        throw new HttpError(
          502,
          "invalid_conversion_bundle",
          "Invalid result content headers",
        );
      }
      for await (const chunk of body) {
        signal.throwIfAborted();
        if (typeof chunk === "string") throw new Error("Expected bytes");
        yield chunk;
      }
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(
        503,
        "pdf_blob_transport",
        "PDF result transfer failed",
      );
    } finally {
      body.destroy();
    }
  }
  async deleteContainer(
    receipt: PdfBlobReceipt,
    signal: AbortSignal,
  ): Promise<void> {
    validatePdfBlobReceipt(receipt);
    await safe(async () => {
      const container = this.client.getContainerClient(receipt.container);
      try {
        const properties = await container.getProperties({
          abortSignal: signal,
        });
        const expected = pdfBlobMetadata(receipt);
        if (
          !properties.lastModified ||
          Object.entries(expected).some(([name, value]) =>
            properties.metadata?.[name] !== value
          )
        ) throw new Error("Scratch container ownership mismatch");
        await container.delete({
          abortSignal: signal,
          conditions: { ifUnmodifiedSince: properties.lastModified },
        });
      } catch (error) {
        if (status(error) !== 404) throw error;
      }
    });
  }
  async absent(receipt: PdfBlobReceipt, signal: AbortSignal): Promise<boolean> {
    validatePdfBlobReceipt(receipt);
    return await safe(async () => {
      const container = this.client.getContainerClient(receipt.container);
      for (
        const get of [
          () => container.getProperties({ abortSignal: signal }),
          () =>
            container.getBlobClient("source.pdf").getProperties({
              abortSignal: signal,
            }),
          () =>
            container.getBlobClient("result.tar").getProperties({
              abortSignal: signal,
            }),
        ]
      ) {
        try {
          await get();
          return false;
        } catch (error) {
          if (status(error) !== 404) throw error;
        }
      }
      return true;
    });
  }
}
