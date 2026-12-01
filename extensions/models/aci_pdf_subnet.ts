import { z } from "npm:zod@4.3.6";
import { az } from "../../.swamp/pulled-extensions/@dougschaefer/azure/models/azure/_helpers.ts";

const ArgumentsSchema = z.object({
  resourceGroup: z.string().regex(/^rr-pdftrial-[a-z0-9-]+$/),
  vnetName: z.literal("pdf-trial"),
  subnetName: z.literal("worker"),
}).strip();

const SubnetSchema = z.object({
  id: z.string(),
  addressPrefix: z.literal("10.242.0.0/24"),
  networkSecurityGroup: z.object({ id: z.string() }),
  natGateway: z.unknown().nullish(),
  routeTable: z.unknown().nullish(),
  ipConfigurations: z.array(z.unknown()).optional(),
  delegations: z.array(z.object({ serviceName: z.string() })).optional(),
});

type Context = {
  globalArgs: { subscriptionId: string };
  writeResource: (
    spec: string,
    name: string,
    value: Record<string, unknown>,
  ) => Promise<{ name: string }>;
};

export async function delegateTrialSubnet(
  input: unknown,
  context: Context,
  command = az,
) {
  const args = ArgumentsSchema.parse(input);
  const subscription = z.uuid().parse(context.globalArgs.subscriptionId);
  const base =
    `/subscriptions/${subscription}/resourceGroups/${args.resourceGroup}`;
  const expectedId =
    `${base}/providers/Microsoft.Network/virtualNetworks/pdf-trial/subnets/worker`;
  const subnet = SubnetSchema.parse(
    await command([
      "network",
      "vnet",
      "subnet",
      "show",
      "--resource-group",
      args.resourceGroup,
      "--vnet-name",
      args.vnetName,
      "--name",
      args.subnetName,
    ], subscription),
  );
  if (
    subnet.id.toLowerCase() !== expectedId.toLowerCase() ||
    subnet.networkSecurityGroup.id.toLowerCase() !==
      `${base}/providers/Microsoft.Network/networkSecurityGroups/pdf-trial`
        .toLowerCase() ||
    subnet.natGateway || subnet.routeTable || subnet.ipConfigurations?.length ||
    subnet.delegations?.some((value) =>
      value.serviceName !== "Microsoft.ContainerInstance/containerGroups"
    )
  ) {
    throw new Error(
      "Trial subnet is not empty, isolated or attached to the expected NSG",
    );
  }
  const updated = SubnetSchema.extend({
    defaultOutboundAccess: z.literal(false),
  }).parse(
    await command([
      "network",
      "vnet",
      "subnet",
      "update",
      "--resource-group",
      args.resourceGroup,
      "--vnet-name",
      args.vnetName,
      "--name",
      args.subnetName,
      "--delegations",
      "Microsoft.ContainerInstance/containerGroups",
      "--default-outbound-access",
      "false",
    ], subscription),
  );
  if (
    updated.id.toLowerCase() !== expectedId.toLowerCase() ||
    !updated.delegations?.some((value) =>
      value.serviceName === "Microsoft.ContainerInstance/containerGroups"
    )
  ) {
    throw new Error(
      "ACI delegation was not observed on the expected trial subnet",
    );
  }
  const handle = await context.writeResource(
    "subnet",
    "pdf-trial-worker",
    updated,
  );
  return { dataHandles: [handle] };
}

export const extension = {
  type: "@dougschaefer/azure-vnet",
  methods: [{
    delegatePdfTrialSubnet: {
      description:
        "Delegate only the empty, NSG-attached disposable PDF trial subnet to ACI, disabling default outbound access",
      arguments: ArgumentsSchema,
      execute: delegateTrialSubnet,
    },
  }],
};
