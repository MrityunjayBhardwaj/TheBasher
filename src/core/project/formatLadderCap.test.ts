// #1980 — the format ladder runs one step per version, and a step that never raises the version is
// an error it names. A fixed cap of 32 once let a v0 file stop one step short of v33 and return
// unmigrated, with no error until schema parse.
import { describe, expect, it } from 'vitest';
import { migrateProjectFormat, registerFormatMigration } from './migrations';
import { PROJECT_FORMAT_VERSION } from './schema';

describe('the project-format ladder (#1980)', () => {
  it('a step that never raises the version throws, naming where it stuck', () => {
    // v−1 is no real format: registering it here touches no step a saved file uses.
    registerFormatMigration(-1, (raw) => raw);
    expect(() => migrateProjectFormat({ formatVersion: -1 })).toThrow(
      `did not reach v${PROJECT_FORMAT_VERSION} in ${PROJECT_FORMAT_VERSION} steps: stuck at v-1`,
    );
  });

  it('a file at v1 climbs every step to the current version', () => {
    // Every real step from v1 up, stopped only by the current version, never by the cap.
    const out = migrateProjectFormat({
      formatVersion: 1,
      id: 'p',
      name: 'p',
      createdAt: 0,
      updatedAt: 0,
      nodeVersions: {},
      state: { nodes: {}, outputs: {} },
    }) as { formatVersion: number };
    expect(out.formatVersion).toBe(PROJECT_FORMAT_VERSION);
  });
});
