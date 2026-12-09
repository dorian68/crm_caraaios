import "server-only";

import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type LocalMeetilyConnection = {
  available: true;
  baseUrl: string;
  token: string;
  backend: "community_local" | "pro_automation";
  message: string;
} | { available: false; message: string };

/** Only a CRM served on this same PC can offer automatic local pairing. */
export function localMeetilyConnection(origin: string): LocalMeetilyConnection {
  const unavailable = (message: string): LocalMeetilyConnection => ({ available: false, message });
  let crm: URL;
  try { crm = new URL(origin); } catch { return unavailable("Origine CRM invalide."); }
  if (!["http:", "https:"].includes(crm.protocol) || !["127.0.0.1", "localhost", "[::1]"].includes(crm.hostname)) {
    return unavailable("Pour un CRM distant, renseignez l’adresse et le jeton du connecteur exécuté sur votre PC.");
  }
  const configPath = process.env.CARAAIOS_CONNECTOR_CONFIG_PATH || join(process.env.LOCALAPPDATA || join(homedir(), ".config"), "Caraaios", "meetily-connector.local.json");
  try {
    if (!statSync(configPath).isFile() || statSync(configPath).size > 16_384) throw new Error("invalid config");
    const config = JSON.parse(readFileSync(configPath, "utf8").replace(/^\uFEFF/, ""));
    const address = new URL(config.baseUrl);
    if (config.version !== 1 || config.crmOrigin !== crm.origin || address.protocol !== "http:" || address.hostname !== "127.0.0.1" || !address.port || address.username || address.password || address.pathname !== "/" || address.search || address.hash || !/^[A-Za-z0-9_-]{32,256}$/.test(config.connectorToken || "") || !["community_local", "pro_automation"].includes(config.backend)) {
      return unavailable("La configuration locale ne correspond pas à cette origine CRM. Relancez le connecteur avec cette adresse du CRM.");
    }
    return { available: true, baseUrl: address.origin, token: config.connectorToken, backend: config.backend, message: "Connecteur local détecté. La connexion ne démarre aucun enregistrement." };
  } catch {
    return unavailable("Démarrez scripts/start-meetily-connector.ps1 sur ce PC, puis réessayez la connexion locale.");
  }
}
