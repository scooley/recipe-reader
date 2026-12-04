import { deepEqual, equal, match, ok, rejects } from "node:assert/strict";
import { checkConnection } from "./livekit_connection.ts";

const config = {
  url: "wss://synthetic.livekit.cloud",
  apiKey: "synthetic-key",
  apiSecret: "synthetic-only-secret-for-local-tests",
};

Deno.test("connection check sends a short-lived list-only grant and records no room or credential data", async () => {
  const writes: { authenticated: true; checkedAt: string }[] = [];
  await checkConnection({}, {
    globalArgs: config,
    writeResource(_spec, name, value) {
      writes.push(value);
      return Promise.resolve({ name });
    },
  }, (url, init) => {
    equal(
      url,
      "https://synthetic.livekit.cloud/twirp/livekit.RoomService/ListRooms",
    );
    ok(init);
    equal(init.method, "POST");
    equal(init.redirect, "error");
    const body = JSON.parse(String(init.body));
    equal(body.names.length, 1);
    match(body.names[0], /^connection-check-[\da-f-]{36}$/);
    const jwt = new Headers(init.headers).get("authorization")!.slice(7);
    const payload = JSON.parse(
      atob(jwt.split(".")[1].replaceAll("-", "+").replaceAll("_", "/")),
    );
    deepEqual(payload.video, { roomList: true });
    equal(payload.iss, config.apiKey);
    const now = Math.floor(Date.now() / 1000);
    ok(payload.exp > now && payload.exp <= now + 61);
    return Promise.resolve(Response.json({ rooms: [] }));
  });
  equal(writes.length, 1);
  deepEqual(writes, [{
    authenticated: true,
    checkedAt: new Date(writes[0].checkedAt).toISOString(),
  }]);
});

Deno.test("invalid origins, failed authentication and unexpected replies never publish success", async () => {
  const context = {
    globalArgs: config,
    writeResource(): never {
      throw new Error("unexpected write");
    },
  };
  await rejects(() =>
    checkConnection({}, {
      ...context,
      globalArgs: {
        ...config,
        url: "wss://synthetic.livekit.cloud.example.org",
      },
    }, () => {
      throw new Error("unexpected request");
    }), /LiveKit Cloud project/);
  await rejects(() =>
    checkConnection({}, context, () =>
      Promise.resolve(
        new Response("sensitive provider detail", { status: 401 }),
      )), { message: "LiveKit ListRooms failed (HTTP 401)" });
  await rejects(() =>
    checkConnection({}, context, () =>
      Promise.resolve(
        Response.json({ rooms: [{ name: "unrelated" }] }),
      )), /filtered room lookup/);
});
