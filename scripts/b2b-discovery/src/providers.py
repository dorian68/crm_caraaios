"""Explicit provider selection; no hidden fallback or second paid source."""
from __future__ import annotations

from typing import Any

from . import harvest, scrapeforge
from .models import Company, Contact, DiscoveryConfig


def provider_module(provider: str):
    if provider == "harvest":
        return harvest
    if provider == "scrapeforge":
        return scrapeforge
    raise ValueError("Provider inconnu : choisir harvest ou scrapeforge.")


def actor_id(config: DiscoveryConfig) -> str:
    return provider_module(config.provider).ACTOR_ID


def build_actor_input(company: Company, config: DiscoveryConfig) -> dict[str, Any]:
    return provider_module(config.provider).build_actor_input(company, config)


def start_run(client: Any, company: Company, config: DiscoveryConfig) -> dict[str, Any]:
    return provider_module(config.provider).start_run(client, company, config)


def parse_profiles(items: list[dict[str, Any]], company: Company, observed_at: str | None,
                   config: DiscoveryConfig, actor_input: dict[str, Any] | None = None) -> list[Contact]:
    if config.provider == "scrapeforge":
        return scrapeforge.parse_profiles(items, company, observed_at, actor_input=actor_input)
    return harvest.parse_profiles(items, company, observed_at)
