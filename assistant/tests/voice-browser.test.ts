import {
  VoiceConnection,
  type VoiceEvents,
  type VoiceTransport,
} from "../web/voice.ts";
import type { VoiceSession } from "../src/voice.ts";

function assert(value: unknown, message = "Assertion failed"): asserts value {
  if (!value) throw new Error(message);
}
function deferred<T>() {
  return Promise.withResolvers<T>();
}
const session: VoiceSession = {
  server_url: "wss://synthetic.livekit.cloud",
  participant_token: "synthetic",
  project: { id: "synthetic", title: "Synthetic", revision: 1 },
};

class FakeTransport implements VoiceTransport {
  connections = 0;
  closes = 0;
  microphoneEnabled = false;
  connecting?: Promise<void>;
  enabling?: Promise<void>;
  closing?: Promise<void>;
  events?: VoiceEvents;
  async connect(_session: VoiceSession, events: VoiceEvents): Promise<void> {
    this.connections++;
    this.events = events;
    await this.connecting;
  }
  async microphone(enabled: boolean): Promise<void> {
    await this.enabling;
    this.microphoneEnabled = enabled;
  }
  startAudio(): Promise<void> {
    return Promise.resolve();
  }
  async close(): Promise<void> {
    this.closes++;
    this.microphoneEnabled = false;
    await this.closing;
  }
}

function fixture(
  transport: FakeTransport,
  credentials: () => Promise<VoiceSession>,
) {
  const messages: string[] = [];
  const connection = new VoiceConnection({
    credentials,
    transport: () => transport,
    active: () => {},
    status: (text) => messages.push(text),
    audioBlocked: () => {},
    changed: () => {},
  });
  return { connection, messages };
}

Deno.test("stopping while credentials are pending cannot connect later", async () => {
  const pending = deferred<VoiceSession>();
  const transport = new FakeTransport();
  const { connection } = fixture(transport, () => pending.promise);
  const starting = connection.start();
  await connection.stop();
  pending.resolve(session);
  await starting;
  assert(!connection.active && transport.connections === 0);
  assert(!transport.microphoneEnabled && transport.closes === 1);
});

Deno.test("late room connection and microphone permission cannot reactivate stopped voice", async () => {
  for (const stage of ["connection", "microphone"]) {
    const pending = deferred<void>();
    const transport = new FakeTransport();
    if (stage === "connection") transport.connecting = pending.promise;
    else transport.enabling = pending.promise;
    const { connection } = fixture(transport, () => Promise.resolve(session));
    const starting = connection.start();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await connection.stop();
    pending.resolve();
    await starting;
    assert(!connection.active && !transport.microphoneEnabled);
    assert(transport.closes >= 2, "Late work must be cleaned up again");
  }
});

Deno.test("room failure stops media and surfaces the original error", async () => {
  const transport = new FakeTransport();
  const { connection, messages } = fixture(
    transport,
    () => Promise.resolve(session),
  );
  await connection.start();
  assert(connection.active && transport.microphoneEnabled);
  transport.events?.failed("Assistant unavailable.");
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert(!connection.active && !transport.microphoneEnabled);
  assert(messages.at(-1) === "Assistant unavailable.");
});

Deno.test("late failure cleanup cannot overwrite a restarted connection", async () => {
  const closing = deferred<void>();
  const first = new FakeTransport();
  first.closing = closing.promise;
  const second = new FakeTransport();
  const transports = [first, second];
  const messages: string[] = [];
  const connection = new VoiceConnection({
    credentials: () => Promise.resolve(session),
    transport: () => {
      const transport = transports.shift();
      assert(transport);
      return transport;
    },
    active: () => {},
    status: (text) => messages.push(text),
    audioBlocked: () => {},
    changed: () => {},
  });
  await connection.start();
  first.events?.failed("Previous session failed.");
  await connection.start();
  closing.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert(connection.active && connection.ready && second.microphoneEnabled);
  assert(messages.at(-1) === "Connecting...");
  await connection.stop();
});
