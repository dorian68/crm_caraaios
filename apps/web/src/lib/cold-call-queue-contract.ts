import type { CallSession } from "./cold-call-contract";

export type CallQueueStatus = "waiting" | "in_progress" | "done" | "skipped";
export type CallQueuePhone = { number: string; extension?: string; label: string };
export type CallQueueEntry = {
  id: string;
  prospectId: string;
  contactId: string;
  companyName: string;
  contactName: string;
  title: string | null;
  phone: string | null;
  /** Additional verified numbers grouped under the same contact, including named extensions. */
  phoneNumbers?: CallQueuePhone[];
  email: string | null;
  priority: "high" | "normal" | "low";
  position: number;
  status: CallQueueStatus;
  sessionId: string | null;
  revision: number;
  blocked: boolean;
  createdAt: string;
  updatedAt: string;
};
export type CallQueueState = { entries: CallQueueEntry[]; counts: Record<CallQueueStatus, number> };
export type CallQueueResult = CallQueueState & { entry: CallQueueEntry; session?: CallSession };
export type CallQueueAction = "move_up" | "move_down" | "skip" | "restore" | "launch" | "prioritize";
