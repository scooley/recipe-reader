import { deepEqual, rejects } from "node:assert/strict";
import { delegateTrialSubnet } from "./aci_pdf_subnet.ts";

const subscriptionId = "00000000-0000-4000-8000-000000000001";
const resourceGroup = "rr-pdftrial-test";
const base =
  `/subscriptions/${subscriptionId}/resourceGroups/${resourceGroup}/providers/Microsoft.Network`;
const args = { resourceGroup, vnetName: "pdf-trial", subnetName: "worker" };

function fixture() {
  const subnet = {
    id: `${base}/virtualNetworks/pdf-trial/subnets/worker`,
    addressPrefix: "10.242.0.0/24",
    networkSecurityGroup: { id: `${base}/networkSecurityGroups/pdf-trial` },
    ipConfigurations: [] as unknown[],
  };
  const calls: string[][] = [];
  const context = {
    globalArgs: { subscriptionId },
    writeResource: (
      _spec: string,
      name: string,
      _value: Record<string, unknown>,
    ) => Promise.resolve({ name }),
  };
  const command = (command: string[], subscription?: string) => {
    calls.push(command);
    deepEqual(subscription, subscriptionId);
    return Promise.resolve({
      ...subnet,
      defaultOutboundAccess: false,
      delegations: [{
        serviceName: "Microsoft.ContainerInstance/containerGroups",
      }],
    });
  };
  return { subnet, calls, context, command };
}

Deno.test("trial delegation updates only the empty expected NSG-attached subnet and disables default outbound", async () => {
  const test = fixture();
  await delegateTrialSubnet(args, test.context, test.command);
  deepEqual(test.calls.length, 2);
  deepEqual(test.calls[1].slice(-2), ["--default-outbound-access", "false"]);
});

Deno.test("trial delegation refuses a production, occupied, or differently secured subnet", async () => {
  for (
    const change of [
      (test: ReturnType<typeof fixture>) => {
        test.subnet.id += "-other";
      },
      (test: ReturnType<typeof fixture>) => {
        test.subnet.ipConfigurations.push({ id: "occupied" });
      },
      (test: ReturnType<typeof fixture>) => {
        test.subnet.networkSecurityGroup.id += "-other";
      },
    ]
  ) {
    const test = fixture();
    change(test);
    await rejects(
      () => delegateTrialSubnet(args, test.context, test.command),
      /Trial subnet/,
    );
    deepEqual(test.calls.length, 1);
  }
  const test = fixture();
  await rejects(() =>
    delegateTrialSubnet(
      { ...args, resourceGroup: "production" },
      test.context,
      test.command,
    )
  );
  deepEqual(test.calls.length, 0);
});
