import { deepEqual, rejects } from "node:assert/strict";
import { deployBlobTrial } from "./pdf_blob_trial.ts";

const subscriptionId = "00000000-0000-4000-8000-000000000001";
const principalId = "00000000-0000-4000-8000-000000000002";
const resourceGroup = "rr-pdftrial-test";
const group = {
  id: `/subscriptions/${subscriptionId}/resourceGroups/${resourceGroup}`,
  name: resourceGroup,
  location: "eastus",
  tags: { purpose: "pdf-blob-trial" },
};

function fixture() {
  const calls: string[][] = [];
  const stored: Record<string, unknown>[] = [];
  return {
    calls,
    stored,
    context: {
      repoDir: "/repo",
      globalArgs: { subscriptionId },
      writeResource: (
        _spec: string,
        name: string,
        value: Record<string, unknown>,
      ) => {
        stored.push(value);
        return Promise.resolve({ name });
      },
    },
    command: (args: string[], subscription?: string): Promise<unknown> => {
      deepEqual(subscription, subscriptionId);
      calls.push(args);
      if (args[0] === "group") return Promise.resolve(group);
      if (args[0] === "resource") return Promise.resolve([]);
      deepEqual(stored[0].blobTrial, { stage: "deploying" });
      return Promise.resolve({
        properties: {
          provisioningState: "Succeeded",
          outputs: Object.fromEntries(
            Object.entries({
              scratchAccountName: "rrpdf1234567890123",
              blobPrivateEndpointId: "endpoint-id",
              workerNsgId: "nsg-id",
              workerSubnetId: "subnet-id",
              endpointIp: "10.243.1.4",
            }).map(([name, value]) => [name, { value }]),
          ),
        },
      });
    },
    token: () =>
      Promise.resolve(
        `header.${btoa(JSON.stringify({ oid: principalId }))}.sig`,
      ),
  };
}

Deno.test("Blob trial deployment requires the exact tagged empty group, reserves before deploying and assigns only the current principal", async () => {
  const test = fixture();
  await deployBlobTrial(
    { resourceGroup, subscriptionId },
    test.context,
    test.command,
    test.token,
  );
  deepEqual(test.calls.map((call) => call.slice(0, 2)), [
    ["group", "show"],
    ["resource", "list"],
    ["deployment", "group"],
  ]);
  deepEqual(test.calls[2].slice(-3), [
    "--parameters",
    `controllerIdentityPrincipalId=${principalId}`,
    "controllerIdentityPrincipalType=User",
  ]);
  deepEqual(test.stored.length, 2);
});

Deno.test("Blob trial rejects wrong ownership and nonempty groups without deploying or obtaining credentials", async () => {
  for (const change of ["tag", "scope", "nonempty"]) {
    const test = fixture();
    await rejects(() =>
      deployBlobTrial({ resourceGroup }, test.context, (args, subscription) => {
        if (args[0] === "group" && change !== "nonempty") {
          return Promise.resolve(
            change === "tag"
              ? { ...group, tags: { purpose: "production" } }
              : { ...group, id: group.id + "-other" },
          );
        }
        if (args[0] === "resource") return Promise.resolve(["existing"]);
        return test.command(args, subscription);
      }, () => Promise.reject(new Error("Unexpected token request")))
    );
    deepEqual(test.stored, []);
  }
});
