import { ManagedIdentityCredential } from "@azure/identity";
import { AzurePdfCleanup, sweepPdfCleanup } from "./pdf-cleanup.ts";

function required(name: string): string {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`Missing cleanup setting ${name}`);
  return value;
}

const credential = new ManagedIdentityCredential(
  required("PDF_CLEANUP_IDENTITY_CLIENT_ID"),
);
const transport = new AzurePdfCleanup(
  required("PDF_SCRATCH_ACCOUNT"),
  credential,
  required("AZURE_SUBSCRIPTION_ID"),
  required("PDF_WORKER_RESOURCE_GROUP"),
);
const result = await sweepPdfCleanup(
  transport,
  Date.now(),
  AbortSignal.timeout(50_000),
);
console.log(JSON.stringify(result));
if (result.attentionRequired) Deno.exitCode = 1;
