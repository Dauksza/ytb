import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";

const request = (path, options) => new Request("https://ytboob.net" + path, options);

test("health reports active catalog count", async () => {
  const db = { prepare(sql) {
    assert.match(sql, /COUNT\(\*\)/);
    return { first: async () => ({total: 42}) };
  }};
  const res = await worker.fetch(request("/healthz"), {DB: db});
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), {ok: true, activeVideos: 42, app: "ytb"});
});

test("health reports missing DB as unavailable", async () => {
  const res = await worker.fetch(request("/healthz"), {});
  assert.equal(res.status, 503);
  assert.equal((await res.json()).ok, false);
});

test("email alone cannot unlock Pro", async () => {
  const res = await worker.fetch(request("/pro/activate", {method: "POST", body: new URLSearchParams({email:"someone@example.com"})}), {});
  assert.equal(res.status, 403);
  assert.equal(res.headers.get("set-cookie"), null);
});

test("unconfigured Stripe does not advertise checkout", async () => {
  const res = await worker.fetch(request("/pro"), {});
  assert.equal(res.status, 200);
  assert.match(await res.text(), /checkout is not yet available/);
  assert.match(res.headers.get("cache-control"), /no-store/);
});
