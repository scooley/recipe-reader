import type { TokenCredential } from "@azure/identity";
import {
  type AciPdfPolicy,
  type AciPdfProfile,
  type AciPdfReceipt,
  type AciPdfReconciliation,
  type AciPdfResource,
  type AciPdfTransport,
  validAciPdfProfile,
} from "./aci-pdf.ts";
import { HttpError } from "./errors.ts";
import { withPdfAbort } from "./pdf-converter.ts";
import { setTimeout as sleep } from "node:timers/promises";

const origin = "https://management.azure.com";
const apiVersion = "2025-09-01";
const terminal = ["Succeeded", "Failed", "Canceled"];
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const workerCommand = ["python", "-I", "-B", "/app/blob_worker.py"];
type Json = Record<string, unknown>;
type Reply = { status: number; body: unknown; headers: Headers };

function failure(kind: "transport" | "policy" | "state" = "transport"): never {
  throw new HttpError(
    503,
    `aci_pdf_${kind}`,
    {
      transport: "ACI ARM request failed or its outcome is uncertain",
      policy: "ACI resource isolation settings could not be verified",
      state: "ACI ownership or operation metadata is invalid",
    }[kind],
  );
}

function object(value: unknown): Json {
  if (!value || typeof value !== "object" || Array.isArray(value)) failure();
  return value as Json;
}

function optionalArray(value: unknown): unknown[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) failure("policy");
  return value;
}

function noItems(value: unknown): void {
  if (optionalArray(value).length) failure("policy");
}

export interface AzureAciPdfOptions {
  profile: AciPdfProfile;
  location: string;
  credential: TokenCredential;
  // Required external evidence provider; ARM configuration alone is not isolation proof.
  verifyPolicy: AciPdfTransport["verifyPolicy"];
  fetch?: typeof fetch;
  pause?: (ms: number, signal: AbortSignal) => Promise<void>;
  now?: () => number;
}

/** ARM transport only. Production must separately supply verified isolation evidence. */
export class AzureAciPdfTransport implements AciPdfTransport {
  private readonly profile: AciPdfProfile;
  private readonly groupBase: string;
  private readonly operationBase: string;
  private readonly request: typeof fetch;
  private readonly pause: (ms: number, signal: AbortSignal) => Promise<void>;
  private readonly now: () => number;

  constructor(private readonly options: AzureAciPdfOptions) {
    if (
      !validAciPdfProfile(options.profile) ||
      !/^[a-z0-9]{1,64}$/.test(options.location) ||
      typeof options.verifyPolicy !== "function"
    ) {
      throw new Error(
        "ACI requires a pinned profile, region and isolation verifier",
      );
    }
    this.options = { ...options, profile: { ...options.profile } };
    this.profile = { ...options.profile };
    this.groupBase =
      `${this.profile.resourceGroupId}/providers/Microsoft.ContainerInstance/containerGroups/rrpdf-`;
    this.operationBase = `/subscriptions/${
      this.profile.resourceGroupId.split("/")[2]
    }/providers/Microsoft.ContainerInstance/locations/${options.location}/operations/`;
    this.request = options.fetch ?? fetch;
    this.pause = options.pause ?? (async (ms, signal) => {
      await sleep(ms, undefined, { signal });
    });
    this.now = options.now ?? Date.now;
  }

  private checkProfile(profile: Readonly<AciPdfProfile>): void {
    if (
      !validAciPdfProfile(profile) ||
      !([
        "account",
        "endpointIp",
        "image",
        "resourceGroupId",
        "subnetId",
      ] as const)
        .every((key) => profile[key] === this.profile[key])
    ) failure("state");
  }

  verifyPolicy(
    profile: Readonly<AciPdfProfile>,
    signal: AbortSignal,
  ): Promise<AciPdfPolicy> {
    this.checkProfile(profile);
    return withPdfAbort(
      signal,
      () =>
        this.options.verifyPolicy(Object.freeze({ ...this.profile }), signal),
    );
  }

  private attempt(groupId: string): string {
    const id = groupId.slice(this.groupBase.length);
    if (groupId !== `${this.groupBase}${id}` || !uuid.test(id)) {
      failure("state");
    }
    return id;
  }

  private operationPath(path: string): boolean {
    return path.startsWith(this.operationBase) &&
      /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,255}$/.test(
        path.slice(this.operationBase.length),
      );
  }

  private async arm(
    method: "GET" | "PUT" | "DELETE",
    path: string,
    signal: AbortSignal,
    body?: unknown,
  ): Promise<Reply> {
    if (!this.operationPath(path)) this.attempt(path);
    if (method !== "GET" && this.operationPath(path)) failure("state");
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
    try {
      return await withPdfAbort(bounded, async () => {
        const token = await this.options.credential.getToken(
          `${origin}/.default`,
          { abortSignal: bounded },
        );
        if (!token?.token) failure();
        bounded.throwIfAborted();
        const response = await this.request(
          `${origin}${path}?api-version=${apiVersion}`,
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
            ? JSON.parse(
              new TextDecoder("utf-8", { fatal: true }).decode(bytes),
            )
            : null,
        };
      });
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      if (error instanceof HttpError) throw error;
      failure();
    }
  }

  private owned(body: unknown, groupId: string): Json {
    const group = object(body);
    const tags = object(group.tags);
    const attemptId = this.attempt(groupId);
    if (
      group.id !== groupId || group.location !== this.options.location ||
      tags.rrpdf !== "1" || tags.attemptid !== attemptId ||
      typeof tags.expiresat !== "string" ||
      !Number.isFinite(Date.parse(tags.expiresat)) ||
      new Date(tags.expiresat).toISOString() !== tags.expiresat
    ) failure("state");
    return group;
  }

  private observe(body: unknown, groupId: string): {
    resource: AciPdfResource;
    state: string;
    current: Json | null;
  } {
    const group = this.owned(body, groupId);
    const properties = object(group.properties);
    if (
      properties.osType !== "Linux" ||
      !Array.isArray(properties.containers) ||
      properties.containers.length !== 1 ||
      !Array.isArray(properties.subnetIds) ||
      properties.subnetIds.length !== 1 ||
      typeof properties.provisioningState !== "string"
    ) failure("policy");
    for (const name of ["initContainers", "extensions", "secretReferences"]) {
      noItems(properties[name]);
    }
    if (
      properties.containerGroupProfile || properties.standbyPoolProfile ||
      properties.identityAcls || properties.dnsConfig ||
      properties.confidentialComputeProperties ||
      properties.encryptionProperties
    ) failure("policy");
    const identity = group.identity == null ? null : object(group.identity);
    if (
      identity && (identity.type !== "None" ||
        Object.keys(identity.userAssignedIdentities ?? {}).length)
    ) failure("policy");
    // Registry authentication is not yet supported; do not smuggle worker identity in.
    noItems(properties.imageRegistryCredentials);
    const container = object(properties.containers[0]);
    if (container.name !== "converter") failure("policy");
    const worker = object(container.properties);
    const resources = object(worker.resources);
    const requests = object(resources.requests);
    const subnet = object(properties.subnetIds[0]);
    if (
      worker.command != null &&
      JSON.stringify(worker.command) !== JSON.stringify(workerCommand)
    ) failure("policy");
    for (const name of ["volumeMounts", "ports"]) noItems(worker[name]);
    if (
      worker.livenessProbe || worker.readinessProbe || worker.securityContext ||
      resources.limits || requests.gpu
    ) failure("policy");
    const environment = optionalArray(worker.environmentVariables).map(object);
    if (
      environment.length !== 1 || environment[0].name !== "PDF_BLOB_CONFIG" ||
      environment[0].value != null
    ) failure("policy");
    const ip = properties.ipAddress == null
      ? null
      : object(properties.ipAddress);
    if (ip && ip.type !== "Private") failure("policy");
    noItems(ip?.ports);
    noItems(properties.volumes);
    const instance = worker.instanceView == null
      ? null
      : object(worker.instanceView);
    const current = instance?.currentState == null
      ? null
      : object(instance.currentState);
    if (
      worker.image !== this.profile.image ||
      subnet.id !== this.profile.subnetId ||
      requests.cpu !== 1 || requests.memoryInGB !== 2 ||
      properties.restartPolicy !== "Never" || properties.diagnostics != null
    ) failure("policy");
    return {
      resource: {
        groupId,
        attemptId: this.attempt(groupId),
        image: worker.image,
        subnetId: subnet.id,
        cpuCores: requests.cpu,
        memoryMiB: requests.memoryInGB * 1024,
        restartPolicy: properties.restartPolicy,
        identities: [],
        ports: optionalArray(ip?.ports),
        volumes: optionalArray(properties.volumes),
        publicIp: null,
        diagnosticsEnabled: properties.diagnostics != null,
        environmentNames: ["PDF_BLOB_CONFIG"],
      },
      state: properties.provisioningState,
      current,
    };
  }

  private operation(reply: Reply): string | null {
    const async = reply.headers.get("azure-asyncoperation");
    const location = reply.headers.get("location");
    const header = async ?? location;
    if (header === null) return null;
    try {
      if (header.length > 4096 || /[%\\#]/.test(header)) failure("state");
      const url = new URL(header, origin);
      if (
        url.origin !== origin || url.username || url.password || url.hash ||
        !this.operationPath(url.pathname) ||
        [...url.searchParams].some(([key, value]) =>
          key !== "api-version" || value !== apiVersion
        ) ||
        url.searchParams.getAll("api-version").length > 1
      ) failure("state");
      return `arm-${async !== null ? "async" : "location"}:${url.pathname}`;
    } catch (error) {
      if (error instanceof HttpError) throw error;
      failure("state");
    }
  }

  private delay(reply: Reply): number {
    const value = reply.headers.get("retry-after");
    if (value === null) return 1000;
    if (/^\d{1,6}$/.test(value)) return Math.max(1000, Number(value) * 1000);
    if (/^\d+$/.test(value)) failure();
    const date = Date.parse(value);
    const delay = Math.max(1000, date - this.now());
    if (!Number.isSafeInteger(delay) || delay > 2_147_483_647) failure();
    return delay;
  }

  private async poll(
    operation: string,
    signal: AbortSignal,
  ): Promise<{ state: string; reply: Reply }> {
    const match = /^arm-(async|location):(\/.*)$/.exec(operation);
    if (!match || !this.operationPath(match[2])) failure("state");
    const reply = await this.arm("GET", match[2], signal);
    if (reply.status === 202) return { state: "InProgress", reply };
    if (reply.status === 204 && match[1] === "location") {
      return { state: "Succeeded", reply };
    }
    if (reply.status !== 200) failure();
    if (reply.body === null && match[1] === "location") {
      return { state: "Succeeded", reply };
    }
    const body = object(reply.body);
    if (typeof body.status === "string") return { state: body.status, reply };
    if (match[1] === "location") {
      const properties = object(body.properties);
      if (typeof properties.provisioningState === "string") {
        return { state: properties.provisioningState, reply };
      }
    }
    failure();
  }

  private async finish(
    operation: string,
    initial: Reply,
    signal: AbortSignal,
  ): Promise<void> {
    let reply = initial;
    while (true) {
      await withPdfAbort(signal, () => this.pause(this.delay(reply), signal));
      const observed = await this.poll(operation, signal);
      if (terminal.includes(observed.state)) {
        if (observed.state !== "Succeeded") failure();
        return;
      }
      reply = observed.reply;
    }
  }

  async create(
    request: Parameters<AciPdfTransport["create"]>[0],
    record: Parameters<AciPdfTransport["create"]>[1],
    signal: AbortSignal,
  ): Promise<void> {
    this.checkProfile(request.profile);
    if (
      this.attempt(request.groupId) !== request.attemptId ||
      request.cpuCores !== 1 || request.memoryMiB !== 2048 ||
      request.restartPolicy !== "Never" ||
      request.expiresAt !== request.grant.expiresAt ||
      !Number.isFinite(Date.parse(request.expiresAt)) ||
      Date.parse(request.expiresAt) <= this.now() ||
      Date.parse(request.expiresAt) - this.now() > 95_000
    ) failure("state");
    const previous = await this.arm("GET", request.groupId, signal);
    if (previous.status !== 404) failure("state");
    const reply = await this.arm("PUT", request.groupId, signal, {
      location: this.options.location,
      tags: {
        rrpdf: "1",
        attemptid: request.attemptId,
        expiresat: request.expiresAt,
      },
      properties: {
        osType: "Linux",
        restartPolicy: "Never",
        subnetIds: [{ id: this.profile.subnetId }],
        containers: [{
          name: "converter",
          properties: {
            image: this.profile.image,
            command: workerCommand,
            environmentVariables: [{
              name: "PDF_BLOB_CONFIG",
              secureValue: request.grant.toSecureJson(),
            }],
            resources: { requests: { cpu: 1, memoryInGB: 2 } },
          },
        }],
      },
    });
    if (![200, 201, 202].includes(reply.status)) failure();
    const operation = this.operation(reply);
    if (operation) {
      await withPdfAbort(signal, () => record(operation));
      await this.finish(operation, reply, signal);
    } else {
      const observed = this.observe(reply.body, request.groupId);
      if (
        reply.status === 202 || !terminal.includes(observed.state)
      ) failure();
      await withPdfAbort(signal, () => record("aci-create-complete"));
      if (observed.state !== "Succeeded") failure();
    }
  }

  async inspect(groupId: string, signal: AbortSignal): Promise<AciPdfResource> {
    const reply = await this.arm("GET", groupId, signal);
    if (reply.status !== 200) failure();
    return this.observe(reply.body, groupId).resource;
  }

  async waitForExit(
    groupId: string,
    signal: AbortSignal,
  ): Promise<{ exitCode: number }> {
    while (true) {
      const reply = await this.arm("GET", groupId, signal);
      if (reply.status !== 200) failure();
      const observed = this.observe(reply.body, groupId);
      if (["Failed", "Canceled"].includes(observed.state)) failure();
      if (observed.current?.state === "Terminated") {
        const exitCode = observed.current.exitCode;
        if (typeof exitCode !== "number" || !Number.isInteger(exitCode)) {
          failure();
        }
        return { exitCode };
      }
      await withPdfAbort(signal, () => this.pause(this.delay(reply), signal));
    }
  }

  async reconcile(
    receipt: Readonly<AciPdfReceipt>,
    signal: AbortSignal,
  ): Promise<AciPdfReconciliation> {
    this.checkProfile(receipt.profile);
    const groupId = `${this.groupBase}${receipt.attemptId}`;
    this.attempt(groupId);
    const settled = async (
      operation: string | null,
      kind: "create" | "delete",
    ) => {
      if (operation === `aci-${kind}-complete`) return true;
      if (operation === null) return false;
      return terminal.includes((await this.poll(operation, signal)).state);
    };
    const creationSettled = !receipt.creationStarted ||
      await settled(receipt.creationOperation, "create");
    const deletionSettled = !receipt.deletionStarted ||
      await settled(receipt.deletionOperation, "delete");
    const reply = await this.arm("GET", groupId, signal);
    if (reply.status === 200) this.owned(reply.body, groupId);
    else if (reply.status !== 404) failure();
    return {
      groupId,
      attemptId: receipt.attemptId,
      creationSettled,
      deletionSettled,
      absent: reply.status === 404,
    };
  }

  async delete(
    groupId: string,
    attemptId: string,
    record: Parameters<AciPdfTransport["delete"]>[2],
    signal: AbortSignal,
  ): Promise<void> {
    if (this.attempt(groupId) !== attemptId) failure("state");
    const before = await this.arm("GET", groupId, signal);
    // An absence observation is not a completion receipt for an unknown delete.
    if (before.status === 404) return;
    if (before.status !== 200) failure();
    this.owned(before.body, groupId);
    const reply = await this.arm("DELETE", groupId, signal);
    if (![200, 202, 204].includes(reply.status)) failure();
    const operation = this.operation(reply);
    if (operation) {
      await withPdfAbort(signal, () => record(operation));
      await this.finish(operation, reply, signal);
    } else {
      if (reply.status === 202) failure();
      if (reply.status === 200 && reply.body !== null) {
        const group = this.owned(reply.body, groupId);
        const state = object(group.properties).provisioningState;
        if (typeof state !== "string" || !terminal.includes(state)) failure();
      }
      await withPdfAbort(signal, () => record("aci-delete-complete"));
    }
  }
}
