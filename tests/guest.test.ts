import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";

// A made-up guest word and owner token; the real ones live only in Vercel env vars.
const GUEST = "test-guest-word";
const OWNER = "test-owner-token";
const saved = { ...process.env };

beforeEach(() => {
  process.env.GUEST_TOKEN = GUEST;
  process.env.APP_TOKEN = OWNER;
  delete process.env.BLOB_READ_WRITE_TOKEN;
});
afterEach(() => {
  for (const k of ["GUEST_TOKEN", "APP_TOKEN", "BLOB_READ_WRITE_TOKEN"]) delete process.env[k];
  Object.assign(process.env, saved);
});

const req = (path: string, token?: string, init: { method?: string; body?: string } = {}) =>
  new NextRequest(`http://localhost${path}`, { ...init, headers: token ? { authorization: `Bearer ${token}` } : {} });

describe("guest word", () => {
  it("opens guest mode on the workout route, whatever the case", async () => {
    const { GET } = await import("../src/app/api/workout/route");
    for (const t of [GUEST, GUEST.toUpperCase(), ` ${GUEST} `]) {
      const res = await GET(req("/api/workout", t));
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ guest: true });
    }
  });

  it("still rejects a wrong word", async () => {
    const { GET } = await import("../src/app/api/workout/route");
    expect((await GET(req("/api/workout", "nope"))).status).toBe(401);
  });

  it("does nothing when GUEST_TOKEN isn't set", async () => {
    delete process.env.GUEST_TOKEN;
    const { GET } = await import("../src/app/api/workout/route");
    expect((await GET(req("/api/workout", GUEST))).status).toBe(401);
    expect((await GET(req("/api/workout", ""))).status).toBe(401);
  });

  it("can't save settings or read or write the ride in progress", async () => {
    const settings = await import("../src/app/api/settings/route");
    const ride = await import("../src/app/api/ride/route");
    expect((await settings.PUT(req("/api/settings", GUEST, { method: "PUT", body: "{}" }))).status).toBe(401);
    expect((await ride.GET(req("/api/ride", GUEST))).status).toBe(401);
    expect((await ride.PUT(req("/api/ride", GUEST, { method: "PUT", body: "{}" }))).status).toBe(401);
    expect((await ride.DELETE(req("/api/ride", GUEST, { method: "DELETE" }))).status).toBe(401);
  });
});
