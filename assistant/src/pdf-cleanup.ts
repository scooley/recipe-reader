import type { TokenCredential } from "@azure/identity";
import { BlobServiceClient } from "@azure/storage-blob";
import { HttpError } from "./errors.ts";

const idPattern =
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const maxTargets = 1000;

export interface PdfCleanupTarget {
  kind: "container" | "group";
  id: string;
  attemptId: string;
  expiresAt: string;
}

export interface PdfCleanupTransport {
  list(signal: AbortSignal): AsyncIterable<PdfCleanupTarget>;
  retire(
    target: PdfCleanupTarget,
    signal: AbortSignal,
  ): Promise<"accepted" | "absent">;
}

function invalid(): never {
  throw new HttpError(
    503,
    "pdf_cleanup_state",
    "PDF cleanup inventory is invalid or incomplete",
  );
}

function validate(target: PdfCleanupTarget): void {
  if (
    !idPattern.test(target.attemptId) ||
    !Number.isFinite(Date.parse(target.expiresAt)) ||
    new Date(target.expiresAt).toISOString() !== target.expiresAt ||
    (target.kind !== "container" && target.kind !== "group") ||
    (target.kind === "container"
      ? target.id !== `rrpdf-${target.attemptId}`
      : !target.id.endsWith(`/containerGroups/rrpdf-${target.attemptId}`))
  ) invalid();
}

export async function sweepPdfCleanup(
  transport: PdfCleanupTransport,
  now: number,
  signal: AbortSignal,
) {
  if (!Number.isSafeInteger(now)) invalid();
  const targets: PdfCleanupTarget[] = [];
  const seen = new Set<string>();
  for await (const target of transport.list(signal)) {
    signal.throwIfAborted();
    validate(target);
    const key = `${target.kind}:${target.id}`;
    if (seen.has(key) || targets.length >= maxTargets) invalid();
    seen.add(key);
    targets.push({ ...target });
  }
  const requests: {
    kind: string;
    attemptId: string;
    outcome: "accepted" | "absent" | "uncertain";
    overdue: boolean;
  }[] = [];
  // Retire namespaces before groups; late creates must not regain access to input.
  targets.sort((a, b) => a.kind.localeCompare(b.kind));
  for (const target of targets) {
    signal.throwIfAborted();
    if (Date.parse(target.expiresAt) > now) continue;
    const overdue = now - Date.parse(target.expiresAt) > 5 * 60_000;
    try {
      const outcome = await transport.retire(target, signal);
      requests.push({
        kind: target.kind,
        attemptId: target.attemptId,
        outcome,
        overdue,
      });
    } catch (error) {
      if (
        !(error instanceof HttpError) || error.code !== "pdf_cleanup_transport"
      ) throw error;
      requests.push({
        kind: target.kind,
        attemptId: target.attemptId,
        outcome: "uncertain",
        overdue,
      });
    }
  }
  return {
    scanned: targets.length,
    // Neither accepted deletes nor single absence observations release admission.
    requests,
    attentionRequired: requests.some((request) =>
      request.outcome === "uncertain" ||
      (request.overdue && request.outcome !== "absent")
    ),
  };
}

function transportFailure(): never {
  throw new HttpError(
    503,
    "pdf_cleanup_transport",
    "PDF cleanup request failed or its outcome is uncertain",
  );
}

export class AzurePdfCleanup implements PdfCleanupTransport {
  private readonly blobs: BlobServiceClient;
  private readonly base: string;
  constructor(
    account: string,
    private readonly credential: TokenCredential,
    subscriptionId: string,
    resourceGroup: string,
  ) {
    if (
      !/^[a-z0-9]{3,24}$/.test(account) || !idPattern.test(subscriptionId) ||
      !/^rr-pdf-[a-z0-9-]{1,60}$/.test(resourceGroup)
    ) {
      throw new Error(
        "Cleanup requires a scratch account and dedicated rr-pdf-* resource group",
      );
    }
    this.blobs = new BlobServiceClient(
      `https://${account}.blob.core.windows.net`,
      credential,
      { retryOptions: { maxTries: 1 } },
    );
    this.base =
      `/subscriptions/${subscriptionId}/resourceGroups/${resourceGroup}/providers/Microsoft.ContainerInstance/containerGroups`;
  }

  private async arm(
    method: string,
    url: URL,
    signal: AbortSignal,
  ): Promise<{ status: number; body: unknown }> {
    if (
      url.origin !== "https://management.azure.com" || url.username ||
      url.password || url.hash ||
      !(url.pathname === this.base ||
        url.pathname.startsWith(`${this.base}/rrpdf-`))
    ) invalid();
    try {
      const token = await this.credential.getToken(
        "https://management.azure.com/.default",
        { abortSignal: signal },
      );
      if (!token) transportFailure();
      const response = await fetch(url, {
        method,
        redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
        headers: { Authorization: `Bearer ${token.token}` },
      });
      const chunks: Uint8Array[] = [];
      let size = 0;
      if (response.body) {
        for await (const chunk of response.body) {
          size += chunk.length;
          if (size > 2 * 1024 * 1024) transportFailure();
          chunks.push(chunk);
        }
      }
      const bytes = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.length;
      }
      return {
        status: response.status,
        body: size ? JSON.parse(new TextDecoder().decode(bytes)) : null,
      };
    } catch {
      transportFailure();
    }
  }

  async *list(signal: AbortSignal): AsyncIterable<PdfCleanupTarget> {
    try {
      let count = 0;
      for await (
        const container of this.blobs.listContainers({
          prefix: "rrpdf-",
          includeMetadata: true,
          abortSignal: signal,
        })
      ) {
        if (++count > maxTargets) invalid();
        if (container.metadata?.rrpdf !== "1") continue;
        yield {
          kind: "container",
          id: container.name,
          attemptId: container.metadata.attemptid,
          expiresAt: container.metadata.expiresat,
        };
      }
      let next: URL | null = new URL(
        `https://management.azure.com${this.base}?api-version=2025-09-01`,
      );
      let pages = 0;
      while (next) {
        if (++pages > 32 || next.pathname !== this.base) invalid();
        const response = await this.arm("GET", next, signal);
        if (
          response.status !== 200 || !response.body ||
          typeof response.body !== "object" || !("value" in response.body) ||
          !Array.isArray(response.body.value)
        ) invalid();
        for (const group of response.body.value) {
          if (++count > maxTargets) invalid();
          if (group.tags?.rrpdf !== "1") continue;
          if (
            typeof group.id !== "string" ||
            group.id !== `${this.base}/rrpdf-${group.tags.attemptid}`
          ) invalid();
          yield {
            kind: "group",
            id: group.id,
            attemptId: group.tags.attemptid,
            expiresAt: group.tags.expiresat,
          };
        }
        next = "nextLink" in response.body && response.body.nextLink
          ? new URL(String(response.body.nextLink))
          : null;
      }
    } catch (error) {
      if (error instanceof HttpError) throw error;
      transportFailure();
    }
  }

  async retire(
    target: PdfCleanupTarget,
    signal: AbortSignal,
  ): Promise<"accepted" | "absent"> {
    validate(target);
    try {
      if (target.kind === "group") {
        if (target.id !== `${this.base}/rrpdf-${target.attemptId}`) invalid();
        const url = new URL(
          `https://management.azure.com${target.id}?api-version=2025-09-01`,
        );
        const current = await this.arm("GET", url, signal);
        if (current.status === 404) return "absent";
        if (
          current.status !== 200 || !current.body ||
          typeof current.body !== "object" || !("tags" in current.body)
        ) transportFailure();
        const tags = current.body.tags;
        if (
          !tags || typeof tags !== "object" || !("rrpdf" in tags) ||
          tags.rrpdf !== "1" || !("attemptid" in tags) ||
          tags.attemptid !== target.attemptId || !("expiresat" in tags) ||
          tags.expiresat !== target.expiresAt
        ) invalid();
        const response = await this.arm("DELETE", url, signal);
        if (response.status === 404) return "absent";
        if (![200, 202, 204].includes(response.status)) transportFailure();
        return "accepted";
      }
      const container = this.blobs.getContainerClient(target.id);
      const properties = await container.getProperties({ abortSignal: signal });
      if (
        properties.metadata?.rrpdf !== "1" ||
        properties.metadata.attemptid !== target.attemptId ||
        properties.metadata.expiresat !== target.expiresAt ||
        !properties.lastModified
      ) invalid();
      await container.delete({
        abortSignal: signal,
        conditions: { ifUnmodifiedSince: properties.lastModified },
      });
      return "accepted";
    } catch (error) {
      if (error instanceof HttpError) throw error;
      if (
        error && typeof error === "object" && "statusCode" in error &&
        error.statusCode === 404
      ) return "absent";
      if (
        error && typeof error === "object" && "code" in error &&
        error.code === "ContainerBeingDeleted"
      ) return "accepted";
      transportFailure();
    }
  }
}
