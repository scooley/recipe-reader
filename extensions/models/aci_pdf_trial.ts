import { z } from "npm:zod@4.3.6";
import {
  BlobProbeArgumentsSchema,
  BlobProbeReceiptSchema,
  runBlobProbe,
} from "./aci_pdf_blob_probe.ts";
import {
  armToken,
  az,
} from "../../.swamp/pulled-extensions/@dougschaefer/azure/models/azure/_helpers.ts";

const AccountSchema = z.object({
  id: z.uuid(),
  tenantId: z.uuid(),
  state: z.literal("Enabled"),
  environmentName: z.literal("AzureCloud"),
});

const PreflightSchema = z.strictObject({
  subscriptionId: z.uuid(),
  tenantId: z.uuid(),
  location: z.string(),
  providers: z.array(z.strictObject({
    namespace: z.string(),
    registrationState: z.string(),
  })),
  containerGroupsAvailable: z.boolean(),
});

type Context = {
  writeResource: (
    spec: string,
    name: string,
    value: Record<string, unknown>,
  ) => Promise<{ name: string }>;
};

const ArgumentsSchema = z.strictObject({
  location: z.string().regex(/^[a-z0-9]+$/).default("eastus"),
});

const ProbeArgumentsSchema = z.strictObject({
  subscriptionId: z.uuid(),
  resourceGroup: z.string().regex(/^rr-pdftrial-[a-z0-9-]+$/),
  location: z.literal("eastus"),
});

const ObservationSchema = z.strictObject({
  uid: z.literal(10001),
  publicHttps: z.enum(["connected", "timeout", "refused_or_unreachable"]),
  publicDnsTcp: z.enum(["connected", "timeout", "refused_or_unreachable"]),
  metadata: z.enum(["connected", "timeout", "refused_or_unreachable"]),
  platformDns: z.enum(["response", "no_response"]),
});

const ProbeReceiptSchema = z.strictObject({
  groupId: z.string(),
  resourceGroup: z.string(),
  stage: z.enum(["creating", "observed", "deleted"]),
  observations: ObservationSchema.optional(),
});

type ArmResponse = { status: number; body: unknown };
type Request = (
  method: string,
  path: string,
  body?: unknown,
) => Promise<ArmResponse>;

async function request(
  method: string,
  path: string,
  body?: unknown,
): Promise<ArmResponse> {
  const token = await armToken();
  const response = await fetch(`https://management.azure.com${path}`, {
    method,
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

function checked(response: ArmResponse, statuses = [200]): unknown {
  if (!statuses.includes(response.status)) {
    const code = z.object({
      error: z.object({ code: z.string().regex(/^[A-Za-z0-9_.-]{1,120}$/) }),
    }).safeParse(response.body);
    throw new Error(
      `ACI trial ARM request failed (${response.status}, ${
        code.success ? code.data.error.code : "unknown_code"
      })`,
    );
  }
  return response.body;
}

function paths(args: z.infer<typeof ProbeArgumentsSchema>) {
  const base =
    `/subscriptions/${args.subscriptionId}/resourceGroups/${args.resourceGroup}`;
  const groupId =
    `${base}/providers/Microsoft.ContainerInstance/containerGroups/network-probe`;
  return { base, groupId, group: `${groupId}?api-version=2025-09-01` };
}

async function verifyNetwork(
  args: z.infer<typeof ProbeArgumentsSchema>,
  api: Request,
) {
  const { base } = paths(args);
  const group = z.object({
    tags: z.object({ purpose: z.literal("pdf-network-trial") }),
  }).parse(checked(await api("GET", `${base}?api-version=2024-03-01`)));
  const subnetId =
    `${base}/providers/Microsoft.Network/virtualNetworks/pdf-trial/subnets/worker`;
  const nsgId =
    `${base}/providers/Microsoft.Network/networkSecurityGroups/pdf-trial`;
  const subnet = z.object({
    properties: z.object({
      addressPrefix: z.literal("10.242.0.0/24"),
      defaultOutboundAccess: z.literal(false),
      networkSecurityGroup: z.object({ id: z.string() }),
      natGateway: z.unknown().nullish(),
      routeTable: z.unknown().nullish(),
      serviceEndpoints: z.array(z.unknown()).optional(),
      delegations: z.array(
        z.object({
          properties: z.object({
            serviceName: z.literal(
              "Microsoft.ContainerInstance/containerGroups",
            ),
          }),
        }),
      ).length(1),
    }),
  }).parse(checked(await api("GET", `${subnetId}?api-version=2024-05-01`)));
  if (
    subnet.properties.networkSecurityGroup.id.toLowerCase() !==
      nsgId.toLowerCase() ||
    subnet.properties.natGateway || subnet.properties.routeTable ||
    subnet.properties.serviceEndpoints?.length
  ) throw new Error("Unexpected trial subnet networking");
  const nsg = z.object({
    properties: z.object({
      securityRules: z.array(z.object({
        properties: z.object({
          direction: z.enum(["Inbound", "Outbound"]),
          access: z.literal("Deny"),
          protocol: z.literal("*"),
          priority: z.number(),
          sourceAddressPrefix: z.literal("*"),
          sourcePortRange: z.literal("*"),
          destinationAddressPrefix: z.string(),
          destinationPortRange: z.literal("*"),
        }),
      })).length(4),
    }),
  }).parse(checked(await api("GET", `${nsgId}?api-version=2024-05-01`)));
  const rules = nsg.properties.securityRules.map((value) => value.properties);
  for (
    const [direction, destination] of [["Inbound", "*"], ["Outbound", "*"], [
      "Outbound",
      "AzurePlatformDNS",
    ], ["Outbound", "AzurePlatformIMDS"]]
  ) {
    if (
      !rules.some((rule) =>
        rule.direction === direction &&
        rule.destinationAddressPrefix === destination
      )
    ) throw new Error("Missing trial network denial");
  }
  return { subnetId, group };
}

export async function runProbe(
  input: unknown,
  context: Context & { repoDir: string },
  api: Request = request,
) {
  const args = ProbeArgumentsSchema.parse(input);
  const { subnetId } = await verifyNetwork(args, api);
  const { groupId, group } = paths(args);
  const previous = await api("GET", group);
  if (previous.status !== 404) {
    checked(previous);
    throw new Error(
      "Trial group already exists; inspect and clean it instead of overwriting or repeating the probe",
    );
  }
  const script = await Deno.readTextFile(
    `${context.repoDir}/assistant/converter/network_probe.py`,
  );
  await context.writeResource("probe", "probe", {
    groupId,
    resourceGroup: args.resourceGroup,
    stage: "creating",
  });
  checked(
    await api("PUT", group, {
      location: args.location,
      tags: { purpose: "pdf-network-trial" },
      properties: {
        osType: "Linux",
        restartPolicy: "Never",
        subnetIds: [{ id: subnetId }],
        containers: [{
          name: "probe",
          properties: {
            image:
              "python:3.12.16-slim-bookworm@sha256:44cf1793efa7c7a476bb0f2cff81443f4a072c90c1cb127e2924933daa3e8c64",
            command: ["python", "-I", "-B", "-c", script],
            resources: { requests: { cpu: 1, memoryInGB: 2 } },
          },
        }],
      },
    }),
    [200, 201, 202],
  );
  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline) {
    const state = z.object({
      properties: z.object({
        provisioningState: z.string(),
        containers: z.array(
          z.object({
            properties: z.object({
              instanceView: z.object({
                currentState: z.object({
                  state: z.string(),
                  exitCode: z.number().optional(),
                }),
              }).optional(),
            }),
          }),
        ),
      }),
    }).parse(checked(await api("GET", group)));
    if (state.properties.provisioningState === "Failed") {
      throw new Error("ACI probe provisioning failed; cleanup required");
    }
    const execution = state.properties.containers[0]?.properties.instanceView
      ?.currentState;
    if (execution?.state === "Terminated") {
      if (execution.exitCode !== 0) {
        throw new Error("ACI probe exited unsuccessfully; cleanup required");
      }
      const logs = z.object({ content: z.string().max(4096) }).parse(
        checked(
          await api(
            "GET",
            `${groupId}/containers/probe/logs?api-version=2025-09-01&tail=5`,
          ),
        ),
      );
      const observations = ObservationSchema.parse(
        JSON.parse(logs.content.trim()),
      );
      const handle = await context.writeResource("probe", "probe", {
        groupId,
        resourceGroup: args.resourceGroup,
        stage: "observed",
        observations,
      });
      if (
        Object.values(observations).some((value) =>
          value === "connected" || value === "response"
        )
      ) {
        throw new Error(
          "ACI probe reached a denied destination; isolation failed and cleanup is required",
        );
      }
      return { dataHandles: [handle] };
    }
    await new Promise((resolve) => setTimeout(resolve, 3_000));
  }
  throw new Error(
    "ACI probe startup/execution timed out; cleanup required, do not repeat creation",
  );
}

export async function verifyDeleted(
  input: unknown,
  context: Context,
  api: Request = request,
) {
  const args = ProbeArgumentsSchema.parse(input);
  const { base, groupId } = paths(args);
  const response = await api("GET", `${base}?api-version=2024-03-01`);
  if (response.status !== 404) {
    checked(response);
    throw new Error(
      "Trial resource group still exists; deletion is not yet confirmed",
    );
  }
  const handle = await context.writeResource("probe", "probe", {
    groupId,
    resourceGroup: args.resourceGroup,
    stage: "deleted",
  });
  return { dataHandles: [handle] };
}

export async function preflight(
  input: unknown,
  context: Context,
  command = az,
) {
  const { location } = ArgumentsSchema.parse(input);
  const account = AccountSchema.parse(
    await command([
      "account",
      "show",
      "--query",
      "{id:id,tenantId:tenantId,state:state,environmentName:environmentName}",
    ]),
  );
  const namespaces = [
    "Microsoft.ContainerInstance",
    "Microsoft.Network",
    "Microsoft.Storage",
  ];
  const providers = await Promise.all(namespaces.map(async (namespace) => {
    const response = z.object({
      registrationState: z.string(),
      resourceTypes: z.array(z.object({
        resourceType: z.string(),
        locations: z.array(z.string()),
      })),
    }).parse(
      await command([
        "provider",
        "show",
        "--namespace",
        namespace,
        "--subscription",
        account.id,
        "--query",
        "{registrationState:registrationState,resourceTypes:resourceTypes[?resourceType=='containerGroups']}",
      ]),
    );
    return { namespace, ...response };
  }));
  const result = PreflightSchema.parse({
    subscriptionId: account.id,
    tenantId: account.tenantId,
    location,
    providers: providers.map(({ namespace, registrationState }) => ({
      namespace,
      registrationState,
    })),
    containerGroupsAvailable: providers[0].resourceTypes.some((type) =>
      type.resourceType === "containerGroups" &&
      type.locations.some((value) =>
        value.toLowerCase().replaceAll(" ", "") === location
      )
    ),
  });
  const handle = await context.writeResource("preflight", "preflight", result);
  if (
    !result.containerGroupsAvailable ||
    result.providers.some((provider) =>
      provider.registrationState !== "Registered"
    )
  ) {
    throw new Error(
      "ACI trial prerequisites are unavailable; inspect the preflight data. No provider registration or resource changes were attempted.",
    );
  }
  return { dataHandles: [handle] };
}

export const behavior = {
  type: "@scooley/aci-pdf-trial",
  version: "2026.11.28.1",
  globalArguments: z.strictObject({}),
  resources: {
    blobProbe: {
      description:
        "Synthetic-only private Blob capability and network trial; no tokens, PDF contents or publication authority",
      schema: BlobProbeReceiptSchema,
      lifetime: "7d",
      garbageCollection: 10,
    },
    probe: {
      description:
        "Content-free synthetic network probe receipt; negative connectivity is not full containment proof",
      schema: ProbeReceiptSchema,
      lifetime: "7d",
      garbageCollection: 10,
    },
    preflight: {
      description:
        "Read-only Azure context and provider availability, not isolation or quota proof",
      schema: PreflightSchema,
      lifetime: "7d",
      garbageCollection: 5,
    },
  },
  methods: {
    runBlobProbe: {
      description:
        "Exercise <=95-second production handoff grants in a parser-free ACI probe on the exact owned trial network, then retire Blob and ACI resources; never enables production uploads",
      arguments: BlobProbeArgumentsSchema,
      execute: runBlobProbe,
    },
    runProbe: {
      description:
        "Start a single parser-free NAT-free ACI network probe only after verifying the dedicated trial network; never upload PDFs or retry creation",
      arguments: ProbeArgumentsSchema,
      execute: runProbe,
    },
    verifyDeleted: {
      description:
        "Verify the exact disposable trial resource group no longer exists, without modifying resources",
      arguments: ProbeArgumentsSchema,
      execute: verifyDeleted,
    },
    preflight: {
      description:
        "Check the active public-cloud subscription and ACI/network/storage registration without provisioning resources or changing provider registration",
      arguments: ArgumentsSchema,
      execute: preflight,
    },
  },
};
