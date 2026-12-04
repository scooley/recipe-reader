import type { TokenCredential } from "@azure/identity";
import {
  type AciPdfPolicy,
  type AciPdfProfile,
  type AciPdfTransport,
  validAciPdfProfile,
  verifyAciPdfPolicy,
} from "./aci-pdf.ts";
import { HttpError } from "./errors.ts";
import { pdfArmRequest } from "./pdf-arm.ts";
import { withPdfAbort } from "./pdf-converter.ts";

type Json = Record<string, unknown>;

export interface AciPdfInfrastructure {
  profile: AciPdfProfile;
  location: string;
  workerNsgId: string;
  privateEndpointId: string;
  privateEndpointSubnetId: string;
  cleanup: {
    jobId: string;
    image: string;
    environmentId: string;
    identityId: string;
    identityClientId: string;
  };
}

export interface AciPdfPolicyOptions {
  infrastructure: AciPdfInfrastructure;
  credential: TokenCredential;
  // Effective network, image, TLS/SAS and independent cleanup evidence is still required.
  runtimeEvidence: AciPdfTransport["verifyPolicy"];
  fetch?: typeof fetch;
}

function failure(): never {
  throw new HttpError(
    503,
    "aci_pdf_policy",
    "Required ACI PDF infrastructure configuration could not be verified",
  );
}

function object(value: unknown): Json {
  if (!value || typeof value !== "object" || Array.isArray(value)) failure();
  return value as Json;
}

function array(value: unknown): unknown[] {
  if (!Array.isArray(value)) failure();
  return value;
}

function empty(value: unknown): void {
  if (value != null && array(value).length) failure();
}

function only(value: unknown): Json {
  const items = array(value);
  if (items.length !== 1) failure();
  return object(items[0]);
}

function equals(actual: unknown, expected: unknown): void {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) failure();
}

function properties(value: unknown, id: string, location?: string): Json {
  const resource = object(value);
  if (resource.id !== id || (location && resource.location !== location)) {
    failure();
  }
  const result = object(resource.properties);
  if (result.provisioningState !== "Succeeded") failure();
  return result;
}

export class AzureAciPdfPolicyVerifier {
  private readonly infrastructure: AciPdfInfrastructure;
  private readonly request: typeof fetch;
  private readonly storageId: string;
  constructor(private readonly options: AciPdfPolicyOptions) {
    const config = options.infrastructure;
    const profile = config.profile;
    const base = profile.resourceGroupId;
    const name = "[a-zA-Z0-9_-]+";
    const scoped = (id: string, type: string) =>
      id.startsWith(`${base}/providers/${type}/`) &&
      new RegExp(`^${name}$`).test(
        id.slice(`${base}/providers/${type}/`.length),
      );
    const subnetBase = profile.subnetId.slice(
      0,
      profile.subnetId.lastIndexOf("/") + 1,
    );
    if (
      !validAciPdfProfile(profile) ||
      !/^[a-z0-9]{1,64}$/.test(config.location) ||
      typeof options.runtimeEvidence !== "function" ||
      !scoped(config.workerNsgId, "Microsoft.Network/networkSecurityGroups") ||
      !scoped(config.privateEndpointId, "Microsoft.Network/privateEndpoints") ||
      !config.privateEndpointSubnetId.startsWith(subnetBase) ||
      !new RegExp(`^${name}$`).test(
        config.privateEndpointSubnetId.slice(subnetBase.length),
      ) ||
      config.privateEndpointSubnetId === profile.subnetId ||
      !scoped(config.cleanup.jobId, "Microsoft.App/jobs") ||
      !scoped(
        config.cleanup.identityId,
        "Microsoft.ManagedIdentity/userAssignedIdentities",
      ) ||
      !/^\/subscriptions\/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\/resourceGroups\/[a-zA-Z0-9_-]+\/providers\/Microsoft.App\/managedEnvironments\/[a-zA-Z0-9_-]+$/
        .test(config.cleanup.environmentId) ||
      !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(
        config.cleanup.identityClientId,
      ) ||
      !/^[a-z0-9][a-z0-9./:_-]*@sha256:[a-f0-9]{64}$/.test(config.cleanup.image)
    ) {
      throw new Error(
        "ACI policy verification requires pinned, dedicated infrastructure scopes",
      );
    }
    this.options = { ...options };
    this.infrastructure = structuredClone(config);
    this.request = options.fetch ?? fetch;
    this.storageId =
      `${base}/providers/Microsoft.Storage/storageAccounts/${profile.account}`;
  }

  private async read(
    path: string,
    version: string,
    signal: AbortSignal,
  ): Promise<unknown> {
    const reply = await pdfArmRequest(
      this.options.credential,
      this.request,
      "GET",
      path,
      version,
      signal,
    );
    if (reply.status !== 200) failure();
    return reply.body;
  }

  async verifyPolicy(
    profile: Readonly<AciPdfProfile>,
    signal: AbortSignal,
  ): Promise<AciPdfPolicy> {
    const c = this.infrastructure;
    if (
      !validAciPdfProfile(profile) ||
      !([
        "account",
        "image",
        "subnetId",
        "endpointIp",
        "resourceGroupId",
      ] as const)
        .every((key) => profile[key] === c.profile[key])
    ) failure();
    signal.throwIfAborted();
    const serviceId = `${this.storageId}/blobServices/default`;
    const [subnet, nsg, endpoint, storage, service, job] = await Promise.all([
      this.read(c.profile.subnetId, "2024-05-01", signal),
      this.read(c.workerNsgId, "2024-05-01", signal),
      this.read(c.privateEndpointId, "2024-05-01", signal),
      this.read(this.storageId, "2023-05-01", signal),
      this.read(serviceId, "2023-05-01", signal),
      this.read(c.cleanup.jobId, "2025-01-01", signal),
    ]);
    this.network(subnet, nsg, endpoint);
    const account = properties(storage, this.storageId, c.location);
    if (
      account.allowSharedKeyAccess !== false ||
      account.allowBlobPublicAccess !== false ||
      account.supportsHttpsTrafficOnly !== true ||
      account.minimumTlsVersion !== "TLS1_2" ||
      account.defaultToOAuthAuthentication !== true ||
      (account.immutableStorageWithVersioning != null &&
        object(account.immutableStorageWithVersioning).enabled !== false)
    ) failure();
    const blobs = object(object(service).properties);
    if (
      object(service).id !== serviceId || blobs.isVersioningEnabled !== false
    ) failure();
    for (
      const name of [
        "deleteRetentionPolicy",
        "containerDeleteRetentionPolicy",
        "changeFeed",
        "restorePolicy",
      ]
    ) {
      if (object(blobs[name]).enabled !== false) failure();
    }
    this.cleanup(job);
    signal.throwIfAborted();
    const evidence = await withPdfAbort(
      signal,
      () =>
        this.options.runtimeEvidence(Object.freeze({ ...c.profile }), signal),
    );
    verifyAciPdfPolicy(evidence, c.profile);
    return { ...evidence };
  }

  private network(
    subnetValue: unknown,
    nsgValue: unknown,
    endpointValue: unknown,
  ): void {
    const c = this.infrastructure;
    const subnet = properties(subnetValue, c.profile.subnetId);
    if (
      subnet.defaultOutboundAccess !== false ||
      object(subnet.networkSecurityGroup).id !== c.workerNsgId ||
      subnet.natGateway != null || subnet.routeTable != null ||
      object(only(subnet.delegations).properties).serviceName !==
        "Microsoft.ContainerInstance/containerGroups"
    ) failure();
    empty(subnet.serviceEndpoints);
    empty(subnet.serviceEndpointPolicies);
    const nsg = properties(nsgValue, c.workerNsgId, c.location);
    const rules = array(nsg.securityRules).map((value) =>
      object(object(value).properties)
    );
    const expected = [
      [100, "Outbound", "Allow", "Tcp", c.profile.endpointIp, "443"],
      [100, "Inbound", "Deny", "*", "*", "*"],
      [110, "Outbound", "Deny", "*", "AzurePlatformDNS", "*"],
      [120, "Outbound", "Deny", "*", "AzurePlatformIMDS", "*"],
      [130, "Outbound", "Deny", "*", "*", "*"],
    ];
    if (
      rules.length !== expected.length ||
      expected.some((rule) =>
        !rules.some((actual) =>
          JSON.stringify([
            actual.priority,
            actual.direction,
            actual.access,
            actual.protocol,
            actual.destinationAddressPrefix,
            actual.destinationPortRange,
          ]) === JSON.stringify(rule)
        )
      )
    ) failure();
    for (const rule of rules) {
      if (rule.sourceAddressPrefix !== "*" || rule.sourcePortRange !== "*") {
        failure();
      }
      for (
        const name of [
          "sourceAddressPrefixes",
          "destinationAddressPrefixes",
          "sourcePortRanges",
          "destinationPortRanges",
          "sourceApplicationSecurityGroups",
          "destinationApplicationSecurityGroups",
        ]
      ) empty(rule[name]);
    }
    const endpoint = properties(endpointValue, c.privateEndpointId, c.location);
    if (object(endpoint.subnet).id !== c.privateEndpointSubnetId) failure();
    const ip = object(only(endpoint.ipConfigurations).properties);
    if (
      ip.privateIPAddress !== c.profile.endpointIp ||
      ip.groupId !== "blob" || ip.memberName !== "blob"
    ) failure();
    empty(endpoint.manualPrivateLinkServiceConnections);
    const connection = object(
      only(endpoint.privateLinkServiceConnections).properties,
    );
    if (
      connection.privateLinkServiceId !== this.storageId ||
      object(connection.privateLinkServiceConnectionState).status !== "Approved"
    ) failure();
    equals(connection.groupIds, ["blob"]);
  }

  private cleanup(value: unknown): void {
    const c = this.infrastructure;
    const job = properties(value, c.cleanup.jobId, c.location);
    const identity = object(object(value).identity);
    if (identity.type !== "UserAssigned") failure();
    const assigned = object(identity.userAssignedIdentities);
    equals(Object.keys(assigned), [
      c.cleanup.identityId,
    ]);
    if (
      object(assigned[c.cleanup.identityId]).clientId !==
        c.cleanup.identityClientId
    ) failure();
    const config = object(job.configuration);
    const schedule = object(config.scheduleTriggerConfig);
    if (
      job.environmentId !== c.cleanup.environmentId ||
      config.triggerType !== "Schedule" ||
      schedule.cronExpression !== "* * * * *" ||
      schedule.parallelism !== 1 || schedule.replicaCompletionCount !== 1 ||
      config.replicaTimeout !== 60 || config.replicaRetryLimit !== 0 ||
      config.eventTriggerConfig != null || config.manualTriggerConfig != null
    ) failure();
    const registry = only(config.registries);
    if (
      registry.server !== c.cleanup.image.split("/")[0] ||
      registry.identity !== c.cleanup.identityId ||
      registry.passwordSecretRef != null ||
      registry.username != null
    ) failure();
    empty(config.secrets);
    const template = object(job.template);
    empty(template.initContainers);
    empty(template.volumes);
    const container = only(template.containers);
    if (container.name !== "cleanup" || container.image !== c.cleanup.image) {
      failure();
    }
    equals(container.command, ["deno"]);
    equals(container.args, [
      "run",
      "--cached-only",
      "--frozen",
      "--allow-net",
      "--allow-env",
      "--allow-sys=osRelease",
      "--allow-read=/app,/deno-dir",
      "/app/src/pdf-cleanup-main.ts",
    ]);
    empty(container.volumeMounts);
    empty(container.probes);
    const env = array(container.env).map(object);
    const expected: Record<string, string> = {
      PDF_CLEANUP_IDENTITY_CLIENT_ID: c.cleanup.identityClientId,
      PDF_SCRATCH_ACCOUNT: c.profile.account,
      AZURE_SUBSCRIPTION_ID: c.profile.resourceGroupId.split("/")[2],
      PDF_WORKER_RESOURCE_GROUP: c.profile.resourceGroupId.split("/")[4],
    };
    if (
      env.length !== Object.keys(expected).length ||
      Object.entries(expected).some(([name, value]) =>
        !env.some((entry) =>
          entry.name === name && entry.value === value &&
          entry.secretRef == null
        )
      )
    ) failure();
    // A configured schedule is not evidence that the reaper has run successfully.
  }
}
