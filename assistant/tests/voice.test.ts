import { generateKeyPair, jwtVerify, SignJWT } from "jose";
import { Auth } from "../src/auth.ts";
import { readConfig } from "../src/config.ts";
import { requireObject } from "../src/errors.ts";
import { Projects } from "../src/projects.ts";
import { createApp } from "../src/server.ts";
import { MemoryStore } from "../src/storage.ts";

function assert(value: unknown, message = "Assertion failed"): asserts value {
  if (!value) throw new Error(message);
}

const environment = {
  ASSISTANT_API_TOKEN: "synthetic-service-token-000000000000000000000",
  ENTRA_TENANT_ID: "11111111-1111-4111-8111-111111111111",
  ENTRA_OWNER_OID: "22222222-2222-4222-8222-222222222222",
  ENTRA_SPA_CLIENT_ID: "33333333-3333-4333-8333-333333333333",
  ENTRA_API_AUDIENCE: "44444444-4444-4444-8444-444444444444",
  ENTRA_SCOPE: "access_as_user",
  STORAGE_MODE: "memory",
  ALLOW_INSECURE_LOCAL_DEV: "true",
  LIVEKIT_URL: "wss://synthetic.livekit.cloud",
  LIVEKIT_API_KEY: "synthetic-livekit-key",
  LIVEKIT_API_SECRET: "synthetic-livekit-secret-000000000000000",
  LIVEKIT_AGENT_NAME: "recipe-assistant",
};

async function fixture(voice = true) {
  const config = readConfig(
    voice ? environment : {
      ...environment,
      LIVEKIT_URL: undefined,
      LIVEKIT_API_KEY: undefined,
      LIVEKIT_API_SECRET: undefined,
      LIVEKIT_AGENT_NAME: undefined,
    },
  );
  const store = new MemoryStore();
  const projects = new Projects(store);
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const auth = new Auth(config, () => Promise.resolve(publicKey));
  const app = createApp(config, store, { auth });
  const ownerToken = async (oid = config.ownerOid) =>
    await new SignJWT({
      tid: config.tenantId,
      oid,
      scp: config.scope,
      ver: "2.0",
    })
      .setProtectedHeader({ alg: "RS256" })
      .setIssuer(`https://login.microsoftonline.com/${config.tenantId}/v2.0`)
      .setAudience(config.audience)
      .setExpirationTime("5m")
      .sign(privateKey);
  const token = await ownerToken();
  const call = (body: unknown, bearer: string | null = token) =>
    app(
      new Request("https://assistant.invalid/v1/voice/session", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
        },
        body: JSON.stringify(body),
      }),
    );
  return { app, config, projects, call, ownerToken };
}

Deno.test("voice session issues a scoped JWT with server-controlled dispatch and selection", async () => {
  const { call, projects } = await fixture();
  const project = await projects.create("Private synthetic title");
  const response = await call({
    projectId: project.id,
    expectedRevision: project.revision,
  });
  assert(response.status === 201);
  const session = await response.json();
  assert(session.project.id === project.id);
  assert(session.server_url === environment.LIVEKIT_URL);
  assert(response.headers.get("cache-control") === "no-store");
  const { payload } = await jwtVerify(
    session.participant_token,
    new TextEncoder().encode(environment.LIVEKIT_API_SECRET),
    { issuer: environment.LIVEKIT_API_KEY },
  );
  const grant = requireObject(payload.video);
  assert(grant.roomJoin === true && grant.canPublish === true);
  assert(grant.canSubscribe === true && grant.canPublishData === false);
  assert(grant.canUpdateOwnMetadata === false);
  for (
    const permission of [
      "roomCreate",
      "roomList",
      "roomAdmin",
      "roomRecord",
      "ingressAdmin",
    ]
  ) assert(grant[permission] === false);
  assert(JSON.stringify(grant.canPublishSources) === '["microphone"]');
  assert(typeof grant.room === "string" && grant.room !== project.id);
  assert(
    payload.sub !== project.id &&
      !JSON.stringify(payload).includes(project.title),
  );
  const now = Math.floor(Date.now() / 1000);
  assert(
    typeof payload.exp === "number" && payload.exp > now &&
      payload.exp <= now + 301,
  );
  const roomConfig = requireObject(payload.roomConfig);
  assert(Array.isArray(roomConfig.agents) && roomConfig.agents.length === 1);
  const dispatch = requireObject(roomConfig.agents[0]);
  assert(dispatch.agentName === "recipe-assistant");
  assert(dispatch.deployment === "production");
  const metadata = JSON.parse(String(dispatch.metadata));
  assert(
    metadata.projectId === project.id &&
      metadata.participantIdentity === payload.sub,
  );
  assert((await projects.state()).activeProject?.id === project.id);
  const second = await call({
    projectId: project.id,
    expectedRevision: project.revision,
  });
  const { payload: another } = await jwtVerify(
    (await second.json()).participant_token,
    new TextEncoder().encode(environment.LIVEKIT_API_SECRET),
  );
  assert(
    requireObject(another.video).room !== grant.room &&
      another.sub !== payload.sub,
  );
});

Deno.test("only the signed-in owner can mint voice credentials", async () => {
  const { call, projects, config, ownerToken } = await fixture();
  const project = await projects.create("Synthetic");
  const body = { projectId: project.id, expectedRevision: project.revision };
  assert((await call(body, null)).status === 401);
  assert((await call(body, config.token)).status === 403);
  assert(
    (await call(body, await ownerToken(crypto.randomUUID()))).status === 403,
  );
  assert((await projects.state()).activeProject === null);
});

Deno.test("invalid or stale voice setup does not switch the selected project", async () => {
  const { call, projects } = await fixture();
  const selected = await projects.create("Selected");
  const other = await projects.create("Other");
  await projects.select(selected.id);
  for (
    const extra of [{ room_name: "chosen" }, { room_config: {} }, {
      agentName: "other",
    }]
  ) {
    assert(
      (await call({
        projectId: other.id,
        expectedRevision: other.revision,
        ...extra,
      })).status === 400,
    );
  }
  assert(
    (await call({ projectId: other.id, expectedRevision: 999 })).status === 409,
  );
  assert(
    (await call({ projectId: other.id, expectedRevision: "1" })).status === 400,
  );
  const closed = await projects.complete(other.id, other.revision);
  assert(
    (await call({ projectId: closed.id, expectedRevision: closed.revision }))
      .status === 409,
  );
  assert((await projects.state()).activeProject?.id === selected.id);
});

Deno.test("voice configuration fails closed and page policies allow Cloud failover without global wildcards", async () => {
  for (
    const changes of [
      { LIVEKIT_API_SECRET: undefined },
      { LIVEKIT_URL: "ws://localhost:7880" },
      { LIVEKIT_URL: "wss://user:secret@synthetic.livekit.cloud" },
      { LIVEKIT_URL: "wss://synthetic.livekit.cloud/path" },
    ]
  ) {
    let failed = false;
    try {
      readConfig({ ...environment, ...changes });
    } catch {
      failed = true;
    }
    assert(failed, "Invalid LiveKit configuration was accepted");
  }
  const { app } = await fixture();
  const page = await app(new Request("https://assistant.invalid/manage/"));
  const policy = page.headers.get("content-security-policy") ?? "";
  assert(policy.includes("wss://synthetic.livekit.cloud"));
  assert(policy.includes("https://synthetic.livekit.cloud"));
  assert(policy.includes("wss://*.livekit.cloud"));
  assert(policy.includes("https://*.livekit.cloud"));
  assert(!policy.includes("connect-src *"));
  const customApp = createApp(
    readConfig({ ...environment, LIVEKIT_URL: "wss://rtc.example.test" }),
    new MemoryStore(),
  );
  const custom = await customApp(
    new Request("https://assistant.invalid/manage/"),
  );
  const customPolicy = custom.headers.get("content-security-policy") ?? "";
  assert(customPolicy.includes("wss://rtc.example.test"));
  assert(!customPolicy.includes("*.livekit.cloud"));
  assert(
    page.headers.get("permissions-policy") === "camera=(), microphone=(self)",
  );
  const redirect = await app(
    new Request("https://assistant.invalid/manage/redirect"),
  );
  assert(
    redirect.headers.get("permissions-policy") === "camera=(), microphone=()",
  );
  const publicConfig = await (await app(
    new Request("https://assistant.invalid/manage/config.json"),
  )).text();
  assert(JSON.parse(publicConfig).voiceEnabled === true);
  assert(!publicConfig.includes(environment.LIVEKIT_API_KEY));
  assert(!publicConfig.includes(environment.LIVEKIT_API_SECRET));
  const disabled = await fixture(false);
  const project = await disabled.projects.create("Synthetic");
  assert(
    (await disabled.call({
      projectId: project.id,
      expectedRevision: project.revision,
    })).status === 503,
  );
});
