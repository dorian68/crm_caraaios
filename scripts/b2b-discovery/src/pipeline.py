from __future__ import annotations

import argparse
import csv
import hashlib
import json
import os
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import yaml
from dotenv import load_dotenv

from .classifier import classify, refine_ambiguous_with_llm
from .crm import CrmClient, apply_analysis, import_map, map_payload, safe_error, stable_key
from .harvest import (actual_cost, create_apify_client, estimated_cost,
                      receipt_is_final, valid_observation_date)
from .providers import actor_id, build_actor_input, parse_profiles, start_run
from .models import Company, DiscoveryConfig, RunMetrics, utc_now
from .ranking import deduplicate_and_rank

PACKAGE = Path(__file__).resolve().parents[1]


def write_json(path: Path, value: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix(path.suffix + ".tmp")
    temp.write_text(json.dumps(value, ensure_ascii=False, indent=2, default=str), encoding="utf-8")
    temp.replace(path)


def read_companies(path: Path) -> list[Company]:
    with path.open(encoding="utf-8-sig", newline="") as file:
        return [Company.model_validate(row) for row in csv.DictReader(file)]


def batch_reserved_cost(output: Path) -> float:
    """Count historical spend and maximum liability of every unfinished launch.

    A provisional receipt cannot release reserved money. Keep one output folder
    per credit envelope and run the CLI sequentially; this is not a process lock.
    """
    total = 0.0
    for path in output.glob("*/provider_run.json"):
        value = json.loads(path.read_text(encoding="utf-8"))
        run = value.get("run", {})
        raw_path = path.parent / "raw_profiles.json"
        raw = json.loads(raw_path.read_text(encoding="utf-8")) if raw_path.exists() else None
        if raw is not None and receipt_is_final(run, len(raw)):
            total += actual_cost(run) or 0
        else:
            cap = value.get("max_total_charge_usd")
            if cap is None:
                cap = run.get("options", {}).get("maxTotalChargeUsd")
            if not isinstance(cap, (float, int)) or isinstance(cap, bool) or cap < 0:
                raise RuntimeError("Budget d'un ancien checkpoint inconnu : rapprocher Apify avant une nouvelle dépense de lot.")
            total += cap
    return round(total, 8)


def require_batch_budget(output: Path, cap: float, batch_cap: float | None) -> float:
    reserved = batch_reserved_cost(output) if batch_cap is not None else 0
    if batch_cap is not None and reserved + cap > batch_cap + 1e-8:
        raise RuntimeError(f"Budget total du lot insuffisant : {reserved:.4f} USD engagés/réservés, "
                           f"{cap:.4f} USD supplémentaires demandés, plafond {batch_cap:.4f} USD.")
    return reserved


def company_folder(output: Path, company: Company, config: DiscoveryConfig) -> Path:
    values = config.model_dump()
    key = hashlib.sha256(json.dumps([company.model_dump(), values], sort_keys=True).encode()).hexdigest()[:16]
    if config.provider == "harvest":
        # v1 checkpoints predate explicit provider selection. Reuse their exact
        # hash instead of charging again for an unchanged Harvest search.
        legacy = {key: value for key, value in values.items() if key != "provider"}
        legacy_key = hashlib.sha256(json.dumps([company.model_dump(), legacy], sort_keys=True).encode()).hexdigest()[:16]
        legacy_folder = output / legacy_key
        if (legacy_folder / "provider_run.json").exists():
            return legacy_folder
    return output / key


def continuation_prompt(company: Company, manifest_path: Path, job_id: str | None = None,
                        provider: str = "harvest") -> str:
    job = f"\nJob CRM : {job_id}. Lire crm_get_b2b_enrichment_context et terminer par crm_complete_b2b_enrichment_company." if job_id else ""
    return f"""Appliquer les skills b2b-prospect-qualification puis reporting-operations-prospection à {company.company_name}.
Manifest source : {manifest_path.resolve()}
company_id : {company.company_id or 'à résoudre sans fusion ambiguë'}{job}
La vidéo est une source historique alternative ; {('ScrapeForge' if provider == 'scrapeforge' else 'HarvestAPI')} fournit ici la liste d'employés. Aucun compte LinkedIn personnel ni cookie n'est utilisé.
Conserver tous les profils et les doutes. Les intitulés fournis sont observés dans la source à sa date ; les rôles d'achat restent des pistes commerciales.
1. Lire entreprise, organigramme, stratégies, signaux, ICP, cibles et brouillons déjà présents via MCP.
2. Vérifier identité, site officiel, business, produits/services, clients/ICP, acquisition, production/delivery et taille. Sourcer les faits ; étiqueter les déductions.
3. Chercher des signaux frais officiels (emploi, stack déclarée, partenariat, expansion, financement, acquisition, process explicite). Conserver URL directe, date publiée/observée et limites.
4. Reprendre l'analyse exhaustive du template stratégie : entreprise entière, chaînes de valeur, exécution et employés, campagnes A Finance/Accounting et B Partnerships/KAM, capacité existante et questions ouvertes.
5. Choisir un point d'entrée et champion opérationnel pertinents, puis un sponsor à la taille du compte. Ne pas sélectionner un CEO par simple hauteur hiérarchique. Ne pas inventer de relation hiérarchique.
6. Lire crm_get_outreach_context avant chaque brouillon. Rédiger Caraaios, Dorian fondateur, signal clairement relié au poste, preuve client autorisée seulement, une question de découverte ; moins de 100 mots avec salutation/signature, viser 80–95.
7. Écrire signaux, stratégie complète (parties numérotées si nécessaire), cibles potentielles et brouillons par outils canoniques avec idempotence, puis relire. Aucun envoi ni statut contacté sans action réelle.
8. Si aucun signal/point d'entrée n'est défendable, consigner à enrichir et prochaine vérification. La collecte seule ne termine jamais le processus.
Pour enregistrer une analyse déjà rédigée : python -m src.pipeline --analysis analyse.json{(' --job-id ' + job_id) if job_id else ''} --output data/results.
"""


def export_contacts(path: Path, contacts: list[Any]) -> None:
    fields = ["company_name", "name", "title", "linkedin_url", "location", "persona", "buying_role",
              "relevance_score", "confidence", "classification_reason", "company_match_status", "employment_status", "observed_at"]
    with path.open("w", encoding="utf-8-sig", newline="") as file:
        writer = csv.DictWriter(file, fieldnames=fields)
        writer.writeheader()
        for contact in contacts:
            row = contact.model_dump()
            writer.writerow({key: row[key] for key in fields})


def discover_company(company: Company, config: DiscoveryConfig, personas: dict[str, Any], folder: Path,
                     client: Any = None, replay_raw: Path | None = None, use_llm: bool = False) -> dict[str, Any]:
    folder.mkdir(parents=True, exist_ok=True)
    checkpoint_path = folder / "provider_run.json"
    raw_path = folder / "raw_profiles.json"
    run: dict[str, Any]
    observed_at = utc_now()
    source_reference = None
    expected_input = build_actor_input(company, config)
    recorded_input = expected_input
    if checkpoint_path.exists() and not replay_raw:
        existing = json.loads(checkpoint_path.read_text(encoding="utf-8"))
        if existing.get("provider", config.provider) != config.provider or existing.get("actor", actor_id(config)) != actor_id(config):
            raise RuntimeError("Checkpoint d'un autre provider : aucune nouvelle collecte autorisée dans ce dossier.")
        if existing.get("actor_input", expected_input) != expected_input:
            raise RuntimeError("Checkpoint d'une autre recherche : reprendre la configuration enregistrée.")
        recorded_input = existing.get("actor_input", expected_input)
    def persist_checkpoint(stage: str, run_value: dict[str, Any] | None = None) -> None:
        value = {"stage": stage, "provider": config.provider, "actor": actor_id(config),
                 "observed_at": observed_at, "actor_input": recorded_input,
                 "max_total_charge_usd": config.max_charge_per_company_usd}
        if run_value is not None:
            value["run"] = run_value
        write_json(checkpoint_path, value)
    metrics = RunMetrics(companies_processed=1)
    if replay_raw:
        value = json.loads(replay_raw.read_text(encoding="utf-8-sig"))
        raw = value.get("items", value.get("raw_profiles", [])) if isinstance(value, dict) else value
        if not isinstance(raw, list):
            raise ValueError("Le replay doit contenir un tableau de profils.")
        run = value.get("provider_run", {}) if isinstance(value, dict) else {}
        if isinstance(value, dict):
            declared_provider = value.get("provider")
            if declared_provider and declared_provider != config.provider:
                raise ValueError("Le provider du replay ne correspond pas à la configuration.")
            recorded_input = value.get("actor_input", value.get("input", {}))
        supplied_date = value.get("observed_at") if isinstance(value, dict) else None
        source_dates = [date for row in raw if isinstance(row, dict) and isinstance(row.get("_meta"), dict)
                        if (date := valid_observation_date(row["_meta"].get("scrapedAt")))]
        observed_at = valid_observation_date(supplied_date) or (min(source_dates) if source_dates else None)
        source_reference = ("Local replay: " + str(replay_raw.resolve()) + " sha256:" +
                            hashlib.sha256(replay_raw.read_bytes()).hexdigest())
    elif raw_path.exists() and checkpoint_path.exists():
        checkpoint = json.loads(checkpoint_path.read_text(encoding="utf-8"))
        run = checkpoint["run"]
        observed_at = checkpoint["observed_at"]
        raw = json.loads(raw_path.read_text(encoding="utf-8"))
    else:
        if client is None:
            raise ValueError("Client Apify requis sans replay.")
        if checkpoint_path.exists():
            checkpoint = json.loads(checkpoint_path.read_text(encoding="utf-8"))
            if not checkpoint.get("run", {}).get("id"):
                raise RuntimeError("Lancement précédent incertain : vérifier Apify avant tout nouveau run payant. Le checkpoint ne doit pas être supprimé à l'aveugle.")
            run = checkpoint["run"]
            observed_at = checkpoint["observed_at"]
        else:
            # Checkpoint BEFORE the paid mutation. A lost response cannot trigger a blind rerun.
            persist_checkpoint("starting")
            try:
                run = start_run(client, company, config)
                metrics.apify_requests += 1
                metrics.apify_actor_runs += 1
            except Exception:
                persist_checkpoint("launch_uncertain")
                raise
            persist_checkpoint("running", run)
        poll_steps = 0
        while run.get("status") in {"READY", "RUNNING"}:
            if poll_steps >= 40:
                raise RuntimeError("Run toujours actif : checkpoint conservé, reprendre ce CSV pour continuer le même run.")
            run = client.run(run["id"]).wait_for_finish(wait_secs=30) or run
            metrics.apify_requests += 1
            poll_steps += 1
            persist_checkpoint("running", run)
        if run.get("status") not in {"SUCCEEDED", "ABORTED", "TIMED-OUT", "FAILED"}:
            raise RuntimeError("Statut Apify non reconnu; reprise du run nécessaire.")
        dataset_id = run.get("defaultDatasetId")
        raw = []
        if dataset_id:
            offset = 0
            while True:
                page = client.dataset(dataset_id).list_items(offset=offset, limit=1000)
                metrics.apify_requests += 1
                values = page.items
                raw.extend(values)
                offset += len(values)
                if not values or offset >= page.total:
                    break
        persist_checkpoint("collected", run)
    # Billing in the immediate terminal response can be provisional. A GET is
    # read-only and cannot start another run. Resume can refresh an old receipt
    # while reusing every cached profile; no additional dataset read is needed.
    if not replay_raw and client is not None and run.get("id") and hasattr(client, "run"):
        try:
            metrics.apify_requests += 1
            refreshed = client.run(run["id"]).get()
            if isinstance(refreshed, dict):
                run = refreshed
                # Only read an existing run after billing has had at least ten
                # seconds to settle. This never starts another paid operation.
                finished = run.get("finishedAt")
                finished = finished.isoformat() if isinstance(finished, datetime) else valid_observation_date(finished)
                if finished and run.get("status") in {"SUCCEEDED", "ABORTED", "TIMED-OUT", "FAILED"}:
                    delay = (datetime.now(timezone.utc) - datetime.fromisoformat(finished.replace("Z", "+00:00"))).total_seconds()
                    if 0 <= delay < 10:
                        time.sleep(10 - delay + .05)
                        metrics.apify_requests += 1
                        settled = client.run(run["id"]).get()
                        if isinstance(settled, dict):
                            run = settled
                run["_receipt"] = {"read_at": utc_now(), "method": "GET existing provider run"}
        except Exception as error:
            run["_receipt"] = {"refresh_error": safe_error(error), "cost_is_final": False}
        persist_checkpoint("collected", run)
    write_json(raw_path, raw)
    contacts = parse_profiles(raw, company, observed_at, config, recorded_input)
    classify(contacts, company, personas)
    if use_llm:
        refine_ambiguous_with_llm(contacts, company, personas, metrics)
    contacts, duplicates = deduplicate_and_rank(contacts)
    metrics.profiles_received, metrics.duplicate_profiles = len(raw), duplicates
    metrics.profiles_kept = len(contacts)
    metrics.profiles_qualified = sum(bool(row.name) and row.relevance_score >= 60 and row.confidence >= .60 for row in contacts)
    metrics.unimportable_name_count = sum(not row.name for row in contacts)
    metrics.company_match_uncertain_count = sum(row.company_match_status != "current_position_match" for row in contacts)
    metrics.estimated_apify_cost = estimated_cost(len(raw), config)
    metrics.actual_apify_cost = actual_cost(run)
    metrics.provider_run_cost_usd = actual_cost(run)
    metrics.cost_is_final = receipt_is_final(run, len(raw))
    if len(recorded_input.get("companies", [])) > 1:
        # A grouped run's receipt is a batch bill, not this company's bill.
        # Keep it in provider_run while refusing a misleading per-contact KPI.
        metrics.provider_cost_scope = "shared_provider_run_not_allocated"
        metrics.actual_apify_cost = None
        metrics.cost_is_final = False
    if replay_raw:
        metrics.cost_source = "replay_no_new_provider_charge; " + ("historical_receipt_reconciled" if metrics.cost_is_final else "historical_estimate_or_provisional_receipt")
    elif metrics.actual_apify_cost is not None:
        metrics.cost_source = "apify_run_usageTotalUsd_" + ("reconciled_after_finish" if metrics.cost_is_final else "provisional")
    if metrics.provider_cost_scope != "company":
        metrics.cost_source += "; shared_run_receipt_not_allocated_to_company"
    total_known = metrics.cost_is_final and (not metrics.llm_api_calls or metrics.estimated_llm_cost is not None)
    total = (metrics.actual_apify_cost if metrics.actual_apify_cost is not None else metrics.estimated_apify_cost) + (metrics.estimated_llm_cost or 0)
    metrics.cost_per_qualified_contact = total / metrics.profiles_qualified if metrics.profiles_qualified and total_known else None
    metrics.cost_per_retained_contact = total / metrics.profiles_kept if metrics.profiles_kept and total_known else None
    partial = bool(run.get("status") and run.get("status") != "SUCCEEDED")
    manifest = {"schema_version": 2, "source_type": "apify_company_employees", "provider": config.provider, "actor": actor_id(config),
        "actor_input": recorded_input,
        "company": company.model_dump(), "discovery_config": config.model_dump(), "observed_at": observed_at,
        "source_reference": source_reference or (f"https://console.apify.com/actors/runs/{run['id']}" if run.get("id") else "run fournisseur inconnu"),
        "provider_run": run, "raw_profiles": raw, "people": [row.model_dump() for row in contacts],
        "metrics": metrics.model_dump(), "stage": "source_partial_awaiting_analysis" if partial else "awaiting_analysis",
        "limitations": ["Couverture non exhaustive; aucun filtre ou titre ne prouve un besoin.",
                        f"Le poste est fourni par {config.provider} à la date de collecte, pas vérifié indépendamment.",
                        "Les rôles commercialement pertinents doivent être rapprochés des signaux et du business."]}
    if partial:
        manifest["limitations"].append(f"Run fournisseur {run.get('status')}; profils disponibles conservés mais collecte incomplète.")
    if company.company_id:
        manifest["crm_import_payload"] = map_payload(company, contacts, run, observed_at, source_reference, config.provider)
    write_json(folder / "manifest.json", manifest)
    write_json(folder / "metrics.json", metrics.model_dump())
    export_contacts(folder / "contacts.csv", contacts)
    (folder / "CONTINUER_ANALYSE.md").write_text(continuation_prompt(company, folder / "manifest.json", provider=config.provider), encoding="utf-8")
    return manifest


def _unwrap_job(result: dict[str, Any]) -> dict[str, Any]:
    return result.get("job", result)


def run_crm_job(client: Any, args: argparse.Namespace, config: DiscoveryConfig, output: Path) -> dict[str, Any]:
    job_id = args.job_id
    if not job_id:
        company_ids = [item.strip() for item in args.company_ids.split(",") if item.strip()]
        result = client.call("crm_create_b2b_enrichment_job", {"company_ids": company_ids,
            "config": config.crm_config(), "idempotency_key": args.idempotency_key or stable_key(company_ids, config.crm_config())})
        job = _unwrap_job(result)
        job_id = job["id"]
    job = _unwrap_job(client.call("crm_get_b2b_enrichment_job", {"job_id": job_id, "include_profiles": True}))
    output.mkdir(parents=True, exist_ok=True)
    for _ in range(args.advance_steps):
        if not any(company.get("stage") in {"queued", "starting", "running", "importing"} for company in job.get("companies", [])):
            break
        job = _unwrap_job(client.call("crm_advance_b2b_enrichment_job", {"job_id": job_id}))
        write_json(output / f"job_{job_id}.json", job)
        if args.poll_seconds:
            time.sleep(min(30, max(0, args.poll_seconds)))
    # Final fetch includes all retained raw profiles after any mutations.
    job = _unwrap_job(client.call("crm_get_b2b_enrichment_job", {"job_id": job_id, "include_profiles": True}))
    write_json(output / f"job_{job_id}.json", job)
    context = client.call("crm_get_b2b_enrichment_context", {"job_id": job_id})
    write_json(output / f"context_{job_id}.json", context)
    (output / f"CONTINUER_JOB_{job_id}.md").write_text(str(job.get("continuation_prompt") or
        "Lire crm_get_b2b_enrichment_context, appliquer les deux skills B2B et compléter les preuves via MCP."), encoding="utf-8")
    return job


def parser() -> argparse.ArgumentParser:
    result = argparse.ArgumentParser(description="Processus B2B Caraaios : sources Apify explicites, même stratégie/CRM.")
    result.add_argument("--companies", type=Path, help="CSV company_name,linkedin_company_url,country[,company_id,website,employee_count]")
    result.add_argument("--company-ids", help="IDs CRM séparés par virgules : crée le job durable du CRM.")
    result.add_argument("--job-id", help="Reprendre/lire un job CRM existant.")
    result.add_argument("--analysis", type=Path, help="JSON d'analyse rédigée par le skill ; écrit et vérifie les artefacts, puis complète le job si fourni.")
    result.add_argument("--config", type=Path, default=PACKAGE / "config" / "personas.yaml")
    result.add_argument("--output", type=Path, default=PACKAGE / "data" / "results")
    result.add_argument("--mode", choices=["personas", "all_employees"])
    result.add_argument("--provider", choices=["harvest", "scrapeforge"], help="Actor explicite; aucun fallback automatique. Priorité sur APIFY_PROVIDER puis le YAML.")
    result.add_argument("--persona", help="Restreindre les titres de recherche à ce persona de configuration; n'exclut aucun profil reçu.")
    result.add_argument("--max-profiles", type=int)
    result.add_argument("--start-page", type=int)
    result.add_argument("--take-pages", type=int)
    result.add_argument("--max-charge-usd", type=float)
    result.add_argument("--max-actor-runs", type=int, default=10, help="Plafond de nouveaux runs locaux pour cette invocation; ne représente pas le quota fournisseur restant.")
    result.add_argument("--max-batch-charge-usd", type=float, help="Plafond total de ce dossier de sortie, dépenses finales et réservations des runs incertains incluses; exécution séquentielle uniquement.")
    result.add_argument("--replay-raw", type=Path, help="Rejouer un dataset JSON local sans appel ni nouvelle facturation Apify (une entreprise).")
    result.add_argument("--dry-run", action="store_true", help="Préparer uniquement les inputs et budgets; aucun appel externe ni coût.")
    result.add_argument("--apply-crm", action="store_true", help="Après preview canonique, importer les profils locaux dans les company_id fournis.")
    result.add_argument("--llm", action="store_true", help="Affiner les seuls intitulés ambigus (clé et coûts configurés séparément).")
    result.add_argument("--advance-steps", type=int, default=0, help="Étapes bornées du job CRM; 0 = lire/créer seulement.")
    result.add_argument("--poll-seconds", type=float, default=2)
    result.add_argument("--idempotency-key", help="Nouvelle clé pour une collecte CRM distincte; défaut stable sur société+config.")
    return result


def main() -> int:
    load_dotenv(PACKAGE / ".env")
    args = parser().parse_args()
    if not any([args.companies, args.company_ids, args.job_id, args.analysis]):
        parser().error("Indiquer --companies, --company-ids, --job-id ou --analysis.")
    personas = yaml.safe_load(args.config.read_text(encoding="utf-8"))
    discovery = dict(personas.get("discovery", {}))
    requested_provider = args.provider or os.getenv("APIFY_PROVIDER")
    if requested_provider and requested_provider != discovery.get("provider", "harvest"):
        discovery["provider"] = requested_provider
        # Selecting a provider must not accidentally reuse the other tariff.
        discovery.pop("profile_price_per_1000_usd", None)
    for flag, field in (("mode", "mode"), ("max_profiles", "max_profiles_per_company"),
                        ("start_page", "start_page"), ("take_pages", "take_pages"), ("max_charge_usd", "max_charge_per_company_usd")):
        if getattr(args, flag) is not None:
            discovery[field] = getattr(args, flag)
    if args.persona:
        if args.persona not in personas.get("personas", {}):
            parser().error("Persona inconnu dans le YAML.")
        discovery["job_titles"] = personas["personas"][args.persona]["terms"]
    config = DiscoveryConfig.model_validate(discovery)
    if args.max_batch_charge_usd is not None and args.max_batch_charge_usd <= 0:
        parser().error("--max-batch-charge-usd doit être strictement positif.")
    if args.max_actor_runs < 0:
        parser().error("--max-actor-runs ne peut pas être négatif.")
    args.output.mkdir(parents=True, exist_ok=True)
    if args.dry_run:
        if args.analysis:
            from .crm import validate_analysis
            validate_analysis(json.loads(args.analysis.read_text(encoding="utf-8-sig")))
            print("Analyse validée localement ; aucune écriture CRM.")
        elif args.companies:
            plan = [{"company": company.model_dump(), "provider": config.provider, "actor": actor_id(config),
                     "actor_input": build_actor_input(company, config),
                     "estimated_max_cost_usd": estimated_cost(min(config.max_profiles_per_company, config.take_pages * 25), config)}
                    for company in read_companies(args.companies)]
            write_json(args.output / "discovery_plan.json", plan)
            print(json.dumps({"planned_companies": len(plan), "external_calls": 0, "new_cost_usd": 0}))
        else:
            write_json(args.output / "crm_job_plan.json", {"company_ids": args.company_ids, "job_id": args.job_id,
                "config": config.crm_config(), "advance_steps": args.advance_steps})
            print("Plan CRM sauvegardé ; aucune création ni avance du job.")
        return 0
    if args.analysis or args.company_ids or args.job_id:
        client = CrmClient()
        try:
            if args.analysis:
                value = json.loads(args.analysis.read_text(encoding="utf-8-sig"))
                result = apply_analysis(client, value, args.job_id)
                write_json(args.output / f"analysis_receipt_{value['company_id']}.json", result)
                print(json.dumps({"company_id": value["company_id"], "completion": result["completion"]}, ensure_ascii=False))
            else:
                job = run_crm_job(client, args, config, args.output)
                print(json.dumps({"job_id": job["id"], "status": job["status"], "companies": len(job.get("companies", [])),
                    "analysis_mode": job.get("analysis_mode")}, ensure_ascii=False))
        finally:
            client.close()
        return 0
    companies = read_companies(args.companies)
    if args.replay_raw and len(companies) != 1:
        raise ValueError("--replay-raw requiert une seule société CSV pour éviter une fausse attribution du dataset.")
    apify = None
    if not args.replay_raw:
        token = os.getenv("APIFY_API_TOKEN")
        if not token:
            raise RuntimeError("APIFY_API_TOKEN requis en environnement local ; aucun compte LinkedIn n'est demandé.")
        apify = create_apify_client(token)
    summary, new_runs = [], 0
    crm = CrmClient() if args.apply_crm else None
    try:
        for company in companies:
            folder = company_folder(args.output, company, config)
            checkpoint_exists = (folder / "provider_run.json").exists()
            if not args.replay_raw and not checkpoint_exists and new_runs >= args.max_actor_runs:
                summary.append({"company": company.company_name, "stage": "not_started_run_budget", "error": "Plafond de nouveaux runs atteint; reprendre ce même CSV pour continuer."})
                continue
            try:
                if not checkpoint_exists and not args.replay_raw:
                    require_batch_budget(args.output, config.max_charge_per_company_usd, args.max_batch_charge_usd)
                    new_runs += 1
                manifest = discover_company(company, config, personas, folder, client=apify, replay_raw=args.replay_raw, use_llm=args.llm)
                if crm:
                    if not company.company_id:
                        raise ValueError("company_id manquant : profiles conservés, import CRM non exécuté.")
                    result = import_map(crm, manifest["crm_import_payload"], apply=True)
                    manifest["crm_import_result"], manifest["stage"] = result, result["stage"]
                    write_json(folder / "manifest.json", manifest)
                summary.append({"company": company.company_name, "stage": manifest["stage"], "manifest": str(folder / "manifest.json"), "metrics": manifest["metrics"]})
            except Exception as error:
                # Preserve successful companies and uncertain provider checkpoints.
                summary.append({"company": company.company_name, "stage": "failed_or_needs_review", "error": safe_error(error)})
            write_json(args.output / "batch_summary.json", summary)
    finally:
        if crm:
            crm.close()
    print(json.dumps({"companies_processed": len(summary), "new_actor_runs": new_runs,
        "awaiting_analysis": sum(item["stage"] == "awaiting_analysis" for item in summary),
        "failed_or_needs_review": sum(item["stage"] == "failed_or_needs_review" for item in summary),
        "summary": str(args.output / "batch_summary.json")}, ensure_ascii=False))
    return 1 if any(item["stage"] in {"failed_or_needs_review", "import_review_required"} for item in summary) else 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as error:
        print(safe_error(error))
        raise SystemExit(1)
