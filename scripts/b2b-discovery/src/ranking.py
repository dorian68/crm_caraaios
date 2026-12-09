from __future__ import annotations

from .models import Contact


def deduplicate_and_rank(contacts: list[Contact]) -> tuple[list[Contact], int]:
    """Only exact provider/profile identities are merged; no title/persona selection."""
    unique: dict[str, Contact] = {}
    duplicates = 0
    for contact in contacts:
        key = (contact.linkedin_url or "").casefold().rstrip("/")
        key = key or ("provider:" + contact.provider_id if contact.provider_id else "row:" + str(contact.source_index))
        if key in unique:
            duplicates += 1
            previous = unique[key]
            previous.source_indices = sorted(set(previous.source_indices + contact.source_indices))
            # Prefer explicit current-position evidence, while all raw rows stay in the manifest.
            if previous.company_match_status != "current_position_match" and contact.company_match_status == "current_position_match":
                contact.source_indices = previous.source_indices
                unique[key] = contact
            continue
        unique[key] = contact
    for contact in unique.values():
        bonus = {"CHAMPION": 8, "INFLUENCER": 3, "GATEKEEPER": 0, "DECISION_MAKER": -2, "END_USER": 0, "OUT_OF_SCOPE": 0}.get(contact.buying_role, 0)
        contact.ranking_score = round(contact.relevance_score + bonus + 5 * contact.confidence, 2)
    return sorted(unique.values(), key=lambda row: (-row.ranking_score, row.name.casefold())), duplicates
