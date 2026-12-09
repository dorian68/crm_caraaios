import type { ProspectContact, TrackedProspect } from "./prospect-factory-crm-contract";

export type CrmContactPresentation = {
  contact: ProspectContact | null;
  mode: "selected" | "single" | "multiple" | "legacy" | "none";
  name: string;
  email: string | null;
  phone: string | null;
  jobTitle: string | null;
  count: number;
};

/** Keep the identity and coordinates of one person together; ordering is not selection. */
export function crmContactPresentation(prospect: TrackedProspect, selectedContactId?: string | null): CrmContactPresentation {
  const count = prospect.contacts.length + Number(Boolean(prospect.legacyContact));
  const selected = selectedContactId ? prospect.contacts.find(contact => contact.id === selectedContactId) : null;
  const contact = selected ?? (count === 1 ? prospect.contacts[0] : null);
  if (contact) return {
    contact, count, mode: selected ? "selected" : "single", name: contact.name,
    email: contact.email, phone: contact.phone, jobTitle: contact.verifiedTitle ?? contact.inputTitle
  };
  if (count > 1) return { contact: null, count, mode: "multiple", name: `${count} contacts`, email: null, phone: null, jobTitle: null };
  if (prospect.legacyContact) return {
    contact: null, count, mode: "legacy", name: prospect.legacyContact.name,
    email: prospect.legacyContact.email, phone: prospect.legacyContact.phone, jobTitle: prospect.legacyContact.title
  };
  return { contact: null, count: 0, mode: "none", name: "À identifier", email: null, phone: null, jobTitle: null };
}

export function crmNextActionIsOverdue(prospect: TrackedProspect, referenceTime = Date.now()): boolean {
  if (["won", "lost", "disqualified"].includes(prospect.qualification.status)) return false;
  const deadline = prospect.qualification.nextActionAt ? Date.parse(prospect.qualification.nextActionAt) : NaN;
  return Number.isFinite(deadline) && deadline < referenceTime;
}
