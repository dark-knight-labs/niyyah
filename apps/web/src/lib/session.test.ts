import { afterEach, describe, expect, it, vi } from "vitest";
import { THEME_KEY } from "@/lib/theme";
import { clearSession } from "@/lib/session";

function fakeStorage(initial: Record<string, string>) {
  const store = { ...initial };
  vi.stubGlobal("localStorage", { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v; }, removeItem: (k: string) => { delete store[k]; } });
  return store;
}

describe("clearSession", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("drops both tokens and the theme remembered from the account", () => {
    const store = fakeStorage({ access_token: "a", refresh_token: "r", [THEME_KEY]: "dark", other: "kept" });
    clearSession();
    expect(store).toEqual({ other: "kept" });
  });

  it("still clears the tokens when the theme key cannot be removed (private mode)", () => {
    const store: Record<string, string> = { access_token: "a", refresh_token: "r" };
    vi.stubGlobal("localStorage", { removeItem: (k: string) => { if (k === THEME_KEY) throw new Error("denied"); delete store[k]; } });
    expect(() => clearSession()).not.toThrow();
    expect(store).toEqual({});
  });
});
