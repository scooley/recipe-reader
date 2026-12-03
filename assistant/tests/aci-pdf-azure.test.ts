import { deepStrictEqual, ok, rejects, throws } from "node:assert/strict";
import {
  type AciPdfPolicy,
  type AciPdfProfile,
  type AciPdfReceipt,
  type AciPdfTransport,
} from "../src/aci-pdf.ts";
import { AzureAciPdfTransport } from "../src/aci-pdf-azure.ts";
import { HttpError } from "../src/errors.ts";
import { PdfBlobGrant } from "../src/pdf-handoff.ts";

const subscription = "11111111-1111-4111-8111-111111111111";
const attemptId = "22222222-2222-4222-8222-222222222222";
const otherId = "33333333-3333-4333-8333-333333333333";
const now = Date.parse("2026-12-03T20:00:00.000Z");
const expiresAt = new Date(now + 55_000).toISOString();
const profile: AciPdfProfile = {
  account: "scratchtest",
  image: `example.azurecr.io/converter@sha256:${"a".repeat(64)}`,
  resourceGroupId: `/subscriptions/${subscription}/resourceGroups/rr-pdf-test`,
  subnetId:
    `/subscriptions/${subscription}/resourceGroups/rr-pdf-test/providers/Microsoft.Network/virtualNetworks/workers/subnets/pdf`,
  endpointIp: "10.243.1.4",
};
const groupId =
  `${profile.resourceGroupId}/providers/Microsoft.ContainerInstance/containerGroups/rrpdf-${attemptId}`;
const operationPath =
  `/subscriptions/${subscription}/providers/Microsoft.ContainerInstance/locations/eastus/operations/create-test`;
const deletePath = operationPath.replace("create-test", "delete-test");
const operation = `arm-async:${operationPath}`;
const deletedOperation = `arm-location:${deletePath}`;
const origin = "https://management.azure.com";
const signal = () => new AbortController().signal;
const secret = "synthetic-secret-never-returned";
const request: Parameters<AciPdfTransport["create"]>[0] = {
  groupId,
  attemptId,
  profile,
  expiresAt,
  cpuCores: 1,
  memoryMiB: 2048,
  restartPolicy: "Never",
  grant: new PdfBlobGrant(expiresAt, JSON.stringify({ synthetic: secret })),
};

function group() {
  return {
    id: groupId,
    location: "eastus",
    tags: { rrpdf: "1", attemptid: attemptId, expiresat: expiresAt },
    properties: {
      osType: "Linux",
      restartPolicy: "Never",
      provisioningState: "Succeeded",
      subnetIds: [{ id: profile.subnetId }],
      containers: [{
        name: "converter",
        properties: {
          image: profile.image,
          environmentVariables: [{ name: "PDF_BLOB_CONFIG" }],
          resources: { requests: { cpu: 1, memoryInGB: 2 } },
          instanceView: { currentState: { state: "Terminated", exitCode: 0 } },
        },
      }],
    },
  };
}

function receipt(changes: Partial<AciPdfReceipt> = {}): AciPdfReceipt {
  return {
    schema: 1,
    attemptId,
    profile,
    source: { sha256: "b".repeat(64), size: 15 },
    startedAt: new Date(now).toISOString(),
    workDeadline: expiresAt,
    cleanupDeadline: new Date(now + 95_000).toISOString(),
    deadline: new Date(now + 105_000).toISOString(),
    phase: "cleanup",
    blob: null,
    blobRetiringAt: null,
    creationStarted: true,
    creationOperation: operation,
    deletionStarted: false,
    deletionOperation: null,
    outcome: "unknown",
    ...changes,
  };
}

function json(body: unknown, status = 200, headers?: HeadersInit): Response {
  return new Response(body == null ? null : JSON.stringify(body), {
    status,
    headers,
  });
}

function setup() {
  const steps: {
    method: string;
    path: string;
    reply: Response | (() => Response | Promise<Response>);
  }[] = [];
  const requests: { method: string; url: string; body: unknown }[] = [];
  const policies: AciPdfProfile[] = [];
  const delays: number[] = [];
  let tokenCalls = 0;
  const options = {
    profile,
    location: "eastus",
    credential: {
      getToken: (scope: string | string[]) => {
        deepStrictEqual(scope, `${origin}/.default`);
        tokenCalls++;
        return Promise.resolve({
          token: "synthetic-arm-token",
          expiresOnTimestamp: now + 60_000,
        });
      },
    },
    now: () => now,
    pause: (ms: number, parent: AbortSignal) => {
      parent.throwIfAborted();
      delays.push(ms);
      return Promise.resolve();
    },
    verifyPolicy: (input: Readonly<AciPdfProfile>): Promise<AciPdfPolicy> => {
      policies.push({ ...input });
      // These observations are test evidence, never production defaults.
      return Promise.resolve({
        ...input,
        noInternet: true,
        noUnrelatedPrivateTraffic: true,
        platformDnsBlocked: true,
        metadataBlocked: true,
        tlsVerified: true,
        imageRunsAsNonRoot: true,
        independentCleanupEnabled: true,
      });
    },
    fetch: ((input, init) => {
      const step = steps.shift();
      ok(step, "Unexpected ARM request");
      const url = new URL(String(input));
      deepStrictEqual(url.origin, origin);
      deepStrictEqual(url.pathname, step.path);
      deepStrictEqual(url.search, "?api-version=2025-09-01");
      deepStrictEqual(init?.method, step.method);
      deepStrictEqual(init.redirect, "error");
      deepStrictEqual(
        new Headers(init.headers).get("authorization"),
        "Bearer synthetic-arm-token",
      );
      requests.push({
        method: step.method,
        url: url.href,
        body: init.body ? JSON.parse(String(init.body)) : null,
      });
      return Promise.resolve(
        typeof step.reply === "function" ? step.reply() : step.reply,
      );
    }) satisfies typeof fetch,
  };
  const transport = new AzureAciPdfTransport(options);
  return {
    transport,
    steps,
    requests,
    delays,
    policies,
    options,
    get tokenCalls() {
      return tokenCalls;
    },
    add(
      method: string,
      path: string,
      reply: Response | (() => Response | Promise<Response>),
    ) {
      steps.push({ method, path, reply });
    },
  };
}

async function code(action: Promise<unknown>, expected: string) {
  await rejects(
    action,
    (error: unknown) =>
      error instanceof HttpError && error.code === expected &&
      !error.message.includes(secret),
  );
}

Deno.test("ARM create records a scoped operation before polling and sends the Blob grant only as secureValue", async () => {
  const test = setup();
  await test.transport.verifyPolicy(profile, signal());
  deepStrictEqual(test.policies, [profile]);
  deepStrictEqual(test.tokenCalls, 0);
  test.add("GET", groupId, json(null, 404));
  test.add(
    "PUT",
    groupId,
    json(group(), 201, {
      "Azure-AsyncOperation":
        `${origin}${operationPath}?api-version=2025-09-01`,
      "retry-after": "2",
    }),
  );
  const records: string[] = [];
  test.add("GET", operationPath, () => {
    deepStrictEqual(records, [operation]);
    return json({ status: "Running" }, 200, { "retry-after": "3" });
  });
  test.add("GET", operationPath, json({ status: "Succeeded" }));
  await test.transport.create(request, (id) => {
    records.push(id);
    return Promise.resolve();
  }, signal());
  deepStrictEqual(test.delays, [2000, 3000]);
  deepStrictEqual(test.requests[1].body, {
    location: "eastus",
    tags: { rrpdf: "1", attemptid: attemptId, expiresat: expiresAt },
    properties: {
      osType: "Linux",
      restartPolicy: "Never",
      subnetIds: [{ id: profile.subnetId }],
      containers: [{
        name: "converter",
        properties: {
          image: profile.image,
          command: ["python", "-I", "-B", "/app/blob_worker.py"],
          environmentVariables: [{
            name: "PDF_BLOB_CONFIG",
            secureValue: request.grant.toSecureJson(),
          }],
          resources: { requests: { cpu: 1, memoryInGB: 2 } },
        },
      }],
    },
  });
  ok(records.every((id) => !id.includes(secret) && !id.includes("?")));
  deepStrictEqual(test.steps, []);
});

Deno.test("ARM synchronous completion is recorded but accepted or missing state cannot masquerade as settled creation", async () => {
  const test = setup();
  test.add("GET", groupId, json(null, 404));
  test.add("PUT", groupId, json(group(), 201));
  const records: string[] = [];
  await test.transport.create(request, (id) => {
    records.push(id);
    return Promise.resolve();
  }, signal());
  deepStrictEqual(records, ["aci-create-complete"]);
  test.add("GET", groupId, json(null, 404));
  deepStrictEqual(
    await test.transport.reconcile(
      receipt({
        creationOperation: records[0],
      }),
      signal(),
    ),
    {
      groupId,
      attemptId,
      absent: true,
      creationSettled: true,
      deletionSettled: true,
    },
  );
  for (const state of ["Creating", undefined]) {
    const pending = setup();
    const value = {
      ...group(),
      properties: { ...group().properties, provisioningState: state },
    };
    pending.add("GET", groupId, json(null, 404));
    pending.add("PUT", groupId, json(value, 201));
    await rejects(
      pending.transport.create(request, () => {
        throw new Error("Unsettled state must not be recorded as complete");
      }, signal()),
      HttpError,
    );
  }
});

Deno.test("ARM creation refuses observed existing resources, changed scope and expired grants without a PUT", async () => {
  const existing = setup();
  existing.add("GET", groupId, json(group()));
  await code(
    existing.transport.create(request, () => Promise.resolve(), signal()),
    "aci_pdf_state",
  );
  deepStrictEqual(existing.requests.map((item) => item.method), ["GET"]);
  for (
    const changes of [
      { profile: { ...profile, account: "otherscratch" } },
      { groupId: `${groupId}/restart` },
      { attemptId: otherId },
      { expiresAt: new Date(now - 1000).toISOString() },
    ]
  ) {
    const test = setup();
    await code(
      test.transport.create(
        { ...request, ...changes },
        () => Promise.resolve(),
        signal(),
      ),
      "aci_pdf_state",
    );
    deepStrictEqual(test.tokenCalls, 0);
  }
});

Deno.test("ARM resource inspection validates the one-shot worker and polls termination without requesting logs or exec", async () => {
  const test = setup();
  test.add("GET", groupId, json(group()));
  const observed = await test.transport.inspect(groupId, signal());
  deepStrictEqual(observed, {
    groupId,
    attemptId,
    image: profile.image,
    subnetId: profile.subnetId,
    cpuCores: 1,
    memoryMiB: 2048,
    restartPolicy: "Never",
    identities: [],
    ports: [],
    volumes: [],
    publicIp: null,
    diagnosticsEnabled: false,
    environmentNames: ["PDF_BLOB_CONFIG"],
  });
  const running = group();
  running.properties.containers[0].properties.instanceView.currentState.state =
    "Running";
  test.add("GET", groupId, json(running));
  test.add("GET", groupId, json(group()));
  deepStrictEqual(await test.transport.waitForExit(groupId, signal()), {
    exitCode: 0,
  });
  deepStrictEqual(test.delays, [1000]);
});

Deno.test("ARM runtime mismatches fail inspection rather than disappear during projection", async () => {
  const original = group();
  const p = original.properties;
  const worker = p.containers[0].properties;
  const variants = [
    { ...original, identity: { type: "SystemAssigned" } },
    { ...original, tags: { ...original.tags, attemptid: otherId } },
    {
      ...original,
      properties: { ...p, ipAddress: { type: "Public", ip: "1.2.3.4" } },
    },
    { ...original, properties: { ...p, volumes: [{ name: "source" }] } },
    { ...original, properties: { ...p, diagnostics: { logAnalytics: {} } } },
    { ...original, properties: { ...p, initContainers: [{ name: "extra" }] } },
    {
      ...original,
      properties: { ...p, imageRegistryCredentials: [{ identity: "system" }] },
    },
    { ...original, properties: { ...p, subnetIds: [] } },
    ...[
      { command: ["sh", "-c", "anything"] },
      { ports: [{ port: 80 }] },
      { securityContext: { privileged: true } },
      { environmentVariables: [{ name: "PDF_BLOB_CONFIG", value: secret }] },
      { resources: { requests: { cpu: 8, memoryInGB: 2 } } },
      { image: "example.azurecr.io/converter:latest" },
    ].map((change) => ({
      ...original,
      properties: {
        ...p,
        containers: [{
          name: "converter",
          properties: { ...worker, ...change },
        }],
      },
    })),
  ];
  for (const variant of variants) {
    const test = setup();
    test.add("GET", groupId, json(variant));
    await rejects(test.transport.inspect(groupId, signal()), HttpError);
    deepStrictEqual(test.requests.length, 1);
  }
});

Deno.test("untrusted polling URLs never receive ARM authorization or enter durable operation callbacks", async () => {
  for (
    const header of [
      `https://evil.invalid${operationPath}`,
      `http://management.azure.com${operationPath}`,
      `https://user:password@management.azure.com${operationPath}`,
      `${origin}${operationPath}?sig=${secret}`,
      `${origin}${operationPath}?api-version=2025-09-01&api-version=2025-09-01`,
      `${origin}${operationPath}#fragment`,
      `${origin}${operationPath.replace(subscription, otherId)}`,
      `${origin}${operationPath.replace("eastus", "westus")}`,
      `${origin}${groupId}/restart`,
    ]
  ) {
    const test = setup();
    test.add("GET", groupId, json(null, 404));
    test.add(
      "PUT",
      groupId,
      json(group(), 201, { "azure-asyncoperation": header }),
    );
    await code(
      test.transport.create(request, () => {
        throw new Error("Unsafe operation must not be recorded");
      }, signal()),
      "aci_pdf_state",
    );
    deepStrictEqual(test.requests.length, 2);
  }
});

Deno.test("lost create responses and operation 404s cannot turn resource absence into settled cleanup", async () => {
  const test = setup();
  test.add("GET", groupId, json(null, 404));
  test.add("PUT", groupId, () => {
    throw new Error(secret);
  });
  await code(
    test.transport.create(request, () => Promise.resolve(), signal()),
    "aci_pdf_transport",
  );
  test.add("GET", groupId, json(null, 404));
  deepStrictEqual(
    await test.transport.reconcile(
      receipt({ creationOperation: null }),
      signal(),
    ),
    {
      groupId,
      attemptId,
      absent: true,
      creationSettled: false,
      deletionSettled: true,
    },
  );
  test.add("GET", operationPath, json(null, 404));
  await code(
    test.transport.reconcile(receipt(), signal()),
    "aci_pdf_transport",
  );
  deepStrictEqual(
    test.requests.filter((item) => item.method === "PUT").length,
    1,
  );
});

Deno.test("ARM deletion validates ownership, records its operation and requires both settlement and resource absence", async () => {
  const test = setup();
  test.add("GET", groupId, json(group()));
  test.add(
    "DELETE",
    groupId,
    json(null, 202, {
      location: `${origin}${deletePath}?api-version=2025-09-01`,
    }),
  );
  const records: string[] = [];
  test.add("GET", deletePath, () => {
    deepStrictEqual(records, [deletedOperation]);
    return json(null, 204);
  });
  await test.transport.delete(groupId, attemptId, (id) => {
    records.push(id);
    return Promise.resolve();
  }, signal());
  test.add("GET", groupId, json(null, 404));
  deepStrictEqual(
    await test.transport.reconcile(
      receipt({
        creationOperation: "aci-create-complete",
        deletionStarted: true,
        deletionOperation: "aci-delete-complete",
      }),
      signal(),
    ),
    {
      groupId,
      attemptId,
      absent: true,
      creationSettled: true,
      deletionSettled: true,
    },
  );
  const unowned = setup();
  unowned.add(
    "GET",
    groupId,
    json({ ...group(), tags: { ...group().tags, attemptid: otherId } }),
  );
  await code(
    unowned.transport.delete(
      groupId,
      attemptId,
      () => Promise.resolve(),
      signal(),
    ),
    "aci_pdf_state",
  );
  deepStrictEqual(unowned.requests.map((item) => item.method), ["GET"]);
});

Deno.test("absent or lost DELETE responses do not invent deletion completion", async () => {
  for (const lost of [false, true]) {
    const test = setup();
    test.add("GET", groupId, lost ? json(group()) : json(null, 404));
    if (lost) {
      test.add("DELETE", groupId, () => {
        throw new Error(secret);
      });
    }
    const records: string[] = [];
    const action = test.transport.delete(groupId, attemptId, (id) => {
      records.push(id);
      return Promise.resolve();
    }, signal());
    if (lost) await code(action, "aci_pdf_transport");
    else await action;
    deepStrictEqual(records, []);
    test.add("GET", groupId, json(null, 404));
    deepStrictEqual(
      (await test.transport.reconcile(
        receipt({
          creationOperation: "aci-create-complete",
          deletionStarted: true,
          deletionOperation: null,
        }),
        signal(),
      )).deletionSettled,
      false,
    );
  }
});

Deno.test("Location completion accepts an empty final 200 but does not ignore contradictory deletion state or overflow Retry-After", async () => {
  const completed = setup();
  completed.add("GET", groupId, json(group()));
  completed.add(
    "DELETE",
    groupId,
    json(null, 202, {
      location: `${origin}${deletePath}`,
    }),
  );
  completed.add("GET", deletePath, json(null));
  await completed.transport.delete(
    groupId,
    attemptId,
    () => Promise.resolve(),
    signal(),
  );

  const unsettled = setup();
  unsettled.add("GET", groupId, json(group()));
  unsettled.add(
    "DELETE",
    groupId,
    json({
      ...group(),
      properties: { ...group().properties, provisioningState: "Deleting" },
    }),
  );
  await code(
    unsettled.transport.delete(groupId, attemptId, () => {
      throw new Error("Unsettled deletion must not be recorded as completed");
    }, signal()),
    "aci_pdf_transport",
  );

  const overflow = setup();
  overflow.add("GET", groupId, json(null, 404));
  overflow.add(
    "PUT",
    groupId,
    json(group(), 201, {
      "azure-asyncoperation": `${origin}${operationPath}`,
      "retry-after": "Mon, 01 Jan 2080 00:00:00 GMT",
    }),
  );
  const records: string[] = [];
  await code(
    overflow.transport.create(request, (id) => {
      records.push(id);
      return Promise.resolve();
    }, signal()),
    "aci_pdf_transport",
  );
  deepStrictEqual(records, [operation]);
  deepStrictEqual(overflow.delays, []);
});

Deno.test("failed operations remain failures while their terminal status permits owned cleanup reconciliation", async () => {
  const test = setup();
  test.add("GET", groupId, json(null, 404));
  test.add(
    "PUT",
    groupId,
    json(group(), 201, { "azure-asyncoperation": `${origin}${operationPath}` }),
  );
  test.add(
    "GET",
    operationPath,
    json({ status: "Failed", error: { message: secret } }),
  );
  await code(
    test.transport.create(request, () => Promise.resolve(), signal()),
    "aci_pdf_transport",
  );
  test.add("GET", operationPath, json({ status: "Failed" }));
  test.add("GET", groupId, json(group()));
  const observed = await test.transport.reconcile(receipt(), signal());
  deepStrictEqual([observed.creationSettled, observed.absent], [true, false]);
});

Deno.test("cancellation during token acquisition or operation recording cannot start later ARM work", async () => {
  const test = setup();
  const parent = new AbortController();
  let release!: () => void;
  test.options.credential.getToken = () =>
    new Promise((resolve) => {
      release = () =>
        resolve({ token: secret, expiresOnTimestamp: now + 60_000 });
    });
  const waiting = new AzureAciPdfTransport(test.options).inspect(
    groupId,
    parent.signal,
  );
  parent.abort(new Error("cancelled"));
  await rejects(waiting, /cancelled/);
  release();
  await Promise.resolve();
  deepStrictEqual(test.requests, []);

  const recording = setup();
  const cancelled = new AbortController();
  recording.add("GET", groupId, json(null, 404));
  recording.add(
    "PUT",
    groupId,
    json(group(), 201, { "azure-asyncoperation": `${origin}${operationPath}` }),
  );
  await rejects(
    recording.transport.create(request, () => {
      cancelled.abort(new Error("cancelled after recording"));
      return Promise.resolve();
    }, cancelled.signal),
    /cancelled after recording/,
  );
  deepStrictEqual(recording.requests.length, 2);
});

Deno.test("oversized or malformed ARM bodies are bounded, cancelled and never surfaced as diagnostic content", async () => {
  for (
    const response of [
      new Response(`{"secret":"${secret}"`),
      new Response(new Uint8Array(256 * 1024 + 1)),
      json({ error: { message: secret } }, 403),
    ]
  ) {
    const test = setup();
    test.add("GET", groupId, response);
    await code(test.transport.inspect(groupId, signal()), "aci_pdf_transport");
    deepStrictEqual(response.body?.locked, false);
  }
});

Deno.test("aborting a stalled ARM response cancels its reader instead of leaving a background body read", async () => {
  const test = setup();
  const parent = new AbortController();
  let observedCancellation!: () => void;
  const cancelled = new Promise<void>((resolve) => {
    observedCancellation = resolve;
  });
  const stream = new ReadableStream<Uint8Array>({
    pull() {
      parent.abort(new Error("cancelled stream"));
    },
    cancel() {
      observedCancellation();
    },
  }, { highWaterMark: 0 });
  const response = new Response(stream);
  test.add("GET", groupId, response);
  await rejects(
    test.transport.inspect(groupId, parent.signal),
    /cancelled stream/,
  );
  await cancelled;
  deepStrictEqual(response.body?.locked, false);
});

Deno.test("transport requires an isolation evidence provider and cannot silently substitute positive observations", async () => {
  const test = setup();
  throws(() =>
    Reflect.construct(AzureAciPdfTransport, [{
      ...test.options,
      verifyPolicy: undefined,
    }])
  );
  throws(() =>
    new AzureAciPdfTransport({ ...test.options, location: "eastus/unsafe" })
  );
  const denied = new AzureAciPdfTransport({
    ...test.options,
    verifyPolicy: () =>
      Promise.reject(
        new HttpError(503, "aci_pdf_policy", "Evidence unavailable"),
      ),
  });
  await code(denied.verifyPolicy(profile, signal()), "aci_pdf_policy");
  deepStrictEqual(test.tokenCalls, 0);
});
