import { describe, expect, it } from "vitest";
import { MeetilyConnectorClient, meetilyDisconnectedStatus, meetilySyncInterval, meetilyTranscriptImport, type MeetilySyncSnapshot } from "./cold-call-meetily-client";

const snapshot: MeetilySyncSnapshot = {
  sessionId: "simulation-call-a", meetingId: "simulation-meeting-a", eventId: "simulation-event", fullSnapshot: true,
  segments: [{ id: "1", text: "Conversation simulée", startMs: null, endMs: null, speaker: null, speakerRole: "unknown" }],
  summary: { status: "pending", result: null, regenerationFailed: false }, recording: { state: "idle", activeMeetingId: null, observedAt: "2026-10-25T12:00:00Z" }, synchronizedAt: "2026-10-25T12:00:00Z"
};
describe("Meetily browser boundary", () => {
  it("explains transport failure with a concrete recovery action", () => {
    expect(meetilyDisconnectedStatus("Failed to fetch", true)).toMatchObject({ connection: "interrupted", message: expect.stringContaining("Vérifiez qu’il est démarré sur ce PC") });
  });
  it("rejects a snapshot from a previous call before creating a CRM mutation", () => {
    expect(() => meetilyTranscriptImport(snapshot, "simulation-call-b", snapshot.meetingId)).toThrow(/autre session/);
    expect(() => meetilyTranscriptImport(snapshot, snapshot.sessionId, "simulation-meeting-b")).toThrow(/autre session/);
    expect(meetilyTranscriptImport(snapshot, snapshot.sessionId, snapshot.meetingId)).toMatchObject({ sourceId: "meetily:simulation-meeting-a", reconcile: true, eventId: "simulation-event" });
  });
  it("never keeps a recording lamp active when bridge transport is lost", () => {
    expect(meetilyDisconnectedStatus("Interruption simulée", true)).toMatchObject({ connection: "interrupted", recording: { state: "unknown", observedAt: null } });
  });
  it("keeps Community provenance while invalidating all capture capabilities on transport loss", () => {
    const previous = { ...meetilyDisconnectedStatus("Simulation"), connection: "connected" as const, backend: "community_local" as const, syncIntervalMs: 1_000, recording: { state: "recording", activeMeetingId: "community:simulation:meeting", observedAt: "2026-10-25T12:00:00Z" } };
    const next = meetilyDisconnectedStatus("Interruption simulée", true, previous);
    expect(next).toMatchObject({ backend: "community_local", connection: "interrupted", syncIntervalMs: 1_000, recording: { state: "unknown", observedAt: null }, capabilities: { start: false, pause: false, resume: false, stop: false } });
  });
  it("uses Community's observed file cadence while bounding malformed scheduling hints", () => {
    expect(meetilySyncInterval({ backend: "community_local" })).toBe(1_000);
    expect(meetilySyncInterval({ backend: "pro_automation" })).toBe(5_000);
    expect(meetilySyncInterval({ backend: "community_local", syncIntervalMs: NaN })).toBe(1_000);
    expect(meetilySyncInterval({ syncIntervalMs: 0 })).toBe(1_000);
    expect(meetilySyncInterval({ syncIntervalMs: 600_000 })).toBe(30_000);
  });
  it("preserves opaque Community meeting identities instead of guessing from titles or newest records", () => {
    const community = { ...snapshot, meetingId: "community:simulation-install:meeting-a" };
    expect(meetilyTranscriptImport(community, community.sessionId, community.meetingId)).toMatchObject({ meetingId: community.meetingId, sourceId: `meetily:${community.meetingId}` });
    expect(() => meetilyTranscriptImport(community, community.sessionId, "simulation-meeting-a")).toThrow(/autre session/);
  });
  it("refuses remote connector locations and credentials in URLs", () => {
    expect(() => new MeetilyConnectorClient("https://example.test", "simulation-token")).toThrow(/127.0.0.1/);
    expect(() => new MeetilyConnectorClient("http://token@127.0.0.1:8791", "simulation-token")).toThrow(/127.0.0.1/);
  });
});
