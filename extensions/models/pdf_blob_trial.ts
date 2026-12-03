import { z } from "npm:zod@4.3.6";
import {
  armToken,
  az,
} from "../../.swamp/pulled-extensions/@dougschaefer/azure/models/azure/_helpers.ts";

const ArgumentsSchema = z.object({
  resourceGroup: z.string().regex(/^rr-pdftrial-[a-z0-9-]{1,60}$/),
}).strip();

export const BlobTrialOutputsSchema = z.strictObject({
  scratchAccountName: z.string().regex(/^rrpdf[a-z0-9]{13}$/),
  blobPrivateEndpointId: z.string(),
  workerNsgId: z.string(),
  workerSubnetId: z.string(),
  endpointIp: z.literal("10.243.1.4"),
});

type Context = {
  repoDir: string;
  globalArgs: { subscriptionId: string };
  writeResource: (
    spec: string,
    name: string,
    data: Record<string, unknown>,
  ) => Promise<{ name: string }>;
};

export async function deployBlobTrial(
  input: unknown,
  context: Context,
  command = az,
  token = armToken,
) {
  const { resourceGroup } = ArgumentsSchema.parse(input);
  const subscription = z.uuid().parse(context.globalArgs.subscriptionId);
  const group = z.object({
    id: z.string(),
    name: z.literal(resourceGroup),
    location: z.literal("eastus"),
    tags: z.object({ purpose: z.literal("pdf-blob-trial") }),
  }).passthrough().parse(
    await command([
      "group",
      "show",
      "--name",
      resourceGroup,
    ], subscription),
  );
  if (
    group.id.toLowerCase() !==
      `/subscriptions/${subscription}/resourceGroups/${resourceGroup}`
        .toLowerCase()
  ) throw new Error("Unexpected Blob trial resource group");
  const resources = z.array(z.unknown()).parse(
    await command([
      "resource",
      "list",
      "--resource-group",
      resourceGroup,
      "--query",
      "[].id",
    ], subscription),
  );
  if (resources.length) {
    throw new Error(
      "Blob trial group is not empty; inspect its deployment instead of overwriting or retrying",
    );
  }
  // The trusted CLI token supplies the current principal, not a stored credential.
  const claims = z.object({ oid: z.uuid(), idtyp: z.string().optional() })
    .parse(JSON.parse(atob(
      (await token()).split(".")[1].replaceAll("-", "+")
        .replaceAll("_", "/"),
    )));
  await context.writeResource("resourceGroup", resourceGroup, {
    ...group,
    blobTrial: { stage: "deploying" },
  });
  const deployment = z.object({
    properties: z.object({
      provisioningState: z.literal("Succeeded"),
      outputs: z.record(z.string(), z.object({ value: z.unknown() })),
    }),
  }).parse(
    await command([
      "deployment",
      "group",
      "create",
      "--resource-group",
      resourceGroup,
      "--name",
      "pdf-blob-trial",
      "--template-file",
      `${context.repoDir}/assistant/infra/pdf-blob-trial.bicep`,
      "--parameters",
      `controllerIdentityPrincipalId=${claims.oid}`,
      `controllerIdentityPrincipalType=${
        claims.idtyp === "app" ? "ServicePrincipal" : "User"
      }`,
    ], subscription),
  );
  const outputs = BlobTrialOutputsSchema.parse(Object.fromEntries(
    Object.entries(deployment.properties.outputs).map(([name, output]) => [
      name,
      output.value,
    ]),
  ));
  const handle = await context.writeResource("resourceGroup", resourceGroup, {
    ...group,
    blobTrial: { stage: "deployed", ...outputs },
  });
  return { dataHandles: [handle] };
}

export const extension = {
  type: "@dougschaefer/azure-resource-group",
  methods: [{
    deployPdfBlobTrial: {
      description:
        "Deploy scratch Blob storage and an endpoint-specific deny-default ACI network only into an empty, tagged, disposable East US PDF trial group; no images or production resources",
      arguments: ArgumentsSchema,
      execute: deployBlobTrial,
    },
  }],
};
