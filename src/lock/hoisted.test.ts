import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { madeDirs, put, tempDir } from "../init/test-support.ts";
import { chromiumState } from "./environment.ts";
import { installedVersion } from "./installed.ts";

afterAll(() => {
  for (const dir of madeDirs()) rmSync(dir, { recursive: true, force: true });
});

function workspace(): { readonly root: string; readonly member: string } {
  const root = tempDir();
  const member = join(root, "packages", "a");
  mkdirSync(member, { recursive: true });
  return { root, member };
}

function installed(dir: string, name: string, version: string): void {
  put(dir, `node_modules/${name}/package.json`, JSON.stringify({ name, version }));
}

function playwright(root: string, revision: unknown = "1234"): void {
  installed(root, "@playwright/test", "1.65.1");
  installed(root, "playwright-core", "1.65.1");
  put(
    root,
    "node_modules/playwright-core/browsers.json",
    JSON.stringify({
      browsers: [
        { name: "firefox", revision: "999" },
        { name: "chromium", revision },
      ],
    }),
  );
}

describe("installedVersion reads hoisted packages and fails closed", () => {
  it("reads root-hoisted and scoped versions from a nested member", () => {
    const { root, member } = workspace();
    installed(root, "typescript", "6.0.3");
    installed(root, "@vitest/coverage-v8", "5.1.0");
    expect(installedVersion(member, "typescript")).toBe("6.0.3");
    expect(installedVersion(member, "@vitest/coverage-v8")).toBe("5.1.0");
  });

  it("does not fall through a malformed nearest copy to the root", () => {
    const { root, member } = workspace();
    installed(root, "typescript", "6.0.3");
    put(member, "node_modules/typescript/package.json", "{ nope");
    expect(installedVersion(member, "typescript")).toBeUndefined();
  });
});

describe("chromiumState resolves Playwright and browsers from hoisted packages", () => {
  it("finds the browser revision and the OS browsers directory from the root", () => {
    const { root, member } = workspace();
    playwright(root);
    const browsers = tempDir();
    put(browsers, "chromium-1234/INSTALLATION_COMPLETE", "");
    expect(chromiumState(member, { PLAYWRIGHT_BROWSERS_PATH: browsers }, "linux", tempDir())).toBe(
      "present",
    );
  });

  it("uses the resolved playwright-core directory when PLAYWRIGHT_BROWSERS_PATH is 0", () => {
    const { root, member } = workspace();
    playwright(root);
    put(
      root,
      "node_modules/playwright-core/.local-browsers/chromium_headless_shell-1234/INSTALLATION_COMPLETE",
      "",
    );
    expect(chromiumState(member, { PLAYWRIGHT_BROWSERS_PATH: "0" }, "linux", tempDir())).toBe(
      "present",
    );
  });

  it("is missing when the hoisted core, browsers.json, or chromium entry is unusable", () => {
    const { root, member } = workspace();
    installed(root, "@playwright/test", "1.65.1");
    expect(chromiumState(member, {}, "linux", tempDir())).toBe("missing");

    playwright(root);
    put(root, "node_modules/playwright-core/browsers.json", "{ nope");
    expect(chromiumState(member, {}, "linux", tempDir())).toBe("missing");

    put(root, "node_modules/playwright-core/browsers.json", JSON.stringify({ browsers: [] }));
    expect(chromiumState(member, {}, "linux", tempDir())).toBe("missing");

    put(root, "node_modules/playwright-core/browsers.json", JSON.stringify({ browsers: "no" }));
    expect(chromiumState(member, {}, "linux", tempDir())).toBe("missing");

    playwright(root, 1234);
    expect(chromiumState(member, {}, "linux", tempDir())).toBe("missing");
  });

  it("is not-installed when only the root package is absent", () => {
    const { member } = workspace();
    expect(chromiumState(member, {}, "linux", tempDir())).toBe("not-installed");
  });

  it("fails closed when a nearer malformed playwright-core shadows the root", () => {
    const { root, member } = workspace();
    playwright(root);
    put(member, "node_modules/playwright-core/package.json", "{ nope");
    expect(chromiumState(member, {}, "linux", tempDir())).toBe("missing");
  });
});
