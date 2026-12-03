import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function createIsolatedTestDataDir(prefix: string): {
  dataDir: string;
  cleanup: () => void;
} {
  const prevDataDir = process.env.SKILLFORGE_DATA_DIR;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}-`));
  process.env.SKILLFORGE_DATA_DIR = dataDir;

  return {
    dataDir,
    cleanup: () => {
      if (prevDataDir === undefined) {
        delete process.env.SKILLFORGE_DATA_DIR;
      } else {
        process.env.SKILLFORGE_DATA_DIR = prevDataDir;
      }
      fs.rmSync(dataDir, {
        recursive: true,
        force: true,
        maxRetries: 4,
        retryDelay: 50,
      });
    },
  };
}
