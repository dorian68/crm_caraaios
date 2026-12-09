import { readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { importEmailSource } from "../src/lib/prospect-email-source.ts";

const source = process.argv[2];
if (!source) throw new Error("Usage: node scripts/import-prospect-email-source.mjs <source.md> [--apply]");
const apply = process.argv.includes("--apply");
const db = new DatabaseSync(process.env.PROSPECTS_CRM_DB_PATH ?? resolve(import.meta.dirname,"../../../data/prospects-db/prospect_factory_crm.sqlite"),{readOnly:!apply});
db.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=10000;");
try { console.log(JSON.stringify(importEmailSource(db,readFileSync(source,"utf8"),basename(source),apply),null,2)); }
finally { db.close(); }
