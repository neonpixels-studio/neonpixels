import { devices } from "@playwright/test";

export const E2E_ENGINES_ENV = "E2E_ENGINES";

// Each project name is also the Playwright browser it installs.
const ENGINE_DEVICES = {
  chromium: devices["Desktop Chrome"],
  webkit: devices["Desktop Safari"],
  firefox: devices["Desktop Firefox"],
} as const;

export type E2eEngine = keyof typeof ENGINE_DEVICES;

const DEFAULT_ENGINES: E2eEngine[] = ["chromium"];

function isEngine(name: string): name is E2eEngine {
  return Object.hasOwn(ENGINE_DEVICES, name);
}

// Pull requests run Chromium only. The weekly deploy gate sets
// E2E_ENGINES=chromium,webkit,firefox to run all three.
export function readE2eEngines(rawEngines = process.env[E2E_ENGINES_ENV]) {
  if (rawEngines === undefined || rawEngines.trim() === "") {
    return [...DEFAULT_ENGINES];
  }
  const names = rawEngines.split(",").map((name) => name.trim());
  const unknown = names.filter((name) => !isEngine(name));
  if (unknown.length > 0) {
    throw new Error(
      `${E2E_ENGINES_ENV} has unknown engine(s): ${unknown.map((name) => JSON.stringify(name)).join(", ")}. Use any of: ${Object.keys(ENGINE_DEVICES).join(", ")}`,
    );
  }
  return [...new Set(names.filter(isEngine))];
}

export function createEngineProjects(engines: E2eEngine[]) {
  return engines.map((name) => ({ name, use: { ...ENGINE_DEVICES[name] } }));
}
