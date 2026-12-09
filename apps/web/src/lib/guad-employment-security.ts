import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { z } from "zod";
import type { ProductSpec } from "@/lib/guad-employment-contracts";

const bounded = (maximum: number) => z.string().trim().min(1).max(maximum);
const sensitiveKey = /(?:secret|token|password|credential|authorization|cookie|raw[_-]?(?:cv|resume|document|text))/i;

export const EmploymentToolRequestSchema = z.object({
  tenant_id: bounded(180),
  workspace_id: bounded(180),
  user_id: bounded(180),
  role: z.enum(["user", "agent", "service"]),
  run_id: bounded(180),
  connector: bounded(120),
  capability: bounded(120),
  resource_scope: z.array(bounded(500)).min(1).max(30),
  timeout_ms: z.number().int().min(100).max(120_000),
  budget: z.object({ source_calls: z.number().int().min(0).max(500), bytes: z.number().int().min(0).max(50_000_000) }).strict(),
  approval_requirement: z.enum(["none", "human_required", "human_approved"]),
  audit_metadata: z.record(z.string(), z.union([z.string().max(500), z.number(), z.boolean(), z.null()]))
    .refine((metadata) => !Object.keys(metadata).some((key) => sensitiveKey.test(key)), "Sensitive audit key")
}).strict();
export type EmploymentToolRequest = z.infer<typeof EmploymentToolRequestSchema>;

const forbiddenCapabilities = new Set(["email.send", "crm.send", "production.deploy", "secret.read", "credential.read", "filesystem.outside_workspace"]);

export function authorizeEmploymentToolRequest(
  context: { tenantId: string; workspaceId: string; userId: string },
  spec: ProductSpec,
  request: EmploymentToolRequest
) {
  const parsed = EmploymentToolRequestSchema.safeParse(request);
  if (!parsed.success) return { allowed: false as const, code: "INVALID_TOOL_REQUEST", reason: parsed.error.issues[0]?.message ?? "Tool request invalide" };
  const input = parsed.data;
  if (input.tenant_id !== context.tenantId || input.workspace_id !== context.workspaceId || input.user_id !== context.userId) return { allowed: false as const, code: "TENANT_SCOPE_VIOLATION", reason: "Le scope de l’outil ne correspond pas au run." };
  if (input.tenant_id !== spec.tenantId || input.workspace_id !== spec.workspaceId || input.user_id !== spec.userId) return { allowed: false as const, code: "PRODUCT_SPEC_SCOPE_VIOLATION", reason: "La ProductSpec ne correspond pas au scope de l’outil." };
  if (!spec.toolPolicy.allowedConnectors.includes(input.connector)) return { allowed: false as const, code: "CONNECTOR_NOT_ALLOWED", reason: "Le connecteur n’est pas autorisé par la ProductSpec." };
  if (forbiddenCapabilities.has(input.capability)) return { allowed: false as const, code: "CAPABILITY_FORBIDDEN", reason: "Cette capability est interdite dans le vertical slice." };
  if (input.capability === "public_source.read" && !spec.toolPolicy.allowWebFetch) return { allowed: false as const, code: "WEB_FETCH_DISABLED", reason: "La collecte web est désactivée pour ce run." };
  if (input.approval_requirement === "human_required") return { allowed: false as const, code: "APPROVAL_REQUIRED", reason: "Une approbation humaine manque." };
  if (input.timeout_ms > Math.max(spec.timeouts.retrievalMs, spec.timeouts.generationMs)) return { allowed: false as const, code: "TIMEOUT_EXCEEDS_SPEC", reason: "Le timeout dépasse la ProductSpec." };
  if (input.budget.source_calls > spec.budgets.maxSourceCalls) return { allowed: false as const, code: "BUDGET_EXHAUSTED", reason: "Le budget de sources dépasse la ProductSpec." };
  return { allowed: true as const, code: "ALLOWED", reason: "Scope, capability et budget conformes à la ProductSpec." };
}

function normalizedHost(hostname: string) {
  return hostname.toLocaleLowerCase("en-US").replace(/^\[|\]$/g, "").replace(/\.$/, "");
}

function ipv4IsPublic(address: string) {
  const octets = address.split(".").map(Number);
  if (octets.length !== 4 || octets.some((value) => !Number.isInteger(value) || value < 0 || value > 255)) return false;
  const [a, b] = octets;
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && (b === 0 || b === 168)) return false;
  if (a === 198 && (b === 18 || b === 19)) return false;
  // Documentation ranges are never valid production egress destinations.
  if ((a === 192 && b === 0 && octets[2] === 2) || (a === 198 && b === 51 && octets[2] === 100) || (a === 203 && b === 0 && octets[2] === 113)) return false;
  return true;
}

export function isPublicNetworkAddress(address: string) {
  const normalized = normalizedHost(address);
  const version = isIP(normalized);
  if (version === 4) return ipv4IsPublic(normalized);
  if (version !== 6) return false;
  const compact = normalized.toLocaleLowerCase("en-US");
  if (compact === "::" || compact === "::1" || compact.startsWith("fc") || compact.startsWith("fd") || /^fe[89a-f]/.test(compact) || compact.startsWith("ff") || compact.startsWith("2001:db8:")) return false;
  const mapped = compact.match(/::ffff:(\d+\.\d+\.\d+\.\d+)$/)?.[1];
  if (mapped) return ipv4IsPublic(mapped);
  const hexadecimalMapped = compact.match(/::ffff:([a-f0-9]{1,4}):([a-f0-9]{1,4})$/);
  if (hexadecimalMapped) {
    const high = Number.parseInt(hexadecimalMapped[1], 16);
    const low = Number.parseInt(hexadecimalMapped[2], 16);
    return ipv4IsPublic(`${high >>> 8}.${high & 255}.${low >>> 8}.${low & 255}`);
  }
  return true;
}

function hostnameMatches(hostname: string, allowedHost: string) {
  const allowed = normalizedHost(allowedHost.replace(/^\*\./, ""));
  if (!allowed) return false;
  return hostname === allowed || (allowedHost.startsWith("*.") && hostname.endsWith(`.${allowed}`));
}

export function validateEmploymentEgressUrl(
  value: string,
  options: { allowedHosts?: string[]; resolvedAddresses?: string[]; requireResolvedAddresses?: boolean } = {}
) {
  let url: URL;
  try { url = new URL(value); } catch { return { allowed: false as const, code: "URL_INVALID", url: null }; }
  if (!(["http:", "https:"] as string[]).includes(url.protocol)) return { allowed: false as const, code: "SCHEME_FORBIDDEN", url: null };
  if (url.username || url.password) return { allowed: false as const, code: "CREDENTIALS_FORBIDDEN", url: null };
  if (url.port && !(["80", "443"] as string[]).includes(url.port)) return { allowed: false as const, code: "PORT_FORBIDDEN", url: null };
  const hostname = normalizedHost(url.hostname);
  if (!hostname || hostname === "localhost" || hostname.endsWith(".localhost") || hostname.endsWith(".local") || hostname.endsWith(".internal") || hostname.endsWith(".home.arpa")) return { allowed: false as const, code: "HOST_FORBIDDEN", url: null };
  if (isIP(hostname) && !isPublicNetworkAddress(hostname)) return { allowed: false as const, code: "PRIVATE_ADDRESS", url: null };
  if (options.allowedHosts?.length && !options.allowedHosts.some((host) => hostnameMatches(hostname, host))) return { allowed: false as const, code: "HOST_NOT_ALLOWLISTED", url: null };
  if (options.requireResolvedAddresses && !options.resolvedAddresses?.length) return { allowed: false as const, code: "DNS_RESOLUTION_REQUIRED", url: null };
  if (options.resolvedAddresses?.some((address) => !isPublicNetworkAddress(address))) return { allowed: false as const, code: "DNS_PRIVATE_ADDRESS", url: null };
  url.hash = "";
  return { allowed: true as const, code: "URL_ALLOWED", url: url.toString(), hostname, revalidateRedirects: true as const, pinResolvedAddress: Boolean(options.resolvedAddresses?.length) };
}

export function safeEmploymentDisplayUrl(value: string | null | undefined) {
  if (!value) return null;
  const decision = validateEmploymentEgressUrl(value);
  return decision.allowed ? decision.url : null;
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  return `{${Object.entries(value as Record<string, unknown>).sort(([left], [right]) => left.localeCompare(right)).map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`).join(",")}}`;
}

async function canonicalMultipart(formData: FormData) {
  const entries: string[] = [];
  for (const [key, value] of formData.entries()) {
    if (typeof value === "string") entries.push(`${key}:text:${createHash("sha256").update(value).digest("hex")}`);
    else {
      const hash = createHash("sha256").update(new Uint8Array(await value.arrayBuffer())).digest("hex");
      entries.push(`${key}:file:${value.name}:${value.type}:${value.size}:${hash}`);
    }
  }
  return entries.sort().join("\n");
}

export async function employmentRequestFingerprint(request: Request) {
  const clone = request.clone();
  const contentType = request.headers.get("content-type")?.toLocaleLowerCase("en-US") ?? "";
  let canonicalBody = "";
  if (contentType.includes("application/json")) {
    const body = await clone.json().catch(() => null);
    canonicalBody = stableJson(body);
  } else if (contentType.includes("multipart/form-data")) {
    canonicalBody = await canonicalMultipart(await clone.formData());
  } else {
    canonicalBody = createHash("sha256").update(new Uint8Array(await clone.arrayBuffer())).digest("hex");
  }
  const url = new URL(request.url);
  return createHash("sha256").update(`${request.method.toUpperCase()}\n${url.pathname}\n${url.search}\n${canonicalBody}`).digest("hex");
}
