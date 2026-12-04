/// <reference lib="dom" />
import { ConnectionState, Room, RoomEvent, Track } from "livekit-client";
import type { VoiceSession } from "../src/voice.ts";

export interface VoiceEvents {
  status(message: string): void;
  audioBlocked(blocked: boolean): void;
  changed(): void;
  failed(message: string): void;
}

export interface VoiceTransport {
  connect(session: VoiceSession, events: VoiceEvents): Promise<void>;
  microphone(enabled: boolean): Promise<void>;
  startAudio(): Promise<void>;
  close(): Promise<void>;
}

export function parseVoiceSession(value: unknown): VoiceSession {
  if (
    !value || typeof value !== "object" ||
    !("server_url" in value) || typeof value.server_url !== "string" ||
    !("participant_token" in value) ||
    typeof value.participant_token !== "string" ||
    !("project" in value) || !value.project ||
    typeof value.project !== "object" ||
    !("id" in value.project) || typeof value.project.id !== "string" ||
    !("title" in value.project) || typeof value.project.title !== "string" ||
    !("revision" in value.project) || typeof value.project.revision !== "number"
  ) {
    throw new Error("The server returned invalid voice connection details.");
  }
  return {
    server_url: value.server_url,
    participant_token: value.participant_token,
    project: {
      id: value.project.id,
      title: value.project.title,
      revision: value.project.revision,
    },
  };
}

export class VoiceConnection {
  private attempt?: { transport: VoiceTransport; abort: AbortController };
  private connected = false;
  private generation = 0;

  constructor(
    private readonly options: {
      credentials(signal: AbortSignal): Promise<VoiceSession>;
      transport(): VoiceTransport;
      active(active: boolean): void;
      status(message: string, error?: boolean): void;
      audioBlocked(blocked: boolean): void;
      changed(): void;
    },
  ) {}

  get active(): boolean {
    return this.attempt !== undefined;
  }

  get ready(): boolean {
    return this.connected;
  }

  async start(): Promise<void> {
    if (this.attempt) return;
    this.generation++;
    const attempt = {
      transport: this.options.transport(),
      abort: new AbortController(),
    };
    this.attempt = attempt;
    this.options.active(true);
    this.options.status("Connecting...");
    try {
      const session = await this.options.credentials(attempt.abort.signal);
      if (this.attempt !== attempt) return;
      await attempt.transport.connect(session, {
        status: (text) => {
          if (this.attempt === attempt) this.options.status(text);
        },
        audioBlocked: (blocked) => {
          if (this.attempt === attempt) this.options.audioBlocked(blocked);
        },
        changed: () => {
          if (this.attempt === attempt) this.options.changed();
        },
        failed: (text) => {
          if (this.attempt === attempt) void this.fail(text);
        },
      });
      if (this.attempt !== attempt) {
        await attempt.transport.close();
        return;
      }
      await attempt.transport.microphone(true);
      if (this.attempt !== attempt) await attempt.transport.close();
      else {
        this.connected = true;
        this.options.active(true);
      }
    } catch (error) {
      if (this.attempt === attempt) {
        await this.fail(
          error instanceof Error ? error.message : "Voice connection failed.",
        );
      } else {
        await attempt.transport.close();
      }
    }
  }

  private async fail(message: string): Promise<void> {
    const generation = this.generation;
    await this.stop();
    if (this.generation === generation + 1) this.options.status(message, true);
  }

  async stop(): Promise<void> {
    const generation = ++this.generation;
    const attempt = this.attempt;
    this.attempt = undefined;
    this.connected = false;
    attempt?.abort.abort();
    this.options.active(false);
    this.options.audioBlocked(false);
    this.options.status("Stopped.");
    if (attempt) {
      try {
        await attempt.transport.close();
      } catch {
        if (this.generation === generation) {
          this.options.status(
            "Could not finish voice cleanup. Close this tab to release the microphone.",
            true,
          );
        }
      }
    }
  }

  async mute(muted: boolean): Promise<void> {
    const attempt = this.attempt;
    if (!attempt) return;
    try {
      await attempt.transport.microphone(!muted);
      if (this.attempt !== attempt) await attempt.transport.close();
    } catch {
      if (this.attempt === attempt) {
        await this.fail(
          "Could not change the microphone state. Voice was stopped.",
        );
      }
    }
  }

  async startAudio(): Promise<void> {
    const attempt = this.attempt;
    try {
      await attempt?.transport.startAudio();
    } catch {
      if (this.attempt === attempt) {
        this.options.status(
          "Audio playback is blocked. Allow sound for this page, then select Enable audio.",
          true,
        );
      }
    }
  }
}

export class BrowserVoiceTransport implements VoiceTransport {
  private readonly room = new Room();
  private readonly audio = new Set<HTMLMediaElement>();
  private timer?: ReturnType<typeof globalThis.setTimeout>;
  private closed = false;

  async connect(session: VoiceSession, events: VoiceEvents): Promise<void> {
    const agentState = () => {
      const agent = [...this.room.remoteParticipants.values()].find((item) =>
        item.isAgent
      );
      if (!agent) return;
      clearTimeout(this.timer);
      const state = agent.attributes["lk.agent.state"];
      const labels: Record<string, string> = {
        initializing: "Assistant is getting ready...",
        listening: "Listening.",
        thinking: "Thinking...",
        speaking: "Speaking.",
      };
      events.status(labels[state] ?? "Assistant connected.");
      if (state === "listening") events.changed();
    };
    this.room
      .on(RoomEvent.TrackSubscribed, (track, _publication, participant) => {
        if (
          track.kind !== Track.Kind.Audio || !participant.isAgent || this.closed
        ) return;
        const element = track.attach();
        element.setAttribute("aria-hidden", "true");
        document.body.append(element);
        this.audio.add(element);
      })
      .on(RoomEvent.TrackUnsubscribed, (track) => {
        for (const element of track.detach()) {
          element.remove();
          this.audio.delete(element);
        }
      })
      .on(RoomEvent.ParticipantConnected, agentState)
      .on(RoomEvent.ParticipantAttributesChanged, agentState)
      .on(RoomEvent.ParticipantDisconnected, (participant) => {
        if (participant.isAgent) {
          events.failed(
            "The assistant disconnected. Start a new conversation.",
          );
        }
      })
      .on(RoomEvent.AudioPlaybackStatusChanged, () => {
        events.audioBlocked(!this.room.canPlaybackAudio);
      })
      .on(RoomEvent.ConnectionStateChanged, (state) => {
        if (state === ConnectionState.Reconnecting) {
          events.status("Reconnecting...");
        }
      })
      .on(RoomEvent.Disconnected, () => {
        events.failed(
          "Voice disconnected. Saved project records are unchanged; start again to resume.",
        );
      });
    await this.room.connect(session.server_url, session.participant_token);
    if (this.closed) {
      await this.room.disconnect(true);
      return;
    }
    events.status("Connected. Waiting for the assistant...");
    this.timer = globalThis.setTimeout(() => {
      events.failed(
        "The assistant did not join within 30 seconds. Check that the SDK agent is running, then retry.",
      );
    }, 30_000);
    agentState();
    events.audioBlocked(!this.room.canPlaybackAudio);
  }

  async microphone(enabled: boolean): Promise<void> {
    if (this.closed) return;
    await this.room.localParticipant.setMicrophoneEnabled(enabled);
    if (this.closed) {
      await this.room.localParticipant.setMicrophoneEnabled(false);
      await this.room.disconnect(true);
    }
  }

  async startAudio(): Promise<void> {
    await this.room.startAudio();
  }

  async close(): Promise<void> {
    this.closed = true;
    clearTimeout(this.timer);
    this.room.removeAllListeners();
    for (const element of this.audio) {
      element.pause();
      element.srcObject = null;
      element.remove();
    }
    this.audio.clear();
    await this.room.disconnect(true);
  }
}
