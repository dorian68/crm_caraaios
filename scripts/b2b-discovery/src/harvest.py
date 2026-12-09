from __future__ import annotations

import re
import unicodedata
from datetime import datetime
from decimal import Decimal
from typing import Any
from urllib.parse import urlparse

from .models import Company, Contact, DiscoveryConfig

ACTOR_ID = "harvestapi/linkedin-company-employees"
# Required input enum, not a reliable price quote: the pricing page lists $3/1k on Free/Starter.
SHORT_MODE = "Short ($4 per 1k)"


def create_apify_client(token: str) -> Any:
    from apify_client import ApifyClient
    # A lost response to a paid POST must remain uncertain, never silently start
    # another run through the SDK's default eight automatic retries.
    return ApifyClient(token, max_retries=0)


def normalize(value: str) -> str:
    text = unicodedata.normalize("NFKD", value.casefold())
    return re.sub(r"\s+", " ", "".join(c for c in text if not unicodedata.combining(c))).strip()


def linkedin_url(value: Any, kind: str) -> str | None:
    if not isinstance(value, str):
        return None
    try:
        url = urlparse(value)
        if url.hostname not in {"linkedin.com", "www.linkedin.com"} and not (url.hostname or "").endswith(".linkedin.com"):
            return None
        path = url.path.rstrip("/")
        if not path.lower().startswith("/" + kind + "/"):
            return None
        return "https://www.linkedin.com" + path
    except ValueError:
        return None


def build_actor_input(company: Company, config: DiscoveryConfig) -> dict[str, Any]:
    value = company.linkedin_company_url or company.company_name
    if company.linkedin_company_url and not linkedin_url(value, "company"):
        raise ValueError("L'URL entreprise doit être une URL LinkedIn /company/.")
    result: dict[str, Any] = {
        "profileScraperMode": SHORT_MODE,
        "companies": [value],
        "companyBatchMode": "one_by_one",
        "maxItems": config.max_profiles_per_company,
        "maxItemsPerCompany": config.max_profiles_per_company,
        "startPage": config.start_page,
        "takePages": config.take_pages,
    }
    # all_employees intentionally removes role filters; geographical filters stay explicit.
    if config.locations:
        result["locations"] = config.locations
    if config.mode == "personas":
        for key, values in (("jobTitles", config.job_titles), ("functionIds", config.function_ids),
                            ("seniorityLevelIds", config.seniority_ids)):
            if values:
                result[key] = values
    return result


def start_run(client: Any, company: Company, config: DiscoveryConfig) -> dict[str, Any]:
    # Provider infrastructure only: never reads a browser, LinkedIn account or li_at cookie.
    return client.actor(ACTOR_ID).start(
        run_input=build_actor_input(company, config),
        max_items=config.max_profiles_per_company,
        max_total_charge_usd=Decimal(str(config.max_charge_per_company_usd)),
        timeout_secs=600,
        wait_for_finish=30,
    )


def _positions(item: dict[str, Any]) -> list[dict[str, Any]]:
    value = item.get("currentPosition") or item.get("currentPositions") or []
    if isinstance(value, dict):
        value = [value]
    return [row for row in value if isinstance(row, dict) and _is_current_position(row)] if isinstance(value, list) else []


def _is_current_position(row: dict[str, Any]) -> bool:
    if row.get("current") is False or row.get("isCurrent") is False:
        return False
    end = row.get("endDate")
    if not end:
        return True  # Membership in a currentPosition field is itself a provider claim.
    if isinstance(end, dict):
        text = str(end.get("text") or "")
        if end.get("year") or end.get("month") or end.get("day"):
            return False
    else:
        text = str(end)
    return not text.strip() or normalize(text) in {"present", "current", "aujourd'hui", "actuellement"}


def _company_match_basis(position: dict[str, Any], company: Company, query_companies: list[Any]) -> str | None:
    actual_url = position.get("companyLinkedinUrl") or position.get("companyLinkedInUrl") or position.get("companyUrl")
    expected_url = linkedin_url(company.linkedin_company_url, "company")
    if expected_url and actual_url:
        actual = linkedin_url(actual_url, "company")
        if not actual:
            return None
        if actual.casefold() == expected_url.casefold():
            return "exact_company_url"
        actual_key, expected_key = actual.rsplit("/", 1)[-1], expected_url.rsplit("/", 1)[-1]
        # Basic results can carry /company/10608457 while the query was
        # /company/apify. Name equality alone cannot resolve a conflicting slug
        # or two different numeric IDs. Require the provider's exact query URL
        # and retain this weaker alias basis explicitly for review.
        query_matches = any((linkedin_url(value, "company") or "").casefold() == expected_url.casefold() for value in query_companies)
        exact_name = normalize(str(position.get("companyName") or "")) == normalize(company.company_name)
        numeric_alias = actual_key.isdecimal() != expected_key.isdecimal()
        provider_id = str(position.get("companyId") or "")
        consistent_id = not provider_id or not actual_key.isdecimal() or provider_id == actual_key
        if numeric_alias and query_matches and exact_name and consistent_id:
            return "numeric_alias_provider_query_and_exact_name"
        return None
    actual_name = str(position.get("companyName") or "")
    return "exact_company_name_no_conflicting_url" if actual_name and normalize(actual_name) == normalize(company.company_name) else None


def valid_observation_date(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
        return value if parsed.tzinfo is not None else None
    except ValueError:
        return None


def _current_experience(item: dict[str, Any]) -> list[dict[str, Any]]:
    result = []
    experience = item.get("experience") or []
    if not isinstance(experience, list):
        return result
    for row in experience:
        if not isinstance(row, dict):
            continue
        if row.get("isCurrent") is False or row.get("current") is False:
            continue
        end = row.get("endDate")
        text = str(end.get("text", "")) if isinstance(end, dict) else str(end or "")
        if row.get("isCurrent") is True or normalize(text) in {"present", "current", "aujourd'hui", "actuellement"}:
            result.append(row)
    return result


def parse_profiles(items: list[dict[str, Any]], company: Company, observed_at: str | None,
                   *, query_companies: list[Any] | None = None, summary_as_headline: bool = True) -> list[Contact]:
    """Retain every provider row. Ambiguous affiliation is labelled, never filtered."""
    contacts: list[Contact] = []
    for index, raw in enumerate(items):
        item = raw if isinstance(raw, dict) else {"provider_row": raw}
        meta = item.get("_meta") if isinstance(item.get("_meta"), dict) else {}
        query = meta.get("query") if isinstance(meta.get("query"), dict) else {}
        source_query = query.get("currentCompanies", [])
        source_query = source_query if isinstance(source_query, list) else []
        source_query = source_query or query_companies or []
        positions = _positions(item)
        matches = [(row, basis) for row in positions if (basis := _company_match_basis(row, company, source_query))]
        if not matches:
            matches = [(row, basis) for row in _current_experience(item) if (basis := _company_match_basis(row, company, source_query))]
        match_status = "current_position_match" if matches else ("different_current_company" if positions else "uncertain")
        def text(*values: Any) -> str:
            return next((value.strip() for value in values if isinstance(value, str) and value.strip()), "")
        title = next((value for row, _ in matches if (value := text(row.get("position"), row.get("title"), row.get("jobTitle")))), "")
        name = text(item.get("fullName"), item.get("name")) or " ".join(
            text(item.get(key)) for key in ("firstName", "lastName")).strip()
        anonymous = normalize(name) in {"linkedin member", "membre linkedin", "anonymous linkedin member", "anonymous", "anonyme"}
        if anonymous:
            name = ""
        profile_url = linkedin_url(item.get("linkedinUrl") or item.get("linkedin_url") or item.get("profileUrl"), "in")
        if not profile_url and item.get("publicIdentifier"):
            identifier = str(item["publicIdentifier"])
            if re.fullmatch(r"[\w.-]+", identifier):
                profile_url = "https://www.linkedin.com/in/" + identifier
        location = item.get("location", "")
        if isinstance(location, dict):
            parsed = location.get("parsed") if isinstance(location.get("parsed"), dict) else {}
            location = text(location.get("linkedinText"), parsed.get("text"))
        contacts.append(Contact(
            company_name=company.company_name, name=name, title=title,
            headline=text(item.get("headline"), item.get("summary") if summary_as_headline else None),
            current_positions=positions,
            linkedin_url=profile_url, provider_id=str(item.get("id") or "") or None,
            location=text(location), company_match_status=match_status,
            company_match_basis=matches[0][1] if matches else "not_established",
            employment_status="current_employee" if matches else "uncertain",
            identity_status="anonymous_provider_placeholder" if anonymous else ("named" if name else "unknown"),
            source_index=index, source_indices=[index],
            observed_at=valid_observation_date(meta.get("scrapedAt")) or valid_observation_date(observed_at),
            observation_date_source="provider_scraped_at" if valid_observation_date(meta.get("scrapedAt")) else ("supplied_source_date" if valid_observation_date(observed_at) else "unknown"),
        ))
    return contacts


def estimated_cost(profiles_received: int, config: DiscoveryConfig, starts: int = 1) -> float:
    return round(starts * config.actor_start_price_usd + profiles_received * config.profile_price_per_1000_usd / 1000, 8)


def actual_cost(run: dict[str, Any]) -> float | None:
    value = run.get("usageTotalUsd")
    if isinstance(value, (int, float)) and not isinstance(value, bool) and value >= 0:
        return float(value)
    return None


def event_cost(run: dict[str, Any]) -> float | None:
    counts = run.get("chargedEventCounts")
    pricing_info = run.get("pricingInfo") if isinstance(run.get("pricingInfo"), dict) else {}
    per_event = pricing_info.get("pricingPerEvent") if isinstance(pricing_info.get("pricingPerEvent"), dict) else {}
    pricing = per_event.get("actorChargeEvents", {})
    if not isinstance(counts, dict) or not isinstance(pricing, dict) or not counts:
        return None
    total = Decimal("0")
    for key, count in counts.items():
        event = pricing.get(key, {})
        price = event.get("eventPriceUsd") if isinstance(event, dict) else None
        if not isinstance(count, (int, float)) or isinstance(count, bool) or count < 0:
            return None
        if not count:
            continue
        if not isinstance(price, (int, float)) or isinstance(price, bool) or price < 0:
            return None
        total += Decimal(str(count)) * Decimal(str(price))
    return float(total)


def receipt_is_final(run: dict[str, Any], profiles_received: int) -> bool:
    """A terminal response alone can still contain unsettled charges.

    Require a later read (at least ten seconds after finish), all returned
    Basic profiles charged, and an exact reconciliation of event prices.
    Missing evidence stays explicitly provisional, including local replays.
    """
    receipt = run.get("_receipt") if isinstance(run.get("_receipt"), dict) else {}
    read_at = valid_observation_date(receipt.get("read_at"))
    finished = run.get("finishedAt")
    finished = finished.isoformat() if isinstance(finished, datetime) else valid_observation_date(finished)
    total, charged = actual_cost(run), event_cost(run)
    if run.get("status") not in {"SUCCEEDED", "ABORTED", "TIMED-OUT", "FAILED"} or not read_at or not finished:
        return False
    delay = (datetime.fromisoformat(read_at.replace("Z", "+00:00")) - datetime.fromisoformat(finished.replace("Z", "+00:00"))).total_seconds()
    counts = run.get("chargedEventCounts", {})
    return bool(delay >= 10 and total is not None and charged is not None
                and abs(total - charged) < .00000001 and counts.get("short-profile", 0) >= profiles_received)
