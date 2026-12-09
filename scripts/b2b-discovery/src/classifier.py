from __future__ import annotations

import json
import os
import re
from typing import Any

from .harvest import normalize
from .models import Company, Contact, RoleCandidate, RunMetrics


def _matches(text: str, terms: list[str]) -> str | None:
    for term in terms:
        pattern = r"(?<!\w)" + re.escape(normalize(term)) + r"(?!\w)"
        if re.search(pattern, text):
            return term
    return None


def classify(contacts: list[Contact], company: Company, config: dict[str, Any]) -> None:
    for contact in contacts:
        # Headline is fallback evidence and may contain former/multiple roles.
        text = normalize(contact.title or contact.headline)
        candidates: list[RoleCandidate] = []
        for key, persona in config.get("personas", {}).items():
            terms = persona.get("terms", [])
            match = _matches(text, terms)
            if not match:
                continue
            role = persona.get("buying_role", "INFLUENCER")
            score = int(persona.get("base_score", 65))
            confidence = .80 if contact.title else .52
            if contact.company_match_status != "current_position_match":
                confidence = min(confidence, .50)
                score -= 12
            if company.employee_count and company.employee_count >= 1000 and role == "DECISION_MAKER":
                if "manager" in text or "responsable" in text:
                    role, score = "CHAMPION", score - 8
            if _matches(text, ["global", "group", "groupe", "worldwide"]):
                if role == "CHAMPION":
                    score -= 4
            candidates.append(RoleCandidate(
                persona=key.upper(), buying_role=role, relevance_score=max(0, min(100, score)),
                confidence=confidence,
                reason=f"Intitulé compatible ({match}); rôle d'achat potentiel, à confronter au processus et aux signaux du compte.",
            ))
        # CEO/founder can be a sponsor candidate. They are never automatically champions.
        if _matches(text, ["chief executive officer", "ceo", "fondateur", "founder", "président directeur général", "pdg"]):
            candidates = [candidate for candidate in candidates if candidate.buying_role != "CHAMPION"]
            candidates.append(RoleCandidate(persona="EXECUTIVE_SPONSOR", buying_role="DECISION_MAKER",
                relevance_score=60 if company.employee_count and company.employee_count <= 50 else 35,
                confidence=.62 if contact.title else .42,
                reason="Sponsor exécutif possible; la taille et le besoin réel doivent justifier ce niveau. Aucun choix automatique comme point d'entrée."))
        if not candidates:
            candidates = [RoleCandidate(persona="OTHER", buying_role="OUT_OF_SCOPE", relevance_score=15,
                confidence=.45 if contact.title else .25,
                reason="Profil conservé; les informations disponibles ne prouvent pas son rôle dans le processus d'achat.")]
        candidates.sort(key=lambda row: row.relevance_score, reverse=True)
        contact.role_candidates = candidates
        chosen = candidates[0]
        contact.persona, contact.buying_role = chosen.persona, chosen.buying_role
        contact.relevance_score, contact.confidence = chosen.relevance_score, chosen.confidence
        contact.classification_reason = chosen.reason


def refine_ambiguous_with_llm(contacts: list[Contact], company: Company, config: dict[str, Any], metrics: RunMetrics) -> None:
    key = os.getenv("OPENAI_API_KEY")
    if not key:
        raise RuntimeError("--llm nécessite OPENAI_API_KEY; le classement déterministe reste disponible sans LLM.")
    model = os.getenv("OPENAI_MODEL", "").strip()
    if not model:
        raise RuntimeError("--llm nécessite OPENAI_MODEL configuré explicitement avec un modèle disponible dans votre compte API.")
    from openai import OpenAI
    indices = [i for i, row in enumerate(contacts) if row.confidence < .75 or len(row.role_candidates) > 1]
    if not indices:
        return
    allowed = {name.upper() for name in config.get("personas", {})} | {"OTHER", "EXECUTIVE_SPONSOR"}
    roles = {"DECISION_MAKER", "CHAMPION", "INFLUENCER", "END_USER", "GATEKEEPER", "OUT_OF_SCOPE"}
    batch_size = int(config.get("llm", {}).get("batch_size", 40))
    for offset in range(0, len(indices), batch_size):
        chunk = indices[offset:offset + batch_size]
        response = OpenAI(api_key=key).responses.create(
            model=model,
            instructions=("Classe les rôles B2B potentiels à partir des seules données fournies. Ne confirme ni emploi actuel, "
                "ni douleur, ni lien hiérarchique, ni champion engagé. Un CEO n'est jamais un champion automatique. "
                "Retourne JSON {contacts:[{index,persona,buying_role,relevance_score,confidence,reason}]}. "
                f"Personas: {sorted(allowed)}; buying_role: {sorted(roles)}. Tous les profils restent conservés."),
            input=json.dumps({"company": company.model_dump(), "persona_configuration": config.get("personas", {}),
                "contacts": [{"index": i, **contacts[i].model_dump(exclude={"source_indices"})} for i in chunk]}, ensure_ascii=False),
            text={"format": {"type": "json_object"}},
        )
        metrics.llm_api_calls += 1
        usage = getattr(response, "usage", None)
        metrics.llm_input_tokens += int(getattr(usage, "input_tokens", 0) or 0)
        metrics.llm_output_tokens += int(getattr(usage, "output_tokens", 0) or 0)
        try:
            rows = json.loads(response.output_text).get("contacts", [])
        except (ValueError, AttributeError):
            continue
        seen: set[int] = set()
        for row in rows:
            try:
                index = int(row["index"])
                if index not in chunk or index in seen or row.get("persona") not in allowed or row.get("buying_role") not in roles:
                    continue
                candidate = RoleCandidate(persona=row["persona"], buying_role=row["buying_role"],
                    relevance_score=row["relevance_score"], confidence=row["confidence"], reason=row["reason"])
                if candidate.buying_role == "CHAMPION" and _matches(normalize(contacts[index].title or contacts[index].headline), ["ceo", "chief executive officer", "founder", "fondateur", "pdg"]):
                    continue
                contact = contacts[index]
                contact.role_candidates.insert(0, candidate)
                contact.persona, contact.buying_role = candidate.persona, candidate.buying_role
                contact.relevance_score = candidate.relevance_score
                contact.confidence = min(candidate.confidence, .55) if contact.company_match_status != "current_position_match" else candidate.confidence
                contact.classification_reason = candidate.reason
                metrics.llm_classifications += 1
                seen.add(index)
            except (KeyError, ValueError, TypeError):
                continue
    if os.getenv("LLM_INPUT_USD_PER_1M_TOKENS") and os.getenv("LLM_OUTPUT_USD_PER_1M_TOKENS"):
        metrics.estimated_llm_cost = (metrics.llm_input_tokens * float(os.environ["LLM_INPUT_USD_PER_1M_TOKENS"])
            + metrics.llm_output_tokens * float(os.environ["LLM_OUTPUT_USD_PER_1M_TOKENS"])) / 1_000_000
