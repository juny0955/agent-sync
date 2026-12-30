import assert from "node:assert/strict";
import { test } from "node:test";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  applyProfileChanges,
  deserializeProfile,
  parseProfile,
  profileFilePath,
  registerProfiles,
  serializeProfile,
} from "../server/profiles";
import { listProfilesRpc, profileCountRpc } from "../shared/profiles";

type Paseo = PluginServerContext["paseo"];
type Stored = { id: string; name: string; provider: string; [key: string]: any };

/** Mirrors how the 0.23 daemon folds profile writes and answers reads. */
function mockPaseo(initial: Stored[], tamper = (profiles: Stored[]) => profiles) {
  let stored = structuredClone(initial);
  const patches: Record<string, unknown>[] = [];
  const answer = () => ({
    config: {
      appendSystemPrompt: "keep",
      providers: { "my-codex": { extends: "codex" } },
      agentProfiles: structuredClone(stored).map((p) => (p.options ? { ...p, featureValues: { ...p.options } } : p)),
    },
  });
  const paseo = {
    config: {
      get: async () => answer(),
      patch: async (patch: { agentProfiles: Stored[] }) => {
        patches.push(patch);
        const held = stored;
        stored = tamper(
          structuredClone(patch.agentProfiles).map(({ featureValues, options, systemPrompt, ...rest }) => {
            const old = held.find((p) => p.id === rest.id);
            const merged = { ...(options ?? (old?.provider === rest.provider ? old?.options : {})) };
            for (const [key, value] of Object.entries(featureValues ?? {})) {
              if (value === null) delete merged[key];
              else merged[key] = value;
            }
            const prompt = systemPrompt === undefined ? old?.systemPrompt : systemPrompt.trim();
            return {
              ...rest,
              ...(Object.keys(merged).length ? { options: merged } : {}),
              ...(prompt ? { systemPrompt: prompt } : {}),
            } as Stored;
          }),
        );
        return answer();
      },
    },
  } as unknown as Paseo;
  return { paseo, patches, stored: () => stored };
}

const a: Stored = { id: "a", name: "A", provider: "claude", model: "m", options: { effort: "high" }, systemPrompt: "hi" };
const b: Stored = { id: "b", name: "B", provider: "codex", futureField: { x: 1 }, options: { reset: null, apiKey: "local" } };
const code = (expected: string) => (error: any) => error.code === expected;

test("RPCs read with the caller's paseo and expose only the listed fields", async () => {
  const handlers = new Map<unknown, Function>();
  registerProfiles({
    handle: (contract: unknown, handler: Function) => handlers.set(contract, handler),
    get paseo() {
      throw new Error("must not use the plugin's own privileges");
    },
  } as unknown as PluginServerContext);
  const { paseo } = mockPaseo([a, b]);
  assert.deepEqual(await handlers.get(profileCountRpc)!({}, { paseo }), { count: 2 });
  const listed = listProfilesRpc.output.parse(await handlers.get(listProfilesRpc)!({}, { paseo }));
  assert.deepEqual(JSON.parse(JSON.stringify(listed)), {
    profiles: [
      { id: "a", name: "A", provider: "claude", model: "m" },
      { id: "b", name: "B", provider: "codex" },
    ],
  });
});

test("creates, updates and deletes in one patch and keeps unrelated profiles whole", async () => {
  const c: Stored = { id: "c", name: "C", provider: "claude" };
  const d: Stored = { id: "d", name: "D", provider: "codex" };
  const mock = mockPaseo([a, b, c]);
  const next = { id: "a", name: "A2", provider: "claude" };
  await applyProfileChanges(mock.paseo, [
    { id: "a", expected: parseProfile(a), next },
    { id: "c", expected: c, next: null },
    { id: "d", expected: null, next: d },
  ]);
  assert.deepEqual(mock.stored(), [next, b, d]);
  assert.equal(mock.patches.length, 1);
  assert.deepEqual(Object.keys(mock.patches[0]), ["agentProfiles"]);
});

test("refuses stale, duplicate and mismatched requests without writing", async () => {
  const mock = mockPaseo([a, b]);
  const renamed = { ...a, name: "old" };
  const cases: [string, Parameters<typeof applyProfileChanges>[1]][] = [
    ["stale", [{ id: "a", expected: renamed, next: a }]],
    ["stale", [{ id: "a", expected: null, next: a }]],
    ["stale", [{ id: "gone", expected: { ...a, id: "gone" }, next: null }]],
    ["duplicate", [{ id: "a", expected: a, next: null }, { id: "a", expected: a, next: renamed }]],
    ["invalid", [{ id: "a", expected: a, next: { ...a, id: "z" } }]],
    ["invalid", [{ id: "a", expected: null, next: null }]],
    // The stored profile holds a key that cannot be synced: neither overwrite nor delete it.
    ["invalid", [{ id: "b", expected: { id: "b", name: "B", provider: "codex" }, next: null }]],
  ];
  for (const [expected, changes] of cases) {
    await assert.rejects(applyProfileChanges(mock.paseo, changes), code(expected));
  }
  await assert.rejects(
    applyProfileChanges(mockPaseo([a, a]).paseo, [{ id: "a", expected: a, next: null }]),
    code("duplicate"),
  );
  assert.equal(mock.patches.length, 0);
});

test("serializes concurrent applies so the second sees the first", async () => {
  const mock = mockPaseo([a]);
  const results = await Promise.allSettled([
    applyProfileChanges(mock.paseo, [{ id: "a", expected: a, next: { ...a, name: "one" } }]),
    applyProfileChanges(mock.paseo, [{ id: "a", expected: a, next: { ...a, name: "two" } }]),
  ]);
  assert.deepEqual(results.map((r) => r.status), ["fulfilled", "rejected"]);
  assert.equal(mock.stored()[0].name, "one");
});

test("reports when the daemon stored something else", async () => {
  const mock = mockPaseo([a], (profiles) => profiles.map(({ model, ...rest }) => rest as Stored));
  await assert.rejects(
    applyProfileChanges(mock.paseo, [{ id: "a", expected: a, next: { ...a, name: "x" } }]),
    code("unverified"),
  );
});

test("round-trips by id with stable text and safe file names", () => {
  const { path, content } = serializeProfile({ ...a, featureValues: a.options });
  assert.deepEqual(deserializeProfile(path, content), a);
  assert.equal(serializeProfile(Object.fromEntries(Object.entries(a).reverse())).content, content);
  for (const id of ["../../etc/passwd", "a/b", "CON", "A", "\ud800"]) {
    assert.match(profileFilePath(id), /^profiles\/[0-9a-f]{64}\.json$/);
  }
  assert.notEqual(profileFilePath("A"), profileFilePath("a"));
  assert.throws(() => deserializeProfile("../x.json", content), code("invalid"));
});

test("refuses sensitive or unsupported data and never quotes it", () => {
  const secret = `sk-${"x".repeat(30)}`;
  const bad: object[] = [
    { futureField: secret.slice(3) },
    { options: { api_key: "v" } },
    { options: { nested: [{ accessToken: "v" }] } },
    { options: { env: { FOO: "v" } } },
    { systemPrompt: `use ${secret}` },
    { options: { url: "https://user:pw@example.com" } },
    { options: { x: undefined } },
    { options: { x: Number.NaN } },
    { options: { x: new Date() } },
    { options: JSON.parse('{"__proto__": 1}') },
    { options: { x: 1 }, featureValues: { x: 2 } },
    { model: 3 },
    { id: "" },
  ];
  for (const extra of bad) {
    assert.throws(() => serializeProfile({ ...a, ...extra }), (error: any) => {
      assert.equal(error.code, "invalid");
      assert.ok(!error.message.includes(secret.slice(3)));
      return true;
    });
  }
  for (const input of [null, [], "x"]) assert.throws(() => parseProfile(input), code("invalid"));
  assert.throws(
    () => deserializeProfile("p", `{"a": ${secret}`),
    (error: any) => error.code === "invalid" && !error.message.includes("sk-"),
  );
  assert.deepEqual(parseProfile({ ...a, options: { maxTokens: 10, tokenBudget: 5 } }).options, {
    maxTokens: 10,
    tokenBudget: 5,
  });
});

test("rewrites older provider settings as the daemon does", async () => {
  const codex = { id: "x", name: "X", provider: "codex" };
  for (const [options, stored] of [
    [{ fast_mode: true }, { service_tier: "fast" }],
    [{ fast_mode: false }, { service_tier: "default" }],
    [{ fast_mode: null }, { service_tier: null }],
    [{ fast_mode: true, service_tier: "flex" }, { service_tier: "flex" }],
  ]) {
    const mock = mockPaseo([]);
    await applyProfileChanges(mock.paseo, [{ id: "x", expected: null, next: { ...codex, options } }]);
    assert.deepEqual(mock.stored(), [{ ...codex, options: stored }]);
  }
  assert.throws(() => parseProfile({ ...codex, options: { fast_mode: "yes" } }), code("invalid"));
  // Claude's own `fast_mode` is current and stays.
  assert.deepEqual(parseProfile({ ...a, options: { fast_mode: true } }).options, { fast_mode: true });
  const ultra = parseProfile({ ...a, thinkingOptionId: "ultracode" });
  assert.equal(ultra.thinkingOptionId, "xhigh");
  assert.deepEqual(ultra.options, { ultracode: true, effort: "high" });
});

test("refuses older settings on a custom provider before writing", async () => {
  const mock = mockPaseo([]);
  const next = { id: "x", name: "X", provider: "my-codex", options: { fast_mode: true } };
  await assert.rejects(applyProfileChanges(mock.paseo, [{ id: "x", expected: null, next }]), code("invalid"));
  assert.equal(mock.patches.length, 0);
});

test("refuses to overwrite an unrelated edit before patch and detects edits after patch", async () => {
  for (const afterPatch of [false, true]) {
    const mock = mockPaseo([a, { ...a, id: "b" }]);
    const get = mock.paseo.config.get;
    let reads = 0;
    mock.paseo.config.get = async () => {
      if (++reads === (afterPatch ? 3 : 2)) mock.stored()[1].name = "external";
      return get();
    };
    await assert.rejects(
      applyProfileChanges(mock.paseo, [{ id: "a", expected: a, next: { ...a, name: "edited" } }]),
      code(afterPatch ? "unverified" : "stale"),
    );
    assert.equal(mock.patches.length, afterPatch ? 1 : 0);
    assert.equal(mock.stored()[1].name, "external");
  }
});

test("rejects a mismatched patch response even when the stored list matches", async () => {
  const mock = mockPaseo([a]);
  const patch = mock.paseo.config.patch;
  mock.paseo.config.patch = async (input) => {
    const result = await patch(input);
    return { ...result, config: { ...result.config, agentProfiles: [] } };
  };
  await assert.rejects(
    applyProfileChanges(mock.paseo, [{ id: "a", expected: a, next: { ...a, name: "edited" } }]),
    code("unverified"),
  );
  assert.equal(mock.stored()[0].name, "edited");
});
