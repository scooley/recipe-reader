import { deepStrictEqual, ok, rejects, throws } from "node:assert/strict";
import {
  type AciPdfInfrastructure,
  AzureAciPdfPolicyVerifier,
} from "../src/aci-pdf-policy.ts";
import { AciPdfConverter, type AciPdfPolicy } from "../src/aci-pdf.ts";
import { AzureAciPdfTransport } from "../src/aci-pdf-azure.ts";
import { HttpError } from "../src/errors.ts";
import { PdfBlobHandoff, type PdfScratch } from "../src/pdf-handoff.ts";
import { MemoryStore } from "../src/storage.ts";

const subscription = "11111111-1111-4111-8111-111111111111";
const attemptId = "22222222-2222-4222-8222-222222222222";
const clientId = "33333333-3333-4333-8333-333333333333";
const base = `/subscriptions/${subscription}/resourceGroups/rr-pdf-test`;
const vnet = `${base}/providers/Microsoft.Network/virtualNetworks/workers`;
const infrastructure: AciPdfInfrastructure = {
  profile: {
    account: "scratchtest",
    image: `example.azurecr.io/converter@sha256:${"a".repeat(64)}`,
    resourceGroupId: base,
    subnetId: `${vnet}/subnets/worker`,
    endpointIp: "10.243.1.4",
  },
  location: "eastus",
  workerNsgId:
    `${base}/providers/Microsoft.Network/networkSecurityGroups/worker`,
  privateEndpointId:
    `${base}/providers/Microsoft.Network/privateEndpoints/blob`,
  privateEndpointSubnetId: `${vnet}/subnets/endpoint`,
  cleanup: {
    jobId: `${base}/providers/Microsoft.App/jobs/cleanup`,
    image: `example.azurecr.io/cleanup@sha256:${"b".repeat(64)}`,
    environmentId:
      `${base}/providers/Microsoft.App/managedEnvironments/cleanup`,
    identityId:
      `${base}/providers/Microsoft.ManagedIdentity/userAssignedIdentities/cleanup`,
    identityClientId: clientId,
  },
};
const storageId =
  `${base}/providers/Microsoft.Storage/storageAccounts/scratchtest`;
const signal = () => new AbortController().signal;
type Json = Record<string, unknown>;

function snapshots(): Record<string, Json> {
  const c = infrastructure;
  const resource = (id: string, properties: Json): Json => ({
    id,
    location: c.location,
    properties: { provisioningState: "Succeeded", ...properties },
  });
  const rules = [
    [100, "Outbound", "Allow", "Tcp", c.profile.endpointIp, "443"],
    [100, "Inbound", "Deny", "*", "*", "*"],
    [110, "Outbound", "Deny", "*", "AzurePlatformDNS", "*"],
    [120, "Outbound", "Deny", "*", "AzurePlatformIMDS", "*"],
    [130, "Outbound", "Deny", "*", "*", "*"],
  ].map((
    [
      priority,
      direction,
      access,
      protocol,
      destinationAddressPrefix,
      destinationPortRange,
    ],
  ) => ({
    properties: {
      priority,
      direction,
      access,
      protocol,
      destinationAddressPrefix,
      destinationPortRange,
      sourceAddressPrefix: "*",
      sourcePortRange: "*",
    },
  }));
  return {
    subnet: resource(c.profile.subnetId, {
      defaultOutboundAccess: false,
      networkSecurityGroup: { id: c.workerNsgId },
      delegations: [{
        properties: {
          serviceName: "Microsoft.ContainerInstance/containerGroups",
        },
      }],
    }),
    nsg: resource(c.workerNsgId, { securityRules: rules }),
    endpoint: resource(c.privateEndpointId, {
      subnet: { id: c.privateEndpointSubnetId },
      ipConfigurations: [{
        properties: {
          privateIPAddress: c.profile.endpointIp,
          groupId: "blob",
          memberName: "blob",
        },
      }],
      privateLinkServiceConnections: [{
        properties: {
          privateLinkServiceId: storageId,
          groupIds: ["blob"],
          privateLinkServiceConnectionState: { status: "Approved" },
        },
      }],
    }),
    storage: resource(storageId, {
      allowSharedKeyAccess: false,
      allowBlobPublicAccess: false,
      supportsHttpsTrafficOnly: true,
      minimumTlsVersion: "TLS1_2",
      defaultToOAuthAuthentication: true,
    }),
    service: resource(`${storageId}/blobServices/default`, {
      isVersioningEnabled: false,
      deleteRetentionPolicy: { enabled: false },
      containerDeleteRetentionPolicy: { enabled: false },
      changeFeed: { enabled: false },
      restorePolicy: { enabled: false },
    }),
    job: {
      ...resource(c.cleanup.jobId, {
        environmentId: c.cleanup.environmentId,
        configuration: {
          triggerType: "Schedule",
          replicaTimeout: 60,
          replicaRetryLimit: 0,
          scheduleTriggerConfig: {
            cronExpression: "* * * * *",
            parallelism: 1,
            replicaCompletionCount: 1,
          },
          registries: [{
            server: "example.azurecr.io",
            identity: c.cleanup.identityId,
          }],
        },
        template: {
          containers: [{
            name: "cleanup",
            image: c.cleanup.image,
            command: ["deno"],
            args: [
              "run",
              "--cached-only",
              "--frozen",
              "--allow-net",
              "--allow-env",
              "--allow-sys=osRelease",
              "--allow-read=/app,/deno-dir",
              "/app/src/pdf-cleanup-main.ts",
            ],
            env: [
              { name: "PDF_CLEANUP_IDENTITY_CLIENT_ID", value: clientId },
              { name: "PDF_SCRATCH_ACCOUNT", value: "scratchtest" },
              { name: "AZURE_SUBSCRIPTION_ID", value: subscription },
              { name: "PDF_WORKER_RESOURCE_GROUP", value: "rr-pdf-test" },
            ],
          }],
        },
      }),
      identity: {
        type: "UserAssigned",
        userAssignedIdentities: {
          [c.cleanup.identityId]: { clientId },
        },
      },
    },
  };
}

function setup() {
  const state = snapshots();
  const paths: Record<string, [string, string]> = {
    subnet: [infrastructure.profile.subnetId, "2024-05-01"],
    nsg: [infrastructure.workerNsgId, "2024-05-01"],
    endpoint: [infrastructure.privateEndpointId, "2024-05-01"],
    storage: [storageId, "2023-05-01"],
    service: [`${storageId}/blobServices/default`, "2023-05-01"],
    job: [infrastructure.cleanup.jobId, "2025-01-01"],
  };
  const calls: string[] = [];
  let evidenceCalls = 0;
  const evidence: AciPdfPolicy = {
    ...infrastructure.profile,
    noInternet: true,
    noUnrelatedPrivateTraffic: true,
    platformDnsBlocked: true,
    metadataBlocked: true,
    tlsVerified: true,
    imageRunsAsNonRoot: true,
    independentCleanupEnabled: true,
  };
  const options = {
    infrastructure: structuredClone(infrastructure),
    credential: {
      getToken: (scope: string | string[]) => {
        deepStrictEqual(scope, "https://management.azure.com/.default");
        return Promise.resolve({
          token: "synthetic-token",
          expiresOnTimestamp: Date.now() + 60_000,
        });
      },
    },
    runtimeEvidence: (
      profile: Readonly<typeof infrastructure.profile>,
      parent: AbortSignal,
    ) => {
      deepStrictEqual(profile, infrastructure.profile);
      parent.throwIfAborted();
      evidenceCalls++;
      return Promise.resolve(evidence);
    },
    fetch: ((input, init) => {
      const url = new URL(String(input));
      const found = Object.entries(paths).find(([, [path]]) =>
        path === url.pathname
      );
      ok(found, "Unexpected ARM path");
      const [name, [, version]] = found;
      deepStrictEqual(url.origin, "https://management.azure.com");
      deepStrictEqual(url.search, `?api-version=${version}`);
      deepStrictEqual(init?.method, "GET");
      deepStrictEqual(init.redirect, "error");
      deepStrictEqual(init.body, undefined);
      deepStrictEqual(
        new Headers(init.headers).get("authorization"),
        "Bearer synthetic-token",
      );
      calls.push(name);
      return Promise.resolve(Response.json(state[name]));
    }) satisfies typeof fetch,
  };
  const verifier = new AzureAciPdfPolicyVerifier(options);
  return {
    state,
    calls,
    evidence,
    options,
    verifier,
    get evidenceCalls() {
      return evidenceCalls;
    },
  };
}

function set(state: Record<string, Json>, path: string, value: unknown): void {
  const parts = path.split(".");
  let target: unknown = state;
  for (const part of parts.slice(0, -1)) {
    ok(target !== null && typeof target === "object");
    target = Reflect.get(target, part);
  }
  ok(target !== null && typeof target === "object");
  Reflect.set(target, parts[parts.length - 1], value);
}

async function policyError(action: Promise<unknown>) {
  await rejects(
    action,
    (error: unknown) =>
      error instanceof HttpError && error.code === "aci_pdf_policy",
  );
}

Deno.test("isolation preflight reads only pinned infrastructure and preserves independently supplied runtime evidence", async () => {
  const test = setup();
  const observed = await test.verifier.verifyPolicy(
    infrastructure.profile,
    signal(),
  );
  deepStrictEqual(test.calls.sort(), [
    "endpoint",
    "job",
    "nsg",
    "service",
    "storage",
    "subnet",
  ]);
  deepStrictEqual(observed, test.evidence);
  deepStrictEqual(test.evidenceCalls, 1);
  test.evidence.noInternet = false;
  deepStrictEqual(observed.noInternet, true);
  await policyError(
    test.verifier.verifyPolicy(infrastructure.profile, signal()),
  );
  deepStrictEqual(test.calls.length, 12);
});

Deno.test("network drift rejects default egress, alternate scope, missing denials and broadened private Blob access", async () => {
  const cases: [string, unknown][] = [
    ["subnet.properties.defaultOutboundAccess", true],
    ["subnet.properties.defaultOutboundAccess", undefined],
    ["subnet.properties.natGateway", { id: "unexpected" }],
    ["subnet.properties.routeTable", { id: "unexpected" }],
    [
      "subnet.properties.networkSecurityGroup.id",
      `${base}/providers/Microsoft.Network/networkSecurityGroups/other`,
    ],
    ["subnet.properties.delegations", []],
    ["subnet.properties.serviceEndpoints", [{ service: "Microsoft.Storage" }]],
    ["subnet.properties.serviceEndpointPolicies", [{ id: "unexpected" }]],
    [
      "nsg.properties.securityRules.0.properties.destinationAddressPrefix",
      "10.0.0.0/8",
    ],
    ["nsg.properties.securityRules.0.properties.destinationPortRange", "*"],
    ["nsg.properties.securityRules.0.properties.destinationAddressPrefixes", [
      "*",
    ]],
    ["nsg.properties.securityRules.2.properties.destinationAddressPrefix", "*"],
    ["nsg.properties.securityRules.3.properties.access", "Allow"],
    ["nsg.properties.securityRules.4.properties.priority", 65500],
    ["nsg.properties.securityRules.5", { properties: { access: "Allow" } }],
    [
      "endpoint.properties.ipConfigurations.0.properties.privateIPAddress",
      "10.243.1.5",
    ],
    [
      "endpoint.properties.privateLinkServiceConnections.0.properties.privateLinkServiceId",
      `${storageId}other`,
    ],
    [
      "endpoint.properties.privateLinkServiceConnections.0.properties.privateLinkServiceConnectionState.status",
      "Pending",
    ],
    ["endpoint.properties.manualPrivateLinkServiceConnections", [{
      id: "unexpected",
    }]],
    ["endpoint.properties.subnet.id", infrastructure.profile.subnetId],
    ["endpoint.properties.ipConfigurations", []],
    ["subnet.properties.provisioningState", "Updating"],
  ];
  for (const [path, value] of cases) {
    const test = setup();
    set(test.state, path, value);
    await policyError(
      test.verifier.verifyPolicy(infrastructure.profile, signal()),
    );
    deepStrictEqual(test.evidenceCalls, 0, path);
  }
});

Deno.test("scratch preflight rejects shared keys, public blobs, weak TLS and retained source copies", async () => {
  for (
    const [path, value] of [
      ["storage.properties.allowSharedKeyAccess", true],
      ["storage.properties.allowBlobPublicAccess", true],
      ["storage.properties.supportsHttpsTrafficOnly", false],
      ["storage.properties.minimumTlsVersion", "TLS1_0"],
      ["storage.properties.immutableStorageWithVersioning", { enabled: true }],
      ["service.properties.isVersioningEnabled", true],
      ["service.properties.deleteRetentionPolicy.enabled", true],
      ["service.properties.containerDeleteRetentionPolicy.enabled", true],
      ["service.properties.changeFeed.enabled", true],
      ["service.properties.restorePolicy.enabled", true],
      ["storage.id", `${storageId}other`],
    ] satisfies [string, unknown][]
  ) {
    const test = setup();
    set(test.state, path, value);
    await policyError(
      test.verifier.verifyPolicy(infrastructure.profile, signal()),
    );
    deepStrictEqual(test.evidenceCalls, 0);
  }
});

Deno.test("manual or altered cleanup jobs cannot pass the independent scheduled cleanup configuration gate", async () => {
  for (
    const [path, value] of [
      ["job.properties.configuration.triggerType", "Manual"],
      [
        "job.properties.configuration.scheduleTriggerConfig.cronExpression",
        "0 * * * *",
      ],
      ["job.properties.configuration.replicaRetryLimit", 3],
      ["job.properties.configuration.replicaTimeout", 600],
      [
        "job.properties.environmentId",
        `${base}/providers/Microsoft.App/managedEnvironments/other`,
      ],
      ["job.identity.type", "SystemAssigned, UserAssigned"],
      ["job.identity.userAssignedIdentities", {
        [infrastructure.cleanup.identityId]: { clientId: attemptId },
      }],
      [
        "job.properties.template.containers.0.image",
        "example.azurecr.io/cleanup:latest",
      ],
      ["job.properties.template.containers.0.args", [
        "run",
        "--allow-all",
        "unexpected.ts",
      ]],
      ["job.properties.template.containers.0.env.1.value", "otheraccount"],
      ["job.properties.template.containers.0.env.1.secretRef", "unexpected"],
      ["job.properties.template.containers.1", { name: "extra" }],
      ["job.properties.configuration.registries.0.identity", "system"],
      ["job.properties.configuration.secrets", [{
        name: "unexpected",
        value: "secret",
      }]],
    ] satisfies [string, unknown][]
  ) {
    const test = setup();
    set(test.state, path, value);
    await policyError(
      test.verifier.verifyPolicy(infrastructure.profile, signal()),
    );
    deepStrictEqual(test.evidenceCalls, 0);
  }
});

Deno.test("valid configuration cannot invent affirmative runtime isolation, TLS or successful cleanup evidence", async () => {
  for (
    const flag of [
      "noInternet",
      "noUnrelatedPrivateTraffic",
      "platformDnsBlocked",
      "metadataBlocked",
      "tlsVerified",
      "imageRunsAsNonRoot",
      "independentCleanupEnabled",
    ] as const
  ) {
    const test = setup();
    test.evidence[flag] = false;
    await policyError(
      test.verifier.verifyPolicy(infrastructure.profile, signal()),
    );
    deepStrictEqual(test.evidenceCalls, 1);
  }
  const wrongImage = setup();
  wrongImage.evidence.image = `example.azurecr.io/converter@sha256:${
    "c".repeat(64)
  }`;
  await policyError(
    wrongImage.verifier.verifyPolicy(infrastructure.profile, signal()),
  );
  const rejected = setup();
  const verifier = new AzureAciPdfPolicyVerifier({
    ...rejected.options,
    runtimeEvidence: () =>
      Promise.reject(
        new HttpError(503, "aci_pdf_policy", "Runtime observation unavailable"),
      ),
  });
  await policyError(verifier.verifyPolicy(infrastructure.profile, signal()));
});

Deno.test("unreadable or invalid infrastructure fails without invoking the runtime observer", async () => {
  for (
    const response of [
      new Response(null, { status: 404 }),
      new Response(null, { status: 403 }),
      Response.json(null),
      Response.json({ error: "untrusted diagnostic" }),
    ]
  ) {
    const test = setup();
    const verifier = new AzureAciPdfPolicyVerifier({
      ...test.options,
      fetch: () => Promise.resolve(response.clone()),
    });
    await policyError(verifier.verifyPolicy(infrastructure.profile, signal()));
    deepStrictEqual(test.evidenceCalls, 0);
  }
});

Deno.test("preflight freezes configured targets and rejects changed or unsafe scopes before authorization", async () => {
  const test = setup();
  test.options.infrastructure.workerNsgId =
    `${base}/providers/Microsoft.Network/networkSecurityGroups/other`;
  await test.verifier.verifyPolicy(infrastructure.profile, signal());
  await policyError(
    test.verifier.verifyPolicy({
      ...infrastructure.profile,
      account: "otherscratch",
    }, signal()),
  );
  deepStrictEqual(test.calls.length, 6);
  for (
    const changes of [
      { workerNsgId: `${infrastructure.workerNsgId}?secret=unsafe` },
      { privateEndpointSubnetId: infrastructure.profile.subnetId },
      { privateEndpointId: "https://evil.invalid/resource" },
      {
        cleanup: {
          ...infrastructure.cleanup,
          image: "example.azurecr.io/cleanup:latest",
        },
      },
    ]
  ) {
    throws(() =>
      new AzureAciPdfPolicyVerifier({
        ...test.options,
        infrastructure: { ...infrastructure, ...changes },
      })
    );
  }
  throws(() =>
    Reflect.construct(AzureAciPdfPolicyVerifier, [{
      ...test.options,
      runtimeEvidence: undefined,
    }])
  );
});

Deno.test("cancelled preflight cannot invoke runtime evidence or continue after a late credential response", async () => {
  const test = setup();
  const parent = new AbortController();
  const releases: (() => void)[] = [];
  const verifier = new AzureAciPdfPolicyVerifier({
    ...test.options,
    credential: {
      getToken: () =>
        new Promise((resolve) => {
          releases.push(() =>
            resolve({
              token: "synthetic",
              expiresOnTimestamp: Date.now() + 60_000,
            })
          );
        }),
    },
  });
  const waiting = verifier.verifyPolicy(infrastructure.profile, parent.signal);
  parent.abort(new Error("cancelled preflight"));
  await rejects(waiting, /cancelled preflight/);
  for (const release of releases) release();
  await Promise.resolve();
  deepStrictEqual(test.calls, []);
  deepStrictEqual(test.evidenceCalls, 0);
});

Deno.test("runtime evidence cannot finish policy verification after caller cancellation", async () => {
  const test = setup();
  const parent = new AbortController();
  let release!: () => void;
  const verifier = new AzureAciPdfPolicyVerifier({
    ...test.options,
    runtimeEvidence: () =>
      new Promise<AciPdfPolicy>((resolve) => {
        release = () => resolve(test.evidence);
        parent.abort(new Error("cancelled runtime evidence"));
      }),
  });
  const waiting = verifier.verifyPolicy(infrastructure.profile, parent.signal);
  await rejects(waiting, /cancelled runtime evidence/);
  release();
  await Promise.resolve();
  deepStrictEqual(test.calls.length, 6);
});

Deno.test("infrastructure drift blocks the integrated converter before any PDF write, SAS minting or worker create", async () => {
  const test = setup();
  set(test.state, "subnet.properties.defaultOutboundAccess", true);
  const credential = test.options.credential;
  const transport = new AzureAciPdfTransport({
    credential,
    profile: infrastructure.profile,
    location: "eastus",
    verifyPolicy: (...args) => test.verifier.verifyPolicy(...args),
    fetch: () => {
      throw new Error("Worker ARM requests must not occur");
    },
  });
  const forbidden = (): never => {
    throw new Error("Scratch I/O must not occur");
  };
  const scratch: PdfScratch = {
    create: forbidden,
    upload: forbidden,
    delegationKey: forbidden,
    result: forbidden,
    deleteContainer: forbidden,
    absent: forbidden,
  };
  const store = new MemoryStore();
  const converter = new AciPdfConverter(
    store,
    new PdfBlobHandoff(
      scratch,
      "scratchtest",
      infrastructure.profile.endpointIp,
    ),
    transport,
    infrastructure.profile,
  );
  await policyError(converter.convert(
    attemptId,
    new TextEncoder().encode("%PDF-1.7\nSynthetic"),
    signal(),
    Date.now() + 105_000,
  ));
  deepStrictEqual(test.evidenceCalls, 0);
  deepStrictEqual((await converter.receipt(attemptId))?.phase, "cleaned");
  deepStrictEqual(
    await store.get("state/preparation/aci-admission.json"),
    null,
  );
});
