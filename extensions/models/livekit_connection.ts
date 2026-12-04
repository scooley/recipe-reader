import { z } from "npm:zod@4.3.6";
import { AccessToken } from "npm:livekit-server-sdk@2.20.1";

const credential = z.string().regex(/^\S+$/).meta({ sensitive: true });
const Config = z.object({
  url: z.string().regex(
    /^wss:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.livekit\.cloud\/?$/,
    "Expected a LiveKit Cloud project WebSocket origin",
  ),
  apiKey: credential,
  apiSecret: credential,
});
const Result = z.strictObject({
  authenticated: z.literal(true),
  checkedAt: z.iso.datetime(),
});
const EmptyList = z.strictObject({
  rooms: z.array(z.unknown()).max(0).optional(),
});

type Context = {
  globalArgs: unknown;
  writeResource: (
    spec: string,
    name: string,
    value: z.infer<typeof Result>,
  ) => Promise<{ name: string }>;
};

export async function checkConnection(
  _: unknown,
  context: Context,
  request: typeof fetch = fetch,
) {
  const { url, apiKey, apiSecret } = Config.parse(context.globalArgs);
  const token = new AccessToken(apiKey, apiSecret, { ttl: 60 });
  token.addGrant({ roomList: true });
  const response = await request(
    `https://${new URL(url).hostname}/twirp/livekit.RoomService/ListRooms`,
    {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
      headers: {
        authorization: `Bearer ${await token.toJwt()}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        names: [`connection-check-${crypto.randomUUID()}`],
      }),
    },
  );
  if (response.status !== 200) {
    await response.body?.cancel();
    throw new Error(`LiveKit ListRooms failed (HTTP ${response.status})`);
  }
  if (
    response.headers.get("content-type")?.split(";")[0] !== "application/json"
  ) {
    await response.body?.cancel();
    throw new Error("LiveKit ListRooms did not return JSON");
  }
  let reply: unknown;
  try {
    reply = await response.json();
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new Error("Invalid JSON in LiveKit ListRooms response");
  }
  if (!EmptyList.safeParse(reply).success) {
    throw new Error("Unexpected LiveKit response to the filtered room lookup");
  }
  const handle = await context.writeResource("connection", "connection", {
    authenticated: true,
    checkedAt: new Date().toISOString(),
  });
  return { dataHandles: [handle] };
}

export const behavior = {
  type: "@scooley/livekit-connection",
  version: "2026.12.04.1",
  globalArguments: Config,
  resources: {
    connection: {
      description: "Successful read-only LiveKit project authentication check",
      schema: Result,
      lifetime: "7d",
      garbageCollection: 5,
    },
  },
  methods: {
    check: {
      description:
        "Authenticate and look up a random nonexistent room; never create a room or start inference",
      arguments: z.object({}),
      execute: checkConnection,
    },
  },
};
