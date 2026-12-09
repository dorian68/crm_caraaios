"""Public qualification and operating-site evidence for BTP and industry."""

from datetime import date
from html import unescape
import re
from urllib.parse import parse_qs, urlsplit


RGE_API = "https://data.ademe.fr/data-fair/api/v1/datasets/liste-des-entreprises-rge-2"
RGE_CATALOG = "https://www.data.gouv.fr/dataservices/liste-des-entreprises-rge"
RGE_FIELDS = ("siret", "code_postal", "domaine", "code_qualification",
              "organisme", "lien_date_debut", "lien_date_fin")
GEO_HOME = "https://www.georisques.gouv.fr"
ICPE_API = GEO_HOME + "/api/v1/installations_classees"
ICPE_CATALOG = GEO_HOME + "/donnees/bases-de-donnees/installations-industrielles"
ICPE_REGIMES = {"Autorisation", "Enregistrement", "Déclaration", "Déclaration avec contrôle"}


def _rge_certifications(region, helpers):
    params = {"qs": f"code_postal:{region}*", "select": ",".join(RGE_FIELDS), "size": 1000}
    seen_cursors = set()
    while True:
        page = helpers.fetch_json(RGE_API + "/lines", params)
        rows = page.get("results")
        if not isinstance(rows, list) or any(not isinstance(row, dict) for row in rows):
            raise ValueError("Le format des qualifications RGE a changé.")
        yield from rows
        if not page.get("next"):
            return
        cursor = parse_qs(urlsplit(page["next"]).query).get("after", [None])[0]
        if not cursor or cursor in seen_cursors or len(seen_cursors) >= 100:
            raise ValueError("La pagination ADEME RGE n’a pas pu être confirmée.")
        # Rebuild the request against the configured HTTPS host.
        seen_cursors.add(cursor)
        params["after"] = cursor


def rge_feed(territories, active, revision, *, helpers):
    metadata = helpers.fetch_json(RGE_API)
    license_name = (metadata.get("license") or {}).get("title", "")
    if not re.match(r"^licence ouverte\b", license_name, flags=re.IGNORECASE):
        raise ValueError("La licence ouverte n’est plus confirmée sur le catalogue RGE.")
    today = date.today().isoformat()
    # A certification can expire while the ADEME revision remains unchanged.
    source_revision = metadata.get("dataUpdatedAt")
    version = f"{source_revision}:{today}" if source_revision else None
    meta = {"catalogUrl": RGE_CATALOG, "license": license_name, "version": version}
    if version and version == revision:
        return None, meta
    output = []
    for region in territories:
        for row in _rge_certifications(region, helpers):
            siret = helpers.digits(row.get("siret"))
            if not siret or siret not in active[region] or helpers.postal_region(row.get("code_postal")) != region:
                continue
            start = helpers.date_value(row.get("lien_date_debut"))
            end = helpers.date_value(row.get("lien_date_fin"))
            provider = str(row.get("organisme") or "").strip().casefold()
            qualification = str(row.get("code_qualification") or "").strip()
            scope = " ".join(str(row.get("domaine") or "").split())
            # CNOA entries are listings of architects rather than qualifications.
            if not (start and end and start <= today <= end and provider and provider != "cnoa"
                    and qualification and len(qualification) <= 64
                    and scope and len(scope) <= 180 and "@" not in scope):
                continue
            url = helpers.with_query(RGE_API + "/lines", {
                "siret_eq": siret, "code_qualification_eq": qualification,
                "lien_date_debut_eq": start, "lien_date_fin_eq": end,
                "select": ",".join(RGE_FIELDS), "size": 5,
            })
            output.append(helpers.record("rge", region, siret, "qualification_rge",
                f"Qualification RGE en cours de validité ({scope}), du {start} au {end}.",
                url, start, f"{siret}:{provider}:{qualification}:{start}:{end}"))
    return output, meta


def _icpe_sites(region, helpers):
    page_number = 1
    while True:
        page = helpers.fetch_json(ICPE_API, {"departement": region, "page": page_number, "page_size": 100})
        rows, total_pages = page.get("data"), page.get("total_pages")
        if (page.get("page") != page_number or type(total_pages) is not int or not 0 <= total_pages <= 100
                or not isinstance(rows, list) or any(not isinstance(row, dict) for row in rows)):
            raise ValueError("La réponse Géorisques ICPE ne correspond plus au périmètre départemental attendu.")
        yield from rows
        if page_number >= total_pages:
            return
        page_number += 1


def icpe_feed(territories, active, revision, *, helpers):
    terms = helpers.fetch(GEO_HOME + "/cgu", limit=2_000_000).decode("utf-8")
    visible_text = unescape(re.sub(r"<[^>]*>", " ", terms))
    if not re.search(r"licence\s+ouverte\s+v?\s*2\.0", visible_text, flags=re.IGNORECASE):
        raise ValueError("La Licence Ouverte 2.0 n’est plus confirmée dans les conditions de Géorisques.")
    output = []
    for region in territories:
        for row in _icpe_sites(region, helpers):
            if row.get("etatActivite") != "En exploitation avec titre":
                continue
            siret = helpers.digits(row.get("siret"))
            commune = helpers.digits(row.get("codeInsee"), (5,))
            site = helpers.digits(row.get("codeAIOT"), (10,))
            if not (siret and siret in active[region] and commune and commune.startswith(region) and site):
                continue
            regime = row.get("regime")
            suffix = f" Régime publié : {regime.lower()}." if regime in ICPE_REGIMES else ""
            url = helpers.with_query(ICPE_API, {"codeAIOT": site, "departement": region, "page_size": 1})
            output.append(helpers.record("icpe", region, siret, "installation_icpe",
                f"Établissement en exploitation avec titre selon Géorisques.{suffix}",
                url, None, site))
    return output, {"catalogUrl": ICPE_CATALOG, "license": "Licence Ouverte 2.0", "version": None}
