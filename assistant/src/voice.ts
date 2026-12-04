import {
  RoomAgentDispatch,
  RoomConfiguration,
  TrackSource,
} from "@livekit/protocol";
import { AccessToken } from "livekit-server-sdk";
import type { VoiceConfig } from "./config.ts";
import { HttpError, requireRevision, requireText } from "./errors.ts";
import type { Projects } from "./projects.ts";

export interface VoiceSession {
  server_url: string;
  participant_token: string;
  project: { id: string; title: string; revision: number };
}

export async function createVoiceSession(
  config: VoiceConfig | undefined,
  projects: Projects,
  body: Record<string, unknown>,
): Promise<VoiceSession> {
  if (
    Object.keys(body).some((key) =>
      !["projectId", "expectedRevision"].includes(key)
    )
  ) {
    throw new HttpError(400, "invalid_input", "Unexpected voice-session field");
  }
  const id = requireText(body.projectId, "projectId", 36);
  const revision = requireRevision(body.expectedRevision);
  if (!config) {
    throw new HttpError(
      503,
      "voice_unavailable",
      "Voice is not configured. Project and source management remain available.",
    );
  }
  const project = await projects.detail(id);
  if (project.status !== "open") {
    throw new HttpError(
      409,
      "project_closed",
      "Choose an open project for voice",
    );
  }
  if (project.revision !== revision) {
    throw new HttpError(
      409,
      "revision_conflict",
      "Project changed; refresh before starting voice",
      { currentRevision: project.revision },
    );
  }
  const room = crypto.randomUUID();
  const identity = crypto.randomUUID();
  const token = new AccessToken(config.apiKey, config.apiSecret, {
    identity,
    ttl: 300,
  });
  token.addGrant({
    room,
    roomJoin: true,
    roomCreate: false,
    roomList: false,
    roomAdmin: false,
    roomRecord: false,
    ingressAdmin: false,
    canPublish: true,
    canPublishSources: [TrackSource.MICROPHONE],
    canPublishData: false,
    canSubscribe: true,
    canUpdateOwnMetadata: false,
  });
  token.roomConfig = new RoomConfiguration({
    emptyTimeout: 30,
    departureTimeout: 30,
    agents: [
      new RoomAgentDispatch({
        agentName: config.agentName,
        deployment: config.deployment,
        metadata: JSON.stringify({
          projectId: id,
          participantIdentity: identity,
        }),
      }),
    ],
  });
  const participantToken = await token.toJwt();
  const { activeProject } = await projects.select(id);
  if (activeProject.revision !== revision) {
    throw new HttpError(
      409,
      "revision_conflict",
      "Project changed during voice setup; refresh before retrying",
      { currentRevision: activeProject.revision },
    );
  }
  return {
    server_url: config.url,
    participant_token: participantToken,
    project: {
      id: activeProject.id,
      title: activeProject.title,
      revision: activeProject.revision,
    },
  };
}
