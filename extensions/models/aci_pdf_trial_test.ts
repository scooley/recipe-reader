import { deepEqual, rejects } from "node:assert/strict";
import { preflight, runProbe, verifyDeleted } from "./aci_pdf_trial.ts";

const subscriptionId = "00000000-0000-4000-8000-000000000001";
const tenantId = "00000000-0000-4000-8000-000000000002";

function fixture(registered = true, location = "East US") {
  const calls: string[][] = [];
  const stored: Record<string, unknown>[] = [];
  return {
    calls,
    stored,
    context: {
      writeResource: (
        _spec: string,
        name: string,
        data: Record<string, unknown>,
      ) => {
        stored.push(data);
        return Promise.resolve({ name });
      },
    },
    command: (args: string[]) => {
      calls.push(args);
      return Promise.resolve(
        args[0] === "account"
          ? {
            id: subscriptionId,
            tenantId,
            state: "Enabled",
            environmentName: "AzureCloud",
          }
          : {
            registrationState: registered ? "Registered" : "NotRegistered",
            resourceTypes: args.includes("Microsoft.ContainerInstance")
              ? [{ resourceType: "containerGroups", locations: [location] }]
              : [],
          },
      );
    },
  };
}

Deno.test("ACI preflight pins provider reads to the active subscription and performs no mutations", async () => {
  const test = fixture();
  await preflight({}, test.context, test.command);
  deepEqual(test.calls.map((call) => call.slice(0, 2)), [
    ["account", "show"],
    ["provider", "show"],
    ["provider", "show"],
    ["provider", "show"],
  ]);
  for (const call of test.calls.slice(1)) {
    deepEqual(
      call.slice(
        call.indexOf("--subscription"),
        call.indexOf("--subscription") + 2,
      ),
      ["--subscription", subscriptionId],
    );
  }
  deepEqual(test.stored[0].containerGroupsAvailable, true);
});

Deno.test("ACI preflight records missing prerequisites but refuses to register providers or proceed", async () => {
  for (const test of [fixture(false), fixture(true, "West Europe")]) {
    await rejects(
      () => preflight({}, test.context, test.command),
      /prerequisites/,
    );
    deepEqual(test.stored.length, 1);
    deepEqual(test.calls.length, 4);
  }
});

Deno.test("ACI preflight rejects a disabled or non-public-cloud account before provider calls", async () => {
  for (
    const change of [{ state: "Disabled" }, {
      environmentName: "AzureUSGovernment",
    }]
  ) {
    const test = fixture();
    await rejects(() =>
      preflight({}, test.context, (args) => {
        test.calls.push(args);
        return Promise.resolve({
          id: subscriptionId,
          tenantId,
          state: "Enabled",
          environmentName: "AzureCloud",
          ...change,
        });
      })
    );
    deepEqual(test.calls.length, 1);
    deepEqual(test.stored.length, 0);
  }
});

const args = {
  subscriptionId,
  resourceGroup: "rr-pdftrial-test",
  location: "eastus",
};

function probeFixture() {
  const base =
    `/subscriptions/${subscriptionId}/resourceGroups/${args.resourceGroup}`;
  const groupId =
    `${base}/providers/Microsoft.ContainerInstance/containerGroups/network-probe`;
  const nsgId =
    `${base}/providers/Microsoft.Network/networkSecurityGroups/pdf-trial`;
  const subnet = {
    properties: {
      addressPrefix: "10.242.0.0/24",
      defaultOutboundAccess: false,
      networkSecurityGroup: { id: nsgId },
      delegations: [{
        properties: {
          serviceName: "Microsoft.ContainerInstance/containerGroups",
        },
      }],
    },
  };
  const rules = [["Inbound", "*"], ["Outbound", "*"], [
    "Outbound",
    "AzurePlatformDNS",
  ], ["Outbound", "AzurePlatformIMDS"]].map((
    [direction, destinationAddressPrefix],
  ) => ({
    properties: {
      direction,
      destinationAddressPrefix,
      access: "Deny",
      protocol: "*",
      priority: 100,
      sourceAddressPrefix: "*",
      sourcePortRange: "*",
      destinationPortRange: "*",
    },
  }));
  const observations = {
    uid: 10001,
    publicHttps: "timeout",
    publicDnsTcp: "timeout",
    metadata: "timeout",
    platformDns: "no_response",
  };
  const writes: Record<string, unknown>[] = [];
  const calls: { method: string; path: string; body: unknown }[] = [];
  let created = false;
  const api = (method: string, path: string, body?: unknown) => {
    calls.push({ method, path, body });
    if (method === "PUT") {
      deepEqual(writes.at(-1)?.stage, "creating");
      created = true;
      return Promise.resolve({ status: 201, body: {} });
    }
    return Promise.resolve({
      status: path.startsWith(`${groupId}?`) && !created ? 404 : 200,
      body: path.startsWith(`${base}?`)
        ? { tags: { purpose: "pdf-network-trial" } }
        : path.includes("/subnets/")
        ? subnet
        : path.startsWith(nsgId)
        ? { properties: { securityRules: rules } }
        : path.includes("/logs?")
        ? { content: JSON.stringify(observations) }
        : {
          properties: {
            provisioningState: "Succeeded",
            containers: [{
              properties: {
                instanceView: {
                  currentState: { state: "Terminated", exitCode: 0 },
                },
              },
            }],
          },
        },
    });
  };
  const context = {
    repoDir: new URL("../../", import.meta.url).pathname,
    writeResource: (
      _spec: string,
      name: string,
      value: Record<string, unknown>,
    ) => {
      writes.push(value);
      return Promise.resolve({ name });
    },
  };
  return { api, context, calls, writes, subnet, rules, observations };
}

Deno.test("ACI probe verifies network denials and persists ownership before creating one credential-free group", async () => {
  const test = probeFixture();
  await runProbe(args, test.context, test.api);
  const created = test.calls.filter((call) => call.method === "PUT");
  deepEqual(created.length, 1);
  const body = created[0].body as {
    properties: {
      containers: { properties: Record<string, unknown> }[];
    };
  };
  for (
    const forbidden of [
      "identity",
      "ipAddress",
      "volumes",
      "diagnostics",
    ]
  ) {
    deepEqual(forbidden in body.properties, false);
  }
  for (
    const forbidden of ["ports", "environmentVariables", "volumeMounts"]
  ) {
    deepEqual(
      forbidden in body.properties.containers[0].properties,
      false,
    );
  }
  deepEqual(test.writes.at(-1)?.stage, "observed");
});

Deno.test("ACI probe rejects missing platform denials and default internet access before any create", async () => {
  for (
    const change of [
      (test: ReturnType<typeof probeFixture>) => {
        test.rules.pop();
      },
      (test: ReturnType<typeof probeFixture>) => {
        test.subnet.properties.defaultOutboundAccess = true;
      },
      (test: ReturnType<typeof probeFixture>) => {
        test.rules[0].properties.access = "Allow";
      },
    ]
  ) {
    const test = probeFixture();
    change(test);
    await rejects(() => runProbe(args, test.context, test.api));
    deepEqual(test.calls.some((call) => call.method === "PUT"), false);
    deepEqual(test.writes.length, 0);
  }
});

Deno.test("ACI probe never overwrites an existing group or retries a failed create", async () => {
  const existing = probeFixture();
  await rejects(
    () =>
      runProbe(
        args,
        existing.context,
        (method, path, body) =>
          path.includes("/containerGroups/")
            ? Promise.resolve({ status: 200, body: {} })
            : existing.api(method, path, body),
      ),
    /already exists/,
  );
  deepEqual(
    existing.calls.some((call) => call.method === "PUT"),
    false,
  );
  const failed = probeFixture();
  let puts = 0;
  await rejects(() =>
    runProbe(args, failed.context, (method, path, body) => {
      if (method === "PUT") {
        puts++;
        return Promise.resolve({
          status: 409,
          body: {
            error: {
              code: "TestFailure",
              message: "do not log raw Azure responses",
            },
          },
        });
      }
      return failed.api(method, path, body);
    }), /409, TestFailure/);
  deepEqual(puts, 1);
  deepEqual(failed.writes.at(-1)?.stage, "creating");
});

Deno.test("ACI probe records but rejects reachable denied destinations", async () => {
  const test = probeFixture();
  test.observations.metadata = "connected";
  await rejects(
    () => runProbe(args, test.context, test.api),
    /isolation failed/,
  );
  deepEqual(test.writes.at(-1)?.stage, "observed");
});

Deno.test("trial deletion verification requires absence, never an accepted or failed request", async () => {
  for (const status of [200, 202, 403, 500]) {
    const test = probeFixture();
    await rejects(() =>
      verifyDeleted(
        args,
        test.context,
        () => Promise.resolve({ status, body: {} }),
      )
    );
    deepEqual(test.writes.length, 0);
  }
  const test = probeFixture();
  await verifyDeleted(
    args,
    test.context,
    () => Promise.resolve({ status: 404, body: {} }),
  );
  deepEqual(test.writes.at(-1)?.stage, "deleted");
});
