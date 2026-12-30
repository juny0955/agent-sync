import { createHash } from "node:crypto";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import { listProfilesRpc, profileCountRpc } from "../shared/profiles";

type ConfigApi = Pick<PluginServerContext["paseo"], "config">;
type RawProfile = NonNullable<Awaited<ReturnType<ConfigApi["config"]["get"]>>["config"]["agentProfiles"]>[number];

// Unknown fields are refused, not dropped: a profile we cannot carry whole must not be synced.
const SyncProfileSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string(),
  icon: z.string().optional(),
  color: z.string().optional(),
  provider: z.string().min(1),
  model: z.string().optional(),
  modeId: z.string().optional(),
  thinkingOptionId: z.string().optional(),
  options: z.record(z.string(), z.unknown()).optional(),
  systemPrompt: z.string().optional(),
  notes: z.string().optional(),
});
export type SyncProfile = z.infer<typeof SyncProfileSchema>;

/** `expected: null` creates, `next: null` deletes, both set updates. */
export interface ProfileChange {
  id: string;
  expected: SyncProfile | null;
  next: SyncProfile | null;
}

export type ProfileSyncErrorCode = "invalid" | "duplicate" | "stale" | "unverified";

/** Messages name fields and ids only, never values, so they are safe to log or show. */
export class ProfileSyncError extends Error {
  constructor(
    readonly code: ProfileSyncErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ProfileSyncError";
  }
}

// Matched against keys lowercased with punctuation removed. `maxTokens` and `tokenBudget` are not secrets.
const SENSITIVE_KEY =
  /apikey|accesskey|privatekey|secret|passw|passphrase|credential|authorization|cookie|bearer|token(?!s|budget|limit|count)|(access|auth|refresh|api|session)tokens|^(auth|env|environment|envoverrides|headers|httpheaders)$/;
const SENSITIVE_VALUE =
  /\bsk-[\w-]{20,}|\bgh[pousr]_\w{20,}|\bgithub_pat_\w{20,}|\bglpat-[\w-]{20,}|\bAKIA[0-9A-Z]{16}\b|\bxox[abeprs]-[\w-]{10,}|\bAIza[\w-]{35}|-----BEGIN [A-Z ]*PRIVATE KEY-----|:\/\/[^\s/:@]+:[^\s/@]+@/;

function assertSyncable(value: unknown, path: string): void {
  if (value === null || typeof value === "boolean") return;
  if (typeof value === "number" && Number.isFinite(value)) return;
  if (typeof value === "string") {
    if (SENSITIVE_VALUE.test(value)) {
      throw new ProfileSyncError("invalid", `${path}: 비밀 정보로 보이는 값은 동기화할 수 없습니다.`);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) assertSyncable(value[i], `${path}[${i}]`);
    return;
  }
  if (typeof value === "object") {
    const prototype = Object.getPrototypeOf(value);
    if (prototype === Object.prototype || prototype === null) {
      for (const [key, child] of Object.entries(value)) {
        if (key === "__proto__") {
          throw new ProfileSyncError("invalid", `${path}: 지원하지 않는 키가 있습니다.`);
        }
        if (SENSITIVE_KEY.test(key.toLowerCase().replace(/[^a-z0-9]/g, ""))) {
          throw new ProfileSyncError("invalid", `${path}.${key}: 민감한 키는 동기화할 수 없습니다.`);
        }
        assertSyncable(child, `${path}.${key}`);
      }
      return;
    }
  }
  throw new ProfileSyncError("invalid", `${path}: JSON으로 표현할 수 없는 값입니다.`);
}

/** Key order is fixed so equal data always gives equal text (comparison and Git diffs). */
function canonicalJson(value: unknown): string {
  return JSON.stringify(
    value,
    (_key, child: unknown) =>
      child !== null && typeof child === "object" && !Array.isArray(child)
        ? Object.fromEntries(Object.entries(child).sort(([a], [b]) => (a < b ? -1 : 1)))
        : child,
    2,
  );
}

/**
 * The daemon answers with `featureValues` as a copy of `options`, but on write reads it as a patch
 * over them where null deletes. The copy is dropped so writing a profile back changes nothing.
 */
function withoutFeatureValuesCopy<T extends object>(profile: T): T {
  const { featureValues, ...rest } = profile as T & { featureValues?: unknown; options?: unknown };
  return featureValues !== undefined && canonicalJson(featureValues) === canonicalJson(rest.options)
    ? (rest as unknown as T)
    : profile;
}

/** Rewrites older provider settings the way the daemon does on write, so both sides compare equal. */
function convertLegacySettings(profile: SyncProfile, adapter: string): SyncProfile {
  const { options } = profile;
  if (adapter === "codex" && options && "fast_mode" in options) {
    const { fast_mode: fastMode, ...rest } = options;
    if (fastMode !== null && typeof fastMode !== "boolean") {
      throw new ProfileSyncError("invalid", "profile.options.fast_mode: true, false, null만 지원합니다.");
    }
    if ("service_tier" in rest) return { ...profile, options: rest };
    const serviceTier = fastMode === null ? null : fastMode ? "fast" : "default";
    return { ...profile, options: { ...rest, service_tier: serviceTier } };
  }
  if (adapter === "claude" && profile.thinkingOptionId === "ultracode") {
    return { ...profile, thinkingOptionId: "xhigh", options: { ultracode: true, ...options } };
  }
  return profile;
}

/** The built-in provider a custom one is based on, following `extends` as the daemon does. */
function resolveAdapter(provider: string, providers: Record<string, { extends?: unknown }>): string {
  const seen = new Set<string>();
  let current = provider;
  for (;;) {
    seen.add(current);
    const base = providers[current]?.extends;
    if (typeof base !== "string" || !base || seen.has(base)) return current;
    current = base;
  }
}

/** Validates untrusted profile data and returns it in the form the daemon stores. */
export function parseProfile(input: unknown): SyncProfile {
  assertSyncable(input, "profile");
  const parsed = SyncProfileSchema.safeParse(
    input !== null && typeof input === "object" ? withoutFeatureValuesCopy(input) : input,
  );
  if (!parsed.success) {
    const details = parsed.error.issues.map((issue) => `${issue.path.join(".") || "profile"}: ${issue.message}`);
    throw new ProfileSyncError("invalid", `지원하지 않는 프로필 데이터입니다. ${details.join("; ")}`);
  }
  // The daemon trims prompts and stores neither a blank prompt nor empty options.
  const { options, systemPrompt, ...rest } = convertLegacySettings(parsed.data, parsed.data.provider);
  const prompt = systemPrompt?.trim();
  return {
    ...rest,
    ...(options && Object.keys(options).length > 0 ? { options } : {}),
    ...(prompt ? { systemPrompt: prompt } : {}),
  };
}

/** Hashed because an id is arbitrary text: no traversal, reserved names or case-insensitive clashes. */
export function profileFilePath(id: string): string {
  return `profiles/${createHash("sha256").update(JSON.stringify(id)).digest("hex")}.json`;
}

export function serializeProfile(input: unknown): { path: string; content: string } {
  const profile = parseProfile(input);
  return { path: profileFilePath(profile.id), content: `${canonicalJson(profile)}\n` };
}

/** `path` is relative to the repository root, with `/` separators. */
export function deserializeProfile(path: string, content: string): SyncProfile {
  let data: unknown;
  try {
    data = JSON.parse(content);
  } catch {
    // The parser's own message quotes the file, which may hold a secret.
    throw new ProfileSyncError("invalid", `${path}: 올바른 JSON이 아닙니다.`);
  }
  const profile = parseProfile(data);
  if (profileFilePath(profile.id) !== path) {
    throw new ProfileSyncError("invalid", `${path}: 파일 이름이 프로필 ID와 일치하지 않습니다.`);
  }
  return profile;
}

function assertUniqueIds(items: readonly { id: string }[]): void {
  const seen = new Set<string>();
  for (const { id } of items) {
    if (seen.has(id)) throw new ProfileSyncError("duplicate", `프로필 ID가 중복되었습니다: ${id}`);
    seen.add(id);
  }
}

/** Raw profiles, possibly holding data that must not leave the host: pass each through `serializeProfile`. */
export async function readProfiles(paseo: ConfigApi): Promise<RawProfile[]> {
  const { config } = await paseo.config.get();
  const profiles = config.agentProfiles ?? [];
  assertUniqueIds(profiles);
  return profiles;
}

// An omitted `options` or `systemPrompt` makes the daemon keep the stored one, so clearing is explicit.
function toWrite(profile: SyncProfile): RawProfile {
  return { ...profile, options: profile.options ?? {}, systemPrompt: profile.systemPrompt ?? "" };
}

async function applyChanges(paseo: ConfigApi, input: readonly ProfileChange[]): Promise<void> {
  const changes = input.map(({ id, expected, next }) => ({
    id,
    expected: expected && parseProfile(expected),
    next: next && parseProfile(next),
  }));
  assertUniqueIds(changes);
  for (const { id, expected, next } of changes) {
    if ((!expected && !next) || (expected && expected.id !== id) || (next && next.id !== id)) {
      throw new ProfileSyncError("invalid", `변경 요청의 프로필 ID가 올바르지 않습니다: ${id}`);
    }
  }
  if (changes.length === 0) return;

  const { config: before } = await paseo.config.get();
  const current = before.agentProfiles ?? [];
  assertUniqueIds(current);
  const byId = new Map(changes.map((change) => [change.id, change]));
  for (const { id, expected } of changes) {
    const found = current.find((profile) => profile.id === id);
    const matches = found
      ? expected !== null && canonicalJson(parseProfile(found)) === canonicalJson(expected)
      : expected === null;
    if (!matches) {
      throw new ProfileSyncError("stale", `프로필이 그사이 변경되었습니다. 다시 조회하세요: ${id}`);
    }
  }

  // Only this host knows what a custom provider extends, so its older settings cannot be rewritten
  // in the shared file: refuse them here instead of letting the daemon change them.
  for (const { id, next } of changes) {
    if (next && convertLegacySettings(next, resolveAdapter(next.provider, before.providers ?? {})) !== next) {
      throw new ProfileSyncError("invalid", `이전 형식의 프로바이더 설정(fast_mode 또는 ultracode)은 적용할 수 없습니다: ${id}`);
    }
  }

  const kept = current.map(withoutFeatureValuesCopy);
  const agentProfiles = [
    ...kept.flatMap((profile) => {
      const change = byId.get(profile.id);
      if (!change) return [profile];
      return change.next ? [toWrite(change.next)] : [];
    }),
    ...changes.flatMap(({ expected, next }) => (!expected && next ? [toWrite(next)] : [])),
  ];
  const comparable = (profile: RawProfile) =>
    canonicalJson(byId.has(profile.id) ? parseProfile(profile) : withoutFeatureValuesCopy(profile));
  const expected = agentProfiles.map(comparable);
  const matches = (saved: RawProfile[]) =>
    saved.length === expected.length && saved.every((profile, index) => comparable(profile) === expected[index]);

  // shortcut: another writer can still race the final read, use CAS when the SDK supports it.
  const snapshot = canonicalJson(current);
  if (snapshot !== canonicalJson((await paseo.config.get()).config.agentProfiles ?? [])) {
    throw new ProfileSyncError("stale", "프로필 목록이 그사이 변경되었습니다. 다시 조회하세요.");
  }
  const { config } = await paseo.config.patch({ agentProfiles });
  try {
    const saved = await paseo.config.get();
    if (matches(config.agentProfiles ?? []) && matches(saved.config.agentProfiles ?? [])) return;
  } catch {
    // A failed read or invalid data after patch also leaves the write unverified.
  }
  throw new ProfileSyncError("unverified", "저장된 프로필을 검증하지 못했습니다. 현재 프로필을 확인하세요.");
}

let queue: Promise<unknown> = Promise.resolve();

/** Applies every change in one patch, or none if any is invalid or stale. Use the caller's `paseo`. */
export function applyProfileChanges(paseo: ConfigApi, changes: readonly ProfileChange[]): Promise<void> {
  const result = queue.then(() => applyChanges(paseo, changes));
  queue = result.catch(() => {});
  return result;
}

export function registerProfiles(server: PluginServerContext): void {
  server.handle(profileCountRpc, async (_, { paseo }) => {
    const { config } = await paseo.config.get();
    return { count: config.agentProfiles?.length ?? 0 };
  });
  server.handle(listProfilesRpc, async (_, { paseo }) => {
    const { config } = await paseo.config.get();
    return {
      profiles: (config.agentProfiles ?? []).map(({ id, name, provider, model }) => ({ id, name, provider, model })),
    };
  });
}
