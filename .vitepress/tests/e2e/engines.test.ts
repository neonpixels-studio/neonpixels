import { describe, it, expect } from "vitest";
import {
  createEngineProjects,
  readE2eEngines,
} from "../../../e2e/support/engines";

describe("readE2eEngines", () => {
  it.each([undefined, "", "  "])("defaults to chromium for %j", (raw) => {
    expect(readE2eEngines(raw)).toEqual(["chromium"]);
  });

  it("reads a comma separated list, trimming and de-duplicating", () => {
    expect(readE2eEngines("chromium, webkit,firefox,webkit")).toEqual([
      "chromium",
      "webkit",
      "firefox",
    ]);
  });

  it.each(["safari", "chromium,", "chromium,edge"])("rejects %j", (raw) => {
    expect(() => readE2eEngines(raw)).toThrow(/E2E_ENGINES/);
  });
});

describe("createEngineProjects", () => {
  it("creates one named project per engine with that engine's device", () => {
    const projects = createEngineProjects(["webkit", "firefox"]);
    expect(projects.map((project) => project.name)).toEqual([
      "webkit",
      "firefox",
    ]);
    expect(projects[0].use.defaultBrowserType).toBe("webkit");
    expect(projects[1].use.defaultBrowserType).toBe("firefox");
  });
});
