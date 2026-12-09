"""ScrapeForge Short discovery, without LinkedIn credentials or email enrichment."""
from __future__ import annotations

from decimal import Decimal
from typing import Any

from . import harvest
from .models import Company, Contact, DiscoveryConfig

ACTOR_ID = "scrapeforge/linkedin-company-employees"
SHORT_MODE = "short"
# Pin the input contract verified by the real 19 October 2026 pilot.
BUILD = "1.0.5"


def build_actor_input(company: Company, config: DiscoveryConfig) -> dict[str, Any]:
    result = harvest.build_actor_input(company, config)
    result["profileScraperMode"] = SHORT_MODE
    return result


def start_run(client: Any, company: Company, config: DiscoveryConfig) -> dict[str, Any]:
    return client.actor(ACTOR_ID).start(
        run_input=build_actor_input(company, config), build=BUILD,
        max_items=config.max_profiles_per_company,
        max_total_charge_usd=Decimal(str(config.max_charge_per_company_usd)),
        timeout_secs=600, wait_for_finish=30,
    )


def parse_profiles(items: list[dict[str, Any]], company: Company, observed_at: str | None,
                   *, actor_input: dict[str, Any] | None = None) -> list[Contact]:
    # The recorded INPUT can corroborate numeric company aliases only when a
    # current position also explicitly names that company. searchedCompany by
    # itself never establishes employment. About stays in the untouched raw.
    companies = actor_input.get("companies", []) if actor_input else []
    return harvest.parse_profiles(items, company, observed_at,
                                  query_companies=companies, summary_as_headline=False)
