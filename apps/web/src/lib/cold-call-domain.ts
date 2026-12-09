import { createHash } from "node:crypto";
import { z } from "zod";
import type { CallPlaybook, CallPreparation, CallSegment, TranscriptImport } from "./cold-call-contract";
import type { TrackedProspect } from "./prospect-factory-crm-contract";

export const callScenarioSchema = z.object({ id: z.string().min(1).max(100), name: z.string().min(1).max(200), stage: z.string().max(200), conditions: z.string().max(2000), phrase: z.string().max(3000), question: z.string().max(1000), collect: z.array(z.string().max(500)).max(30), transitions: z.array(z.string().max(100)).max(30), outcomes: z.array(z.string().max(100)).max(30), evidence: z.array(z.string().max(2000)).max(30) }).strict();
export const callPlaybookSchema = z.object({ id: z.string().min(1).max(100), version: z.number().int().positive(), name: z.string().min(1).max(200), objective: z.string().max(3000), persona: z.string().max(2000), scenarios: z.array(callScenarioSchema).min(1).max(60), createdAt: z.string().datetime() }).strict().superRefine((p, ctx) => {
  const ids = p.scenarios.map(s => s.id);
  if (new Set(ids).size !== ids.length || p.scenarios.some(s => s.transitions.some(t => !ids.includes(t)))) ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Les identifiants doivent être uniques et les transitions doivent exister." });
});
export const callPreparationSchema = z.object({ objective: z.string().max(3000), opening: z.string().max(3000), questions: z.array(z.string().max(1000)).max(30), facts: z.array(z.object({ text: z.string().max(3000), source: z.string().max(2000) }).strict()).max(50), hypotheses: z.array(z.string().max(3000)).max(30), missing: z.array(z.string().max(1000)).max(30), nextStep: z.string().max(2000) }).strict();
export const callReviewSchema = z.object({ outcome: z.enum(["reached", "no_answer", "replied", "interested", "follow_up", "meeting_booked", "not_interested", "wrong_contact", "other", "do_not_contact"]), summary: z.string().max(10000), learned: z.string().max(10000), toConfirm: z.string().max(10000), nextAction: z.string().max(500), callbackAt: z.string().datetime({ offset: true }).nullable(), proposals: z.array(z.object({ id: z.string().min(1).max(200), field: z.enum(["verifiedTitle", "email", "phone", "organization", "tools", "pain", "responsible", "deadline", "phonePreference"]), value: z.string().min(1).max(2000), sourceSegmentIds: z.array(z.string().max(600)).max(30), sourceTexts: z.record(z.string().max(50000)).optional(), accepted: z.boolean() }).strict()).max(50), followUpDraft: z.string().max(10000) }).strict();
export const transcriptImportSchema = z.object({ format: z.enum(["text", "json", "srt", "vtt"]), text: z.string().min(1).max(700000), sourceId: z.string().min(1).max(200).optional(), eventId: z.string().max(300).optional(), meetingId: z.string().max(200).optional(), reconcile: z.boolean().optional() }).strict();

export function initialCallPreparation(prospect: TrackedProspect, opening: string, playbook?: Pick<CallPlaybook, "objective" | "scenarios">): CallPreparation {
  const questions = playbook ? [...new Set(playbook.scenarios.map(scenario => scenario.question.trim()).filter(Boolean))].slice(0, 5) : ["Comment préparez-vous votre reporting aujourd’hui ?", "Quels contrôles sont les plus importants pour vous ?", "Qui serait utile à associer à un échange ?"];
  return { objective: playbook?.objective || "Identifier le bon interlocuteur, vérifier la pertinence du sujet et convenir d’un rendez-vous ou d’un rappel.", opening, questions, facts: prospect.observations.filter(o => o.evidenceStatus === "observed").slice(0, 12).map(o => ({ text: o.statement, source: o.sourceUrl || `CRM observation ${o.id}` })), hypotheses: [...prospect.observations.filter(o => o.evidenceStatus === "hypothesis").map(o => o.statement), ...(prospect.research.offerHypothesis ? [prospect.research.offerHypothesis] : [])].slice(0, 12), missing: [prospect.research.nextVerification || "Vérifier le périmètre du contact et la pertinence du sujet."], nextStep: "Obtenir un accord explicite pour un rendez-vous ou un rappel." };
}

function milliseconds(value: string): number {
  const parts = value.replace(",", ".").split(":").map(Number);
  return Math.round(parts.reduce((total, part) => total * 60 + part, 0) * 1000);
}

export function parseCallTranscript(input: TranscriptImport): Omit<CallSegment, "id" | "sourceId" | "updatedAt">[] {
  const base = (text: string, externalId: string) => ({ externalId, text: text.trim(), startMs: null as number | null, endMs: null as number | null, speaker: null as string | null, speakerRole: "unknown" as CallSegment["speakerRole"], final: true });
  if (input.format === "text") return input.text.split(/\r?\n/).map(s => s.trim()).filter(Boolean).map((s, i) => {
    // Meetily text export uses a bracketed elapsed timestamp, optionally with
    // a diarization label. A label is never assumed to identify the prospect.
    const match=s.match(/^\[((?:\d{1,3}:)?\d{1,2}:\d{2}(?:[.,]\d{1,3})?)(?:\s+([^\]]+))?\]\s*(.*)$/);
    return match ? {...base(match[3],String(i)),startMs:milliseconds(match[1]),speaker:match[2]?.trim()||null} : base(s,String(i));
  });
  if (input.format === "srt" || input.format === "vtt") {
    return input.text.replace(/^WEBVTT[^\n]*\n/, "").split(/\r?\n\s*\r?\n/).flatMap((block, i) => {
      const lines = block.split(/\r?\n/), index = lines.findIndex(l => l.includes("-->"));
      if (index < 0) return [];
      const match = lines[index].match(/([\d:. ,]+)\s*-->\s*([\d:.,]+)/);
      if (!match) throw new Error("Horodatage de sous-titre invalide.");
      const text = lines.slice(index + 1).join(" ").replace(/<[^>]+>/g, "").trim();
      return text ? [{ ...base(text, lines[index - 1]?.trim() || String(i)), startMs: milliseconds(match[1].trim()), endMs: milliseconds(match[2].trim()) }] : [];
    });
  }
  const parsed = JSON.parse(input.text) as unknown;
  const record = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  const raw = Array.isArray(parsed) ? parsed : record?.segments ?? record?.transcripts;
  if (!Array.isArray(raw)) throw new Error("JSON attendu : tableau de segments ou objet {segments:[…]}.");
  return raw.map((value, i) => {
    const item = z.object({ id: z.union([z.string().max(200), z.number()]).optional(), externalId: z.string().max(200).optional(), text: z.string().max(50000), startMs: z.number().finite().nonnegative().nullable().optional(), endMs: z.number().finite().nonnegative().nullable().optional(), start_seconds: z.number().finite().nonnegative().nullable().optional(), end_seconds: z.number().finite().nonnegative().nullable().optional(), start: z.number().finite().nonnegative().nullable().optional(), end: z.number().finite().nonnegative().nullable().optional(), sourceTiming:z.record(z.union([z.string().max(100),z.number().finite()])).optional(), speaker: z.union([z.string().max(300), z.number()]).nullable().optional(), speakerRole: z.enum(["prospect", "salesperson", "unknown"]).optional(), final: z.boolean().optional() }).passthrough().parse(value);
    const sourceTiming={...(item.start==null?{}:{start:item.start}),...(item.end==null?{}:{end:item.end}),...item.sourceTiming};
    return { ...base(item.text, item.externalId ?? String(item.id ?? i)), startMs: item.startMs ?? (item.start_seconds == null ? null : item.start_seconds * 1000), endMs: item.endMs ?? (item.end_seconds == null ? null : item.end_seconds * 1000), ...(Object.keys(sourceTiming).length?{sourceTiming}:{}), speaker: item.speaker == null ? null : String(item.speaker), speakerRole: item.speakerRole ?? "unknown", final: item.final ?? true };
  });
}

export function transcriptFingerprint(input: TranscriptImport) { return createHash("sha256").update(JSON.stringify(input)).digest("hex"); }
