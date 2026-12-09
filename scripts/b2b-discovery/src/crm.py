from __future__ import annotations

import hashlib
import json
import os
from typing import Any

import httpx

from .models import Company, Contact


def stable_key(*values: Any) -> str:
    digest = hashlib.sha256(json.dumps(values, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
    return "b2b-harvest-" + digest[:48]


def safe_error(error: Exception) -> str:
    text = str(error)
    for key in ("APIFY_API_TOKEN", "OPENAI_API_KEY", "CARAAIOS_AUTH_HEADER", "CARAAIOS_MCP_AUTH_TOKEN"):
        secret = os.getenv(key)
        if secret:
            text = text.replace(secret, "[secret masqué]")
    return text[:2000]


def _rpc_result(response: httpx.Response) -> dict[str, Any]:
    response.raise_for_status()
    if response.headers.get("content-type", "").startswith("text/event-stream"):
        messages = []
        # SSE uses CR/LF delimiters. str.splitlines() also splits legitimate
        # Unicode U+2028/U+2029 characters inside a JSON string.
        for line in response.text.replace("\r\n", "\n").replace("\r", "\n").split("\n"):
            if line.startswith("data:"):
                messages.append(json.loads(line[5:].strip()))
        value = next((item for item in reversed(messages) if "result" in item or "error" in item), {})
    else:
        value = response.json()
    if "error" in value:
        raise RuntimeError(str(value["error"].get("message", "MCP RPC error")))
    if "result" not in value:
        raise RuntimeError("Réponse MCP sans résultat JSON-RPC.")
    return value["result"]


class CrmClient:
    """Small Streamable HTTP MCP client; all business writes use canonical tools."""
    def __init__(self, url: str | None = None):
        self.url = url or os.getenv("CARAAIOS_MCP_URL", "http://127.0.0.1:3100/mcp")
        headers = {"accept": "application/json, text/event-stream", "content-type": "application/json"}
        auth = os.getenv("CARAAIOS_AUTH_HEADER")
        if not auth and os.getenv("CARAAIOS_MCP_AUTH_TOKEN"):
            auth = "Bearer " + os.environ["CARAAIOS_MCP_AUTH_TOKEN"]
        if auth:
            headers["authorization"] = auth
        self.client = httpx.Client(headers=headers, timeout=90)
        self.counter = 0
        self.initialized = False

    def initialize(self) -> None:
        if self.initialized:
            return
        response = self.client.post(self.url, json={"jsonrpc": "2.0", "id": 0, "method": "initialize",
            "params": {"protocolVersion": "2025-03-26", "capabilities": {},
                       "clientInfo": {"name": "caraaios-b2b-process-python", "version": "1.0.0"}}})
        result = _rpc_result(response)
        if response.headers.get("mcp-session-id"):
            self.client.headers["mcp-session-id"] = response.headers["mcp-session-id"]
        self.client.headers["mcp-protocol-version"] = result.get("protocolVersion", "2025-03-26")
        self.client.post(self.url, json={"jsonrpc": "2.0", "method": "notifications/initialized"}).raise_for_status()
        self.initialized = True

    def call(self, name: str, arguments: dict[str, Any]) -> dict[str, Any]:
        self.initialize()
        self.counter += 1
        result = _rpc_result(self.client.post(self.url, json={"jsonrpc": "2.0", "id": self.counter,
            "method": "tools/call", "params": {"name": name, "arguments": arguments}}))
        if result.get("isError"):
            text = next((item.get("text", "") for item in result.get("content", []) if item.get("type") == "text"), "Erreur MCP")
            raise RuntimeError(text)
        if isinstance(result.get("structuredContent"), dict):
            return result["structuredContent"]
        text = next((item.get("text", "") for item in result.get("content", []) if item.get("type") == "text"), "{}")
        return json.loads(text)

    def close(self) -> None:
        self.client.close()


def map_payload(company: Company, contacts: list[Contact], run: dict[str, Any], observed_at: str | None,
                source_reference: str | None = None, provider: str = "harvest") -> dict[str, Any]:
    if not company.company_id:
        raise ValueError("company_id CRM requis pour importer la source; résoudre l'entreprise avant l'écriture.")
    run_id = str(run.get("id") or "")
    dataset_id = str(run.get("defaultDatasetId") or "")
    provider_name = "ScrapeForge" if provider == "scrapeforge" else "HarvestAPI"
    from .providers import provider_module
    actor = provider_module(provider).ACTOR_ID
    source_ref = (f"https://console.apify.com/actors/runs/{run_id}" if run_id else
                  source_reference or f"{provider_name} source locale — run fournisseur inconnu")
    people = []
    for contact in contacts:
        if not contact.name:
            continue  # Raw row remains retained in manifest; explicit unimportable_name_count.
        person: dict[str, Any] = {
            "name": contact.name, "evidence_type": "observed", "employment_status": contact.employment_status,
            "notes": (f"Source {provider_name}; Actor {actor}; run {run_id or 'inconnu'}; dataset {dataset_id}; profil(s) {contact.source_indices}. "
                f"Correspondance entreprise: {contact.company_match_status}. Headline fournie: {contact.headline}. "
                f"Fondement du rapprochement: {contact.company_match_basis}. "
                f"Date observée: {contact.observed_at or 'inconnue'} ({contact.observation_date_source}). "
                f"Classement commercial potentiel: {contact.persona}/{contact.buying_role}, score {contact.relevance_score}, "
                f"confiance {contact.confidence}; {contact.classification_reason}")[:10000],
            "notes_evidence_type": "inferred",
            "evidence": {"locator": f"{source_ref} dataset:{dataset_id} rows:{contact.source_indices}",
                         "excerpt": (contact.name + (" — " + contact.title if contact.title else ""))[:5000]},
        }
        if contact.title:
            person["title_raw"] = contact.title[:1000]
        if contact.linkedin_url:
            person["linkedin_url"] = contact.linkedin_url
        if contact.location:
            person["location"] = contact.location[:500]
        if contact.employment_status == "current_employee":
            person["employment_evidence_type"] = "observed"
        people.append(person)
    source = {"source_type": "other", "source_reference": source_ref}
    if observed_at:
        source["observed_at"] = observed_at
    return {"company_id": company.company_id,
            "source": source,
            "people": people, "relationships": [], "buying_committee": [], "hypotheses": []}


def import_map(client: Any, payload: dict[str, Any], *, apply: bool = False) -> dict[str, Any]:
    """Validate every chunk first. Idempotent application never silently ignores conflicts."""
    previews, applied = [], []
    people = payload["people"]
    for offset in range(0, len(people), 300):
        chunk = {**payload, "people": people[offset:offset + 300]}
        chunk["idempotency_key"] = stable_key(payload["company_id"], payload["source"], offset, chunk["people"])
        previews.append((chunk, client.call("crm_import_company_map", {**chunk, "dry_run": True})))
    if any(any(result.get("summary", {}).get(key, 0) for key in ("errors", "conflicts", "organization_errors")) for _, result in previews):
        return {"stage": "import_review_required", "previews": [result for _, result in previews], "imports": []}
    if not apply:
        return {"stage": "source_import_preview", "previews": [result for _, result in previews], "imports": []}
    for chunk, _ in previews:
        result = client.call("crm_import_company_map", chunk)
        applied.append(result)
        if any(result.get("summary", {}).get(key, 0) for key in ("errors", "conflicts", "organization_errors")):
            return {"stage": "import_review_required", "previews": [result for _, result in previews], "imports": applied}
    verified = client.call("crm_get_company_map", {"company_id": payload["company_id"], "include_people": True})
    contact_ids = {person.get("contact_id") for result in applied for person in result.get("people", []) if person.get("contact_id")}
    for contact_id in contact_ids:
        contact = client.call("crm_get_contact", {"company_id": payload["company_id"], "contact_id": contact_id})
        if (contact.get("result") or {}).get("contact", {}).get("id") != contact_id:
            raise RuntimeError("Readback CRM : contact importé introuvable.")
    return {"stage": "awaiting_analysis", "previews": [result for _, result in previews], "imports": applied, "readback": verified}


def split_strategy(body: str, limit: int = 9500) -> list[str]:
    parts, current = [], ""
    for paragraph in body.split("\n\n"):
        if len(paragraph) > limit:
            raise ValueError("Paragraphe de stratégie >9500 caractères; répartir ce paragraphe sans tronquer l'analyse.")
        if current and len(current) + len(paragraph) + 2 > limit:
            parts.append(current)
            current = ""
        current += ("\n\n" if current else "") + paragraph
    if current.strip():
        parts.append(current)
    return parts


def validate_analysis(analysis: dict[str, Any]) -> None:
    if not analysis.get("company_id") or not str(analysis.get("strategy_markdown", "")).strip():
        raise ValueError("Analyse: company_id et strategy_markdown complets sont requis.")
    for item in analysis.get("drafts", []):
        draft = item.get("draft", item)
        if draft.get("channel", "email") == "email" and len(str(draft.get("body", "")).split()) >= 100:
            raise ValueError("Chaque cold email doit faire moins de 100 mots, salutation et signature incluses.")
        if not draft.get("contact_id"):
            raise ValueError("Chaque brouillon doit cibler un contact_id CRM existant.")
    if analysis.get("outcome", "needs_enrichment") == "ready" and not analysis.get("drafts"):
        if not analysis.get("revalidated_draft_ids"):
            raise ValueError("Un compte ready exige au moins un brouillon de contact; aucun email n'est généré automatiquement.")
    from urllib.parse import urlparse
    for value in analysis.get("source_urls", []):
        if not isinstance(value, str) or len(value) > 2048 or urlparse(value).scheme not in {"http", "https"}:
            raise ValueError("Chaque référence de stratégie doit être une URL HTTP/HTTPS de 2048 caractères maximum.")


def _verify_ids(client: Any, tool: str, key: str, company_id: str, expected: list[str]) -> list[dict[str, Any]]:
    pages, found, offset = [], set(), 0
    while True:
        result = client.call(tool, {"company_id": company_id, "limit": 100, "offset": offset})
        pages.append(result)
        page = result.get(key, {})
        rows = page.get("items", [])
        found.update(row.get("id") for row in rows)
        if set(expected) <= found:
            return pages
        if not page.get("has_more") or not rows:
            raise RuntimeError(f"Readback CRM incomplet : artefacts {key} absents, arrêt avant clôture du job.")
        offset += len(rows)


def apply_analysis(client: Any, analysis: dict[str, Any], job_id: str | None = None) -> dict[str, Any]:
    """Persist a sourced skill-authored analysis; no scraping/research invention or sending."""
    validate_analysis(analysis)
    company_id = analysis["company_id"]
    parts = split_strategy(analysis["strategy_markdown"])
    urls = list(dict.fromkeys(analysis.get("source_urls", [])))
    # The canonical metadata limit is ten URLs per note. Preserve every source
    # in numbered bibliography notes instead of silently discarding URLs 11+.
    strategy_parts = [(body, urls[:10]) for body in parts]
    for offset in range(0, len(urls), 10):
        references = urls[offset:offset + 10]
        bibliography = "### Sources de l'analyse\n\n" + "\n\n".join("- " + url for url in references)
        for body in split_strategy(bibliography):
            contained = [url for url in references if url in body]
            strategy_parts.append((body, contained))
    note_ids, signal_ids, draft_ids = [], [], []
    for index, (body, references) in enumerate(strategy_parts):
        note = {"title": (analysis.get("strategy_title", "Qualification B2B Caraaios") + f" — {index + 1}/{len(strategy_parts)}")[:240],
                "body": body, "source_urls": references,
                "idempotency_key": stable_key(company_id, job_id, "strategy", index, body)}
        result = client.call("crm_add_company_strategy_note", {"company_id": company_id, "note": note})
        note_ids.append(result["note"]["id"])
    signal_by_key = {}
    for index, item in enumerate(analysis.get("signals", [])):
        signal = item.get("signal", item)
        result = client.call("crm_upsert_company_signal", {"company_id": company_id, "signal": signal,
            "idempotency_key": stable_key(company_id, job_id, "signal", signal)})
        signal_ids.append(result["signal"]["id"])
        signal_by_key[str(item.get("key", index))] = result["signal"]["id"]
    for item in analysis.get("targets", []):
        target = {"icp_id": None, "rationale": "", "verification_question": "", **item}
        target["idempotency_key"] = stable_key(company_id, job_id, "target", target)
        client.call("crm_set_company_strategy_target", {"company_id": company_id, "target": target})
    for item in analysis.get("drafts", []):
        draft = {"icp_id": None, "persona_id": None, "opportunity_id": None, "channel": "email", "status": "draft",
                 "angle": "", "subject": "", "call_to_action": "", "signal_ids": [], **item.get("draft", item)}
        refs = item.get("signal_keys", [])
        draft.pop("signal_keys", None)
        if refs:
            draft["signal_ids"] = list(dict.fromkeys(draft["signal_ids"] + [signal_by_key[str(key)] for key in refs]))
        client.call("crm_get_outreach_context", {"company_id": company_id, "contact_id": draft["contact_id"]})
        result = client.call("crm_upsert_outreach_draft", {"company_id": company_id, "draft": draft,
            "idempotency_key": stable_key(company_id, job_id, "draft", draft)})
        draft_ids.append(result["draft"]["id"])
    # Read back the actual stored records, not only successful response envelopes.
    revalidated_signal_ids = list(dict.fromkeys(analysis.get("revalidated_signal_ids", [])))
    revalidated_draft_ids = list(dict.fromkeys(analysis.get("revalidated_draft_ids", [])))
    readback = {"strategy": _verify_ids(client, "crm_get_company_strategy", "strategy", company_id, note_ids),
                "signals": _verify_ids(client, "crm_get_company_signals", "signals", company_id, signal_ids + revalidated_signal_ids),
                "drafts": _verify_ids(client, "crm_list_outreach_drafts", "drafts", company_id, draft_ids + revalidated_draft_ids)}
    completion = {"outcome": analysis.get("outcome", "needs_enrichment"), "strategy_note_ids": note_ids,
        "signal_ids": list(dict.fromkeys(signal_ids + revalidated_signal_ids)),
        "draft_ids": list(dict.fromkeys(draft_ids + revalidated_draft_ids)),
        "revalidated_signal_ids": revalidated_signal_ids, "revalidated_draft_ids": revalidated_draft_ids,
        "no_signal_reason": analysis.get("no_signal_reason", ""), "limitations": analysis.get("limitations", ""),
        "next_verification": analysis.get("next_verification", ""),
        "sponsor_not_identified_reason": analysis.get("sponsor_not_identified_reason", "")}
    result = {"completion": completion, "readback": readback}
    if job_id:
        result["job"] = client.call("crm_complete_b2b_enrichment_company", {"job_id": job_id,
            "company_id": company_id, "completion": completion})
    return result
