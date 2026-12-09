from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


class Company(BaseModel):
    company_name: str = Field(min_length=1)
    company_id: str | None = None
    linkedin_company_url: str | None = None
    website: str | None = None
    country: str = ""
    employee_count: int | None = Field(default=None, ge=0)

    @model_validator(mode="before")
    @classmethod
    def csv_empty_cells(cls, value: Any) -> Any:
        if isinstance(value, dict):
            value = {key: (None if item == "" and key not in {"company_name", "country"} else item)
                     for key, item in value.items()}
        return value


class DiscoveryConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")
    provider: Literal["harvest", "scrapeforge"] = "harvest"
    mode: Literal["personas", "all_employees"] = "personas"
    job_titles: list[str] = Field(default_factory=list, max_length=50)
    locations: list[str] = Field(default_factory=list, max_length=50)
    function_ids: list[str] = Field(default_factory=list, max_length=50)
    seniority_ids: list[str] = Field(default_factory=list, max_length=50)
    max_profiles_per_company: int = Field(default=100, ge=1, le=2500)
    start_page: int = Field(default=1, ge=1, le=100)
    take_pages: int = Field(default=4, ge=1, le=100)
    max_charge_per_company_usd: float = Field(default=0.50, ge=0.05)
    profile_price_per_1000_usd: float = Field(default=3.0, ge=0)
    actor_start_price_usd: float = Field(default=0.02, ge=0)

    @model_validator(mode="before")
    @classmethod
    def provider_rate(cls, value: Any) -> Any:
        if isinstance(value, dict) and value.get("provider") == "scrapeforge":
            value = {"profile_price_per_1000_usd": 4.0, **value}
        return value

    @model_validator(mode="after")
    def bounded_pages_and_cost(self):
        if self.start_page + self.take_pages - 1 > 100:
            raise ValueError("start_page + take_pages ne peut pas dépasser la page 100.")
        if self.max_charge_per_company_usd < self.actor_start_price_usd:
            raise ValueError("Le budget doit couvrir au moins le coût de démarrage de l'Actor.")
        return self

    def crm_config(self) -> dict[str, Any]:
        return self.model_dump(exclude={"profile_price_per_1000_usd", "actor_start_price_usd"})


class RoleCandidate(BaseModel):
    persona: str
    buying_role: str
    relevance_score: int = Field(ge=0, le=100)
    confidence: float = Field(ge=0, le=1)
    reason: str


class Contact(BaseModel):
    company_name: str
    name: str = ""
    title: str = ""
    headline: str = ""
    current_positions: list[dict[str, Any]] = Field(default_factory=list)
    linkedin_url: str | None = None
    provider_id: str | None = None
    location: str = ""
    company_match_status: str = "uncertain"
    company_match_basis: str = "not_established"
    employment_status: str = "uncertain"
    identity_status: str = "named"
    source_index: int
    source_indices: list[int] = Field(default_factory=list)
    observed_at: str | None
    observation_date_source: str = "unknown"
    role_candidates: list[RoleCandidate] = Field(default_factory=list)
    persona: str = "OTHER"
    buying_role: str = "OUT_OF_SCOPE"
    relevance_score: int = Field(default=0, ge=0, le=100)
    confidence: float = Field(default=0, ge=0, le=1)
    classification_reason: str = "Classement à effectuer."
    ranking_score: float = 0


class RunMetrics(BaseModel):
    selection_policy: str = "keep_all_received_profiles_with_uncertainties"
    apify_requests_definition: str = "explicit_API_operations; SDK automatic retries disabled"
    companies_processed: int = 0
    apify_requests: int = 0
    apify_actor_runs: int = 0
    profiles_received: int = 0
    duplicate_profiles: int = 0
    profiles_rejected: int = 0
    profiles_kept: int = 0
    profiles_qualified: int = 0
    unimportable_name_count: int = 0
    company_match_uncertain_count: int = 0
    llm_classifications: int = 0
    llm_api_calls: int = 0
    llm_input_tokens: int = 0
    llm_output_tokens: int = 0
    estimated_apify_cost: float = 0
    actual_apify_cost: float | None = None
    provider_cost_scope: str = "company"
    provider_run_cost_usd: float | None = None
    cost_is_final: bool = False
    estimated_llm_cost: float | None = None
    email_enrichment_cost: float = 0
    cost_per_qualified_contact: float | None = None
    cost_per_retained_contact: float | None = None
    cost_source: str = "published_event_rate_estimate"
