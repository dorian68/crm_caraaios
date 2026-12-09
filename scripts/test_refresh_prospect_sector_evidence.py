import csv
from contextlib import closing
import io
import json
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

from scripts import refresh_prospect_sector_evidence as collector


OLD = "2026-12-01T10:00:00+00:00"
NEW = "2026-12-09T18:00:00+00:00"
SIREN = "123456789"
SIRET = SIREN + "00012"
API = "https://data.economie.gouv.fr"


def existing(source, region, record="ancienne"):
    return {"source": source, "territory": region, "observedAt": OLD, "sourceRecord": record,
            "category": "ancienne", "url": API, "referenceDate": None, "claim": "Preuve antérieure."}


def meta(version):
    return {"catalogUrl": API, "license": "lov2", "version": version}


class RefreshSectorEvidence(unittest.TestCase):
    def test_partial_refresh_retains_failed_feed_and_other_region(self):
        data = {"schemaVersion": 1, "observedAt": OLD, "companies": {SIREN: [
            existing("agence_bio", "971"), existing("agence_bio", "972"), existing("hve", "971"),
        ]}, "coverage": {"agence_bio": {"byRegion": {"971": {"observedAt": OLD, "version": "A"},
                                                        "972": {"observedAt": OLD, "version": "A"}}}}}
        update = dict(existing("agence_bio", "971", "B"), observedAt=NEW)
        refreshed = collector.entries_for_refresh(data, {"agence_bio": ([(SIREN, update)] * 2, meta("B"))}, ["971"], NEW)
        expected = {("agence_bio", "971", "B"), ("agence_bio", "972", "ancienne"), ("hve", "971", "ancienne")}
        self.assertEqual({(item["source"], item["territory"], item["sourceRecord"])
                          for item in refreshed["companies"][SIREN]}, expected)
        self.assertEqual(len(refreshed["companies"][SIREN]), 3)
        self.assertEqual(collector.previous_revision(refreshed, "agence_bio", ["971"]), "B")
        self.assertIsNone(collector.previous_revision(refreshed, "agence_bio", ["971", "972"]))

    def test_unchanged_feed_retains_entry_observation_date(self):
        data = {"schemaVersion": 1, "observedAt": OLD, "companies": {SIREN: [existing("decp", "971")]},
                "coverage": {"decp": {"byRegion": {"971": {"observedAt": OLD, "recordCount": 1,
                                                             "version": "A"}}}}}
        refreshed = collector.entries_for_refresh(data, {"decp": (None, meta("A"))}, ["971"], NEW)
        self.assertEqual(refreshed["coverage"]["decp"]["byRegion"]["971"]["observedAt"], NEW)
        self.assertEqual(refreshed["companies"][SIREN][0]["observedAt"], OLD)

    def test_hve_and_ademe_keep_only_exact_active_and_supported_ids(self):
        bio_rows = csv.DictReader(io.StringIO(
            "Siret;Code Postal;Date début certification\n"
            f"{SIRET};97112;2026-03-01\n{SIRET};97133;2026-01-01\n"
            "98765432100011;97113;2026-03-01\n"), delimiter=";")
        with patch.object(collector, "csv_resource", return_value=(bio_rows, API, meta("A"))):
            output, _ = collector.hve_feed(["971"], {"971": {SIREN}}, None)
        self.assertEqual([(i, r["referenceDate"]) for i, r in output], [(SIREN, "2026-03-01")])
        self.assertEqual(output[0][1]["sourceType"], "discovery")
        ademe_rows = csv.DictReader(io.StringIO(
            "Filiere;Identifiant_societe;Identifiant_unique\n"
            f"EMPAP;{SIREN};FR123434\nABJ;{SIREN};FR123435\nEMPAP;987654321;FR123436\n"), delimiter=";")
        with patch.object(collector, "csv_resource", return_value=(ademe_rows, API, meta("A"))):
            output, _ = collector.ademe_feed(["972"], {"972": {SIREN}}, None)
        self.assertEqual(len(output), 1)
        self.assertEqual((output[0][0], output[0][1]["territory"], output[0][1]["sourceType"]),
                         (SIREN, "972", "context"))
        self.assertEqual(parse_qs(urlsplit(output[0][1]["url"]).query)["Identifiant_unique_eq"], ["FR123434"])

    def test_decp_uses_exact_tender_and_site_region_without_reusing_title(self):
        fields = {"id": "T42", "codecpv": "15000000", "acheteur_id": "43256754300016",
                  "datenotification": "2026-06-11", "lieuexecution_code": "97311",
                  "titulaire_id_1": SIRET, "titulaire_id_2": None, "titulaire_id_3": None,
                  "objet": "Titre arbitraire absent du cache"}
        with patch.object(collector, "ods_metadata", return_value=(meta("A"), False)), \
                patch.object(collector, "ods_export", return_value=[fields]):
            output, _ = collector.decp_feed(["973"], {"973": {SIREN}}, None)
        item = output[0][1]
        self.assertEqual(item["referenceDate"], "2026-06-11")
        self.assertIn("Guyane", item["claim"])
        self.assertNotIn("Titre arbitraire", item["claim"])
        where = parse_qs(urlsplit(item["url"]).query)["where"][0]
        self.assertIn(f'titulaire_id_1="{SIRET}"', where)
        self.assertIn('lieuexecution_code="97311"', where)

    def test_preserves_cache_bytes_if_all_feeds_fail(self):
        with tempfile.TemporaryDirectory() as directory:
            path, registry = (Path(directory) / file for file in ("evidence.json", "sirene.sqlite"))
            path.write_text(json.dumps({"schemaVersion": 1, "observedAt": OLD, "companies": {SIREN: [
                existing("hve", "971"),
            ]}}), encoding="utf-8")
            before = path.read_bytes()
            with closing(sqlite3.connect(registry)) as db:
                db.executescript(f"""
                  CREATE TABLE companies(siren, administrative_status, diffusion_status);
                  CREATE TABLE establishments(siren, siret, commune_code, administrative_status, diffusion_status);
                  INSERT INTO companies VALUES('{SIREN}', 'A', 'O');
                  INSERT INTO establishments VALUES('{SIREN}', '{SIRET}', '97105', 'A', 'O');
                """)
            self.assertEqual(collector.registry_territories(registry, ["971"]), {"971": {SIREN, SIRET}})
            with patch.dict(collector.FEEDS, {"hve": unittest.mock.Mock(side_effect=OSError("test panne"))}):
                result = collector.refresh(path, registry, ["971"], ["hve"])
            self.assertEqual(result["errors"], {"hve": "test panne"})
            self.assertEqual(path.read_bytes(), before)
            self.assertFalse(path.with_suffix(".json.lock").exists())


if __name__ == "__main__":
    unittest.main()
