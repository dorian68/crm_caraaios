"""Open evidence from the French transport and vocational training registers."""

import csv
from datetime import datetime
import hashlib
import io
import json
import re


TRANSPORT_CATALOG = "https://www.guadeloupe.developpement-durable.gouv.fr/liste-des-entreprises-inscrites-au-registre-a4959.html"
TRANSPORT_BASE = "https://www2.transports.developpement-durable.gouv.fr/registres"
TRANSPORT_DEPARTMENTS = {"971": "96", "972": "97", "973": "98"}
TRANSPORT_REGISTERS = {
    "marchandises": ("transport_routier_marchandises", "transport routier de marchandises"),
    "commissionnaires": ("commissionnaire_transport", "commissionnaires de transport"),
    "voyageurs": ("transport_routier_voyageurs", "transport routier de voyageurs"),
}
TRANSPORT_SIRET = re.compile(r"^\s*([0-9]{14})(?=\s|$)", re.MULTILINE)
TRANSPORT_EDITION = re.compile(r"Dernier rafra[iî]chissement le\s*:?\s*(\d{2}/\d{2}/\d{2})", re.IGNORECASE)

FORMATION_SLUG = "liste-publique-des-organismes-de-formation-l-6351-7-1-du-code-du-travail"
FORMATION_CATALOG = "https://www.data.gouv.fr/datasets/" + FORMATION_SLUG
FORMATION_CSV = "https://www.monactiviteformation.emploi.gouv.fr/mon-activite-formation/public/listePubliqueOF?format=csv"
FORMATION_RECORDS = "https://dgefp.opendatasoft.com/api/explore/v2.1/catalog/datasets/liste-publique-des-of-v2/records"
FORMATION_POSTAL = "adressePhysiqueOrganismeFormation.codePostal"
FORMATION_REGION = "adressePhysiqueOrganismeFormation.codeRegion"
FORMATION_REGIONS = {"971": "01", "972": "02", "973": "03"}
FORMATION_CERTIFICATIONS = {
    "certifications.actionsDeFormation": "actions de formation",
    "certifications.bilansDeCompetences": "bilans de compétences",
    "certifications.VAE": "validation des acquis de l’expérience",
    "certifications.actionsDeFormationParApprentissage": "formation par apprentissage",
}
FORMATION_PROOF_FIELDS = ("numerodeclarationactivite", "siren", "siretetablissementdeclarant",
                          "adressephysiqueorganismeformation_codepostal", "adressephysiqueorganismeformation_coderegion",
                          *(column.lower().replace(".", "_") for column in FORMATION_CERTIFICATIONS))


def transport_feed(territories, active, revision, *, helpers):
    documents = {}
    for region in territories:
        department = TRANSPORT_DEPARTMENTS[region]
        for register in TRANSPORT_REGISTERS:
            url = f"{TRANSPORT_BASE}/{register}/{department}.pdf"
            documents[region, register] = url, helpers.fetch(url, limit=3_000_000)
    version = json.dumps({url: hashlib.sha256(data).hexdigest() for url, data in documents.values()}, sort_keys=True)
    meta = {"catalogUrl": TRANSPORT_CATALOG, "license": "Licence ouverte / Open Licence", "version": version}
    if version == revision:
        return None, meta

    try:
        from pypdf import PdfReader
        from pypdf.errors import PdfReadError
    except ImportError as error:
        raise ValueError("La lecture du registre des transporteurs nécessite pypdf>=5,<7.") from error

    output = []
    for (region, register), (url, data) in documents.items():
        category, label = TRANSPORT_REGISTERS[register]
        try:
            pdf = PdfReader(io.BytesIO(data))
            pages = [page.extract_text(extraction_mode="layout") for page in pdf.pages]
        except PdfReadError as error:
            raise ValueError(f"PDF officiel du registre des transports illisible ({register}, {region}).") from error
        if not pages or "SIRET" not in pages[0] or helpers.REGIONS[region].upper() not in pages[0].upper():
            raise ValueError(f"Le document de transport ne correspond pas au territoire attendu ({register}, {region}).")
        edition = TRANSPORT_EDITION.search(pages[0])
        if edition is None:
            raise ValueError(f"Le registre des transports n’affiche plus sa date de mise à jour ({register}, {region}).")
        edition_date = datetime.strptime(edition[1], "%d/%m/%y").date().isoformat()
        observed_sirets = set()
        for page_number, page in enumerate(pages, start=1):
            for siret in TRANSPORT_SIRET.findall(page):
                if siret in observed_sirets:
                    continue
                observed_sirets.add(siret)
                if siret in active[region]:
                    output.append(helpers.record("transport_routier", region, siret, category,
                        f"Inscription de l’établissement au registre national, rubrique {label}. Date du relevé : {edition_date}.",
                        f"{url}#page={page_number}", edition_date, f"{register}:{siret}"))
        if not observed_sirets:
            raise ValueError(f"Aucun SIRET n’a pu être lu dans le registre des transports ({register}, {region}).")
    return output, meta


def formation_feed(territories, active, revision, *, helpers):
    dataset = helpers.fetch_json(f"https://www.data.gouv.fr/api/1/datasets/{FORMATION_SLUG}/")
    if dataset.get("license") not in {"lov2", "fr-lo"}:
        raise ValueError("La licence ouverte n’est plus confirmée sur la liste des organismes de formation.")
    if not any(item.get("format") == "csv" and item.get("url") == FORMATION_CSV
               for item in dataset.get("resources", [])):
        raise ValueError("L’adresse du CSV courant des organismes de formation a changé.")

    # The catalog describes the link last-modified date separately from the daily file edition.
    contents = helpers.fetch(FORMATION_CSV)
    version = "preuve-dgefp-v1:" + hashlib.sha256(contents).hexdigest()
    meta = {"catalogUrl": FORMATION_CATALOG, "license": dataset["license"], "version": version}
    if version == revision:
        return None, meta

    rows = csv.DictReader(io.StringIO(contents.decode("utf-8-sig"), newline=""), delimiter=";")
    required = {"siren", "siretEtablissementDeclarant", "numeroDeclarationActivite", FORMATION_POSTAL,
                FORMATION_REGION, *FORMATION_CERTIFICATIONS}
    if not required.issubset(rows.fieldnames or ()):
        raise ValueError("Les colonnes publiques de la liste des organismes de formation ont changé.")
    output = []
    for row in rows:
        region = helpers.postal_region(row[FORMATION_POSTAL])
        if region not in territories or (row[FORMATION_REGION] or "").strip().zfill(2) != FORMATION_REGIONS[region]:
            continue
        siren = helpers.digits(row["siren"], (9,))
        siret = helpers.digits(row["siretEtablissementDeclarant"])
        registration = helpers.digits(row["numeroDeclarationActivite"], range(8, 15))
        if not (siren and siret and siret.startswith(siren) and siret in active[region] and registration):
            continue
        categories = [label for column, label in FORMATION_CERTIFICATIONS.items()
                      if (row[column] or "").strip().lower() == "true"]
        certification = f" Catégories certifiées signalées dans la liste : {', '.join(categories)}." if categories else ""
        proof_url = helpers.with_query(FORMATION_RECORDS, {
            "where": f'siretetablissementdeclarant="{siret}" AND numerodeclarationactivite="{registration}"',
            "select": ",".join(FORMATION_PROOF_FIELDS),
            "limit": 2,
        })
        output.append(helpers.record("formation_pro", region, siret, "organisme_formation_declare",
            f"Organisme de formation déclaré, référence publique nº {registration}.{certification}",
            proof_url, None, f"{registration}:{siret}"))
    return output, meta
