import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * PO-7 copy guard: the Overview page became Focus (and Calendar), so no string a person can read says "Overview" any more.
 * Comments are history and stay; identifiers are lowercase (overviewStreams) and never match the capitalised word.
 */
const SRC = join(__dirname, "..");

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return sources(path);
    return /\.(ts|tsx)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [path] : [];
  });
}

/** The code without its comments: block and JSX comments, and // line comments (not the // inside "https://"). */
function stripComments(code: string): string {
  return code.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[\s;{}(),])\/\/.*$/gm, "$1");
}

describe("PO-7 copy guard", () => {
  it("strips comments but keeps strings and URLs", () => {
    expect(stripComments(`/** The Overview */ const a = "Focus"; // Overview\nconst u = "https://x.y/Overview";`)).toBe(` const a = "Focus"; \nconst u = "https://x.y/Overview";`);
    expect(stripComments(`{/* Overview */}<p>Focus</p>`)).toBe(`{}<p>Focus</p>`);
  });

  it("no user-visible string or JSX text in apps/web/src says Overview", () => {
    const hits = sources(SRC).flatMap((file) =>
      stripComments(readFileSync(file, "utf8"))
        .split("\n")
        .flatMap((line, n) => (/\bOverview\b/.test(line) ? [`${relative(SRC, file)}:${n + 1}: ${line.trim()}`] : [])),
    );
    expect(hits).toEqual([]);
  });
});
