import { z } from "npm:zod@4.3.6";
import { AzureCliCredential } from "npm:@azure/identity@4.14.1";
import {
  AzurePdfScratch,
  BLOB_RETIREMENT_MS,
  PdfBlobHandoff,
  type PdfBlobReceipt,
} from "../../assistant/src/pdf-handoff.ts";
import { armToken } from "../../.swamp/pulled-extensions/@dougschaefer/azure/models/azure/_helpers.ts";
import { BlobTrialOutputsSchema } from "./pdf_blob_trial.ts";

export const BlobProbeArgumentsSchema = BlobTrialOutputsSchema.extend({
  subscriptionId: z.uuid(),
  resourceGroup: z.string().regex(/^rr-pdftrial-[a-z0-9-]{1,60}$/),
});

const denied = z.enum(["timeout", "refused_or_unreachable"]);
export const BlobObservationsSchema = z.strictObject({
  uid: z.literal(10001),
  sourceRead: z.literal(true),
  inputWriteDenied: z.literal(true),
  crossBlobDenied: z.literal(true),
  outputReadDenied: z.literal(true),
  outputCreated: z.literal(true),
  outputOverwriteDenied: z.literal(true),
  outputDeleteDenied: z.literal(true),
  untrustedCertificateDenied: z.literal(true),
  expiredReadDenied: z.literal(true),
  expiredCreateDenied: z.literal(true),
  publicHttps: denied,
  publicDnsTcp: denied,
  metadata: denied,
  otherPrivate: denied,
  platformDns: z.literal("no_response"),
});

export const BlobProbeReceiptSchema = z.strictObject({
  groupId: z.string(),
  resourceGroup: z.string(),
  stage: z.enum(["reserved", "creating", "observed", "retiring", "retired"]),
  receipt: z.unknown().optional(),
  observedAt: z.number().optional(),
  elapsedMs: z.number().optional(),
  observations: BlobObservationsSchema.optional(),
});

type Context = {
  repoDir: string;
  writeResource: (
    spec: string,
    name: string,
    value: Record<string, unknown>,
  ) => Promise<{ name: string }>;
};
type Request = (method: string, path: string, body?: unknown) => Promise<{
  status: number;
  body: unknown;
}>;

async function request(method: string, path: string, body?: unknown) {
  const token = await armToken();
  const response = await fetch(`https://management.azure.com${path}`, {
    method,
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength > 2 * 1024 * 1024) throw new Error("Oversized trial ARM response");
  return {
    status: response.status,
    body: bytes.byteLength ? JSON.parse(new TextDecoder().decode(bytes)) : null,
  };
}

function checked(response: { status: number; body: unknown }, statuses = [200]) {
  if (!statuses.includes(response.status)) {
    const error = z.object({ error: z.object({ code: z.string().regex(/^[A-Za-z0-9_.-]{1,120}$/) }) }).safeParse(response.body);
    throw new Error(`Blob trial ARM request failed (${response.status}, ${error.success ? error.data.error.code : "unknown_code"}); reconcile before retrying`);
  }
  return response.body;
}

export async function verifyBlobNetwork(input: unknown, api: Request) {
  const args = BlobProbeArgumentsSchema.parse(input);
  const base = `/subscriptions/${args.subscriptionId}/resourceGroups/${args.resourceGroup}`;
  const storageId = `${base}/providers/Microsoft.Storage/storageAccounts/${args.scratchAccountName}`;
  if (
    args.workerSubnetId !== `${base}/providers/Microsoft.Network/virtualNetworks/pdf-blob-trial/subnets/worker` ||
    args.workerNsgId !== `${base}/providers/Microsoft.Network/networkSecurityGroups/rr-pdf-worker-${args.scratchAccountName.slice(5)}` ||
    args.blobPrivateEndpointId !== `${base}/providers/Microsoft.Network/privateEndpoints/rr-pdf-blob-${args.scratchAccountName.slice(5)}`
  ) throw new Error("Unexpected Blob trial resource IDs");
  const [group, subnet, nsg, endpoint, storage, service] = await Promise.all([
    `${base}?api-version=2024-03-01`,
    `${args.workerSubnetId}?api-version=2024-05-01`,
    `${args.workerNsgId}?api-version=2024-05-01`,
    `${args.blobPrivateEndpointId}?api-version=2024-05-01`,
    `${storageId}?api-version=2023-05-01`,
    `${storageId}/blobServices/default?api-version=2023-05-01`,
  ].map(async (path) => checked(await api("GET", path))));
  z.object({ location: z.literal("eastus"), tags: z.object({ purpose: z.literal("pdf-blob-trial") }) }).parse(group);
  const network = z.object({ properties: z.object({
    addressPrefix: z.literal("10.243.0.0/24"),
    defaultOutboundAccess: z.literal(false),
    networkSecurityGroup: z.object({ id: z.literal(args.workerNsgId) }),
    natGateway: z.nullish(z.never()),
    routeTable: z.nullish(z.never()),
    serviceEndpoints: z.array(z.never()).optional(),
    delegations: z.array(z.object({ properties: z.object({ serviceName: z.literal("Microsoft.ContainerInstance/containerGroups") }) })).length(1),
  }) }).parse(subnet);
  const policy = z.object({ properties: z.object({ securityRules: z.array(z.object({ properties: z.object({
    priority: z.number(), direction: z.string(), access: z.string(), protocol: z.string(),
    sourceAddressPrefix: z.literal("*"), sourcePortRange: z.literal("*"),
    destinationAddressPrefix: z.string(), destinationPortRange: z.string(),
  }) })).length(5) }) }).parse(nsg);
  const expected = [
    [100, "Outbound", "Allow", "Tcp", args.endpointIp, "443"],
    [100, "Inbound", "Deny", "*", "*", "*"],
    [110, "Outbound", "Deny", "*", "AzurePlatformDNS", "*"],
    [120, "Outbound", "Deny", "*", "AzurePlatformIMDS", "*"],
    [130, "Outbound", "Deny", "*", "*", "*"],
  ];
  for (const [priority, direction, access, protocol, destinationAddressPrefix, destinationPortRange] of expected) {
    if (!policy.properties.securityRules.some(({ properties: rule }) =>
      rule.priority === priority && rule.direction === direction && rule.access === access &&
      rule.protocol === protocol && rule.destinationAddressPrefix === destinationAddressPrefix && rule.destinationPortRange === destinationPortRange
    )) throw new Error("Unexpected Blob trial network rule");
  }
  z.object({ properties: z.object({
    subnet: z.object({ id: z.literal(`${base}/providers/Microsoft.Network/virtualNetworks/pdf-blob-trial/subnets/endpoint`) }),
    ipConfigurations: z.array(z.object({ properties: z.object({ privateIPAddress: z.literal(args.endpointIp), groupId: z.literal("blob"), memberName: z.literal("blob") }) })).length(1),
    privateLinkServiceConnections: z.array(z.object({ properties: z.object({
      privateLinkServiceId: z.literal(storageId), groupIds: z.tuple([z.literal("blob")]),
      privateLinkServiceConnectionState: z.object({ status: z.literal("Approved") }),
    }) })).length(1),
  }) }).parse(endpoint);
  z.object({ properties: z.object({
    allowSharedKeyAccess: z.literal(false), allowBlobPublicAccess: z.literal(false),
    supportsHttpsTrafficOnly: z.literal(true), minimumTlsVersion: z.literal("TLS1_2"),
  }) }).parse(storage);
  z.object({ properties: z.object({
    isVersioningEnabled: z.literal(false),
    deleteRetentionPolicy: z.object({ enabled: z.literal(false) }),
    containerDeleteRetentionPolicy: z.object({ enabled: z.literal(false) }),
    changeFeed: z.object({ enabled: z.literal(false) }),
    restorePolicy: z.object({ enabled: z.literal(false) }),
  }) }).parse(service);
  return network;
}

export async function runBlobProbe(input: unknown, context: Context, api: Request = request) {
  const args = BlobProbeArgumentsSchema.parse(input);
  await verifyBlobNetwork(args, api);
  const attemptId = crypto.randomUUID();
  const groupId = `/subscriptions/${args.subscriptionId}/resourceGroups/${args.resourceGroup}/providers/Microsoft.ContainerInstance/containerGroups/rrpdf-${attemptId}`;
  const groupPath = `${groupId}?api-version=2025-09-01`;
  const previous = await api("GET", groupPath);
  if (previous.status !== 404) throw new Error("Blob trial group exists; inspect instead of overwriting");
  const script = await Deno.readTextFile(`${context.repoDir}/assistant/converter/blob_probe.py`);
  const scratch = new AzurePdfScratch(args.scratchAccountName, new AzureCliCredential({ subscription: args.subscriptionId }));
  const handoff = new PdfBlobHandoff(scratch, args.scratchAccountName, args.endpointIp);
  const source = new TextEncoder().encode("%PDF-1.7\nSynthetic transport fixture; never parsed.\n");
  let receipt: PdfBlobReceipt | undefined;
  let observedAt: number | null = null;
  let creating = false;
  let observations: z.infer<typeof BlobObservationsSchema> | undefined;
  let elapsedMs: number | undefined;
  const record = (stage: string) => context.writeResource("blobProbe", "blob-probe", {
    groupId, resourceGroup: args.resourceGroup, stage, receipt,
    ...(observedAt === null ? {} : { observedAt }),
    ...(observations ? { observations } : {}),
    ...(elapsedMs === undefined ? {} : { elapsedMs }),
  });
  const started = Date.now();
  try {
    const prepared = await handoff.prepare(attemptId, source, started + 95_000, async (value) => {
      receipt = { ...value };
      await record("reserved");
    }, AbortSignal.timeout(95_000));
    await record("creating");
    creating = true;
    checked(await api("PUT", groupPath, {
      location: "eastus",
      tags: { rrpdf: "1", attemptid: attemptId, expiresat: receipt!.expiresAt },
      properties: {
        osType: "Linux", restartPolicy: "Never", subnetIds: [{ id: args.workerSubnetId }],
        containers: [{ name: "probe", properties: {
          image: "python:3.12.16-slim-bookworm@sha256:44cf1793efa7c7a476bb0f2cff81443f4a072c90c1cb127e2924933daa3e8c64",
          command: ["python", "-I", "-B", "-c", script],
          environmentVariables: [{ name: "PDF_BLOB_HANDOFF", secureValue: prepared.grant.toSecureJson() }],
          resources: { requests: { cpu: 1, memoryInGB: 2 } },
        } }],
      },
    }), [200, 201, 202]);
    const deadline = Date.now() + 180_000;
    while (true) {
      const state = z.object({ properties: z.object({
        provisioningState: z.string(),
        containers: z.array(z.object({ properties: z.object({ instanceView: z.object({ currentState: z.object({ state: z.string(), exitCode: z.number().optional() }) }).optional() }) })).length(1),
      }) }).parse(checked(await api("GET", groupPath)));
      const execution = state.properties.containers[0].properties.instanceView?.currentState;
      if (state.properties.provisioningState === "Failed") throw new Error("Blob probe provisioning failed");
      if (execution?.state === "Terminated") {
        if (execution.exitCode !== 0) throw new Error("Blob probe process failed");
        const logs = z.object({ content: z.string().max(4096) }).parse(checked(await api("GET", `${groupId}/containers/probe/logs?api-version=2025-09-01&tail=5`)));
        const result = z.object({ status: z.literal("observed"), observations: BlobObservationsSchema }).safeParse(JSON.parse(logs.content.trim()));
        if (!result.success) throw new Error("Blob probe did not verify all capability/network checks; inspect the content-free trial diagnostics");
        observations = result.data.observations;
        break;
      }
      if (Date.now() >= deadline) throw new Error("Blob probe startup/execution timed out; do not repeat creation");
      await new Promise((resolve) => setTimeout(resolve, 3_000));
    }
    elapsedMs = Date.now() - started;
    let bytes = new Uint8Array();
    for await (const chunk of scratch.result(prepared.receipt, AbortSignal.timeout(15_000))) {
      if (bytes.length + chunk.length > 1024) throw new Error("Unexpected synthetic probe output size");
      const next = new Uint8Array(bytes.length + chunk.length);
      next.set(bytes); next.set(chunk, bytes.length); bytes = next;
    }
    const expected = new Uint8Array(1024);
    expected.set(new TextEncoder().encode("synthetic transport result\n"));
    if (bytes.length !== expected.length || bytes.some((byte, index) => byte !== expected[index])) throw new Error("Synthetic output was overwritten or changed");
    await record("observed");
  } finally {
    if (receipt) {
      const signal = AbortSignal.timeout(120_000);
      await handoff.retire(receipt, null, async (value) => {
        observedAt = value;
        await record("retiring");
      }, signal);
      // This trial's cleanup window is separate from the production 105-second gate.
      await new Promise((resolve) => setTimeout(resolve, BLOB_RETIREMENT_MS));
      if (await handoff.retire(receipt, observedAt, async () => {}, signal) !== "retired") throw new Error("Blob trial retirement remains uncertain");
    }
    if (creating) {
      checked(await api("DELETE", groupPath), [200, 202, 204, 404]);
      const deadline = Date.now() + 90_000;
      while (true) {
        const state = await api("GET", groupPath);
        if (state.status === 404) break;
        checked(state);
        if (Date.now() >= deadline) throw new Error("Blob trial ACI deletion remains uncertain; delete and verify the dedicated trial group");
        await new Promise((resolve) => setTimeout(resolve, 3_000));
      }
    }
    if (receipt) await record("retired");
  }
  return { dataHandles: [] };
}
