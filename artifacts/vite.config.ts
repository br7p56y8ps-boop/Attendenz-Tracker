import path from 'path';
import fs from 'fs';
import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

type ReleaseConfig = {
  version: string;
  releaseType: 'major' | 'minor';
  updateMode: 'manual' | 'automatic';
  updateProtocol: number;
  automaticFromVersion: string;
  summary: string;
};
type ReleaseNoteItem = { title: string; summary: string; details?: string };
type ReleaseNotes = { upgrades: ReleaseNoteItem[]; fixes: ReleaseNoteItem[] };

const port = Number(process.env.PORT ?? 3000);

if (Number.isNaN(port) || port <= 0) {
  throw new Error('PORT must be a positive number.');
}

const basePath = process.env.BASE_PATH ?? '/';
const releaseConfigPath = path.resolve(import.meta.dirname, 'release.config.json');
const releaseNotesPath = path.resolve(import.meta.dirname, 'release-notes.json');
const serviceWorkerTemplatePath = path.resolve(import.meta.dirname, 'sw.template.js');

function readReleaseConfig(): ReleaseConfig {
  let config: Partial<ReleaseConfig>;
  try {
    config = JSON.parse(fs.readFileSync(releaseConfigPath, 'utf8')) as Partial<ReleaseConfig>;
  } catch (cause) {
    throw new Error(`Unable to read ${releaseConfigPath}: ${cause instanceof Error ? cause.message : 'invalid JSON'}`);
  }

  if (!config.version || !/^\d+\.\d+\.\d+$/.test(config.version)) {
    throw new Error(`Release version must use three numeric parts, for example 1.6.6; received ${config.version || 'missing'}.`);
  }
  if (config.releaseType !== 'major' && config.releaseType !== 'minor') {
    throw new Error(`Release type must be major or minor; received ${config.releaseType || 'missing'}.`);
  }
  if (config.updateMode !== 'manual' && config.updateMode !== 'automatic') {
    throw new Error(`Update mode must be manual or automatic; received ${config.updateMode || 'missing'}.`);
  }
  if (!Number.isInteger(config.updateProtocol) || config.updateProtocol < 2) {
    throw new Error(`Update protocol must be an integer of at least 2; received ${config.updateProtocol || 'missing'}.`);
  }
  if (!config.automaticFromVersion || !/^\d+\.\d+\.\d+$/.test(config.automaticFromVersion)) {
    throw new Error(`Automatic update threshold must use three numeric parts; received ${config.automaticFromVersion || 'missing'}.`);
  }
  if (!config.summary || !config.summary.trim()) {
    throw new Error('Release summary must not be empty.');
  }
  return config as ReleaseConfig;
}

function readReleaseNotes(version: string): ReleaseNotes {
  let notesByVersion: Record<string, unknown>;
  try {
    notesByVersion = JSON.parse(fs.readFileSync(releaseNotesPath, 'utf8')) as Record<string, unknown>;
  } catch (cause) {
    throw new Error(`Unable to read ${releaseNotesPath}: ${cause instanceof Error ? cause.message : 'invalid JSON'}`);
  }
  const candidate = notesByVersion[version];
  const isNoteList = (items: unknown): items is ReleaseNoteItem[] => Array.isArray(items)
    && items.every(item => item && typeof item === 'object'
      && typeof (item as ReleaseNoteItem).title === 'string'
      && typeof (item as ReleaseNoteItem).summary === 'string'
      && ((item as ReleaseNoteItem).details === undefined || typeof (item as ReleaseNoteItem).details === 'string'));
  if (!candidate || typeof candidate !== 'object'
    || !isNoteList((candidate as Partial<ReleaseNotes>).upgrades)
    || !isNoteList((candidate as Partial<ReleaseNotes>).fixes)) {
    throw new Error(`Missing or invalid release notes for version ${version} in ${releaseNotesPath}.`);
  }
  return {
    upgrades: (candidate as ReleaseNotes).upgrades,
    fixes: (candidate as ReleaseNotes).fixes,
  };
}

function getBuildRevision(): string {
  return process.env.ATTENDENZ_BUILD_REVISION || process.env.CF_PAGES_COMMIT_SHA || process.env.GITHUB_SHA || `local-${Date.now()}`;
}

function silentBuildRevision(): Plugin {
  const revision = getBuildRevision();
  return {
    name: 'attendenz-silent-build-revision',
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'build-revision.json',
        source: JSON.stringify({ revision }, null, 2),
      });
    },
  };
}

function generateReleaseArtifacts(): Plugin {
  return {
    name: 'attendenz-generate-release-artifacts',
    buildStart() {
      readReleaseConfig();
      if (!fs.existsSync(serviceWorkerTemplatePath)) {
        this.error(`Missing service-worker template: ${serviceWorkerTemplatePath}`);
      }
    },
    generateBundle() {
      const release = readReleaseConfig();
      const releaseNotes = readReleaseNotes(release.version);
      const buildRevision = getBuildRevision();
      const template = fs.readFileSync(serviceWorkerTemplatePath, 'utf8');
      const serviceWorker = template
        .replaceAll('__ATTENDENZ_VERSION__', release.version)
        .replaceAll('__ATTENDENZ_UPDATE_MODE__', release.updateMode)
        .replaceAll('__ATTENDENZ_BUILD_REVISION__', buildRevision);
      if (serviceWorker === template) {
        this.error('Service-worker template is missing a release marker.');
      }
      this.emitFile({
        type: 'asset',
        fileName: 'version.json',
        source: `${JSON.stringify({ ...release, buildRevision, releaseNotes }, null, 2)}\n`,
      });
      this.emitFile({
        type: 'asset',
        fileName: 'sw.js',
        source: serviceWorker,
      });
    },
  };
}

export default defineConfig({
  base: basePath,
  define: {
    __ATTENDENZ_BUILD_REVISION__: JSON.stringify(getBuildRevision()),
  },
  plugins: [
    react(),
    tailwindcss(),
    silentBuildRevision(),
    generateReleaseArtifacts(),
  ],
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, 'src'),
    },
    dedupe: ['react', 'react-dom'],
  },
  root: path.resolve(import.meta.dirname),
  build: {
    outDir: path.resolve(import.meta.dirname, 'dist/public'),
    emptyOutDir: true,
    chunkSizeWarningLimit: 900,
    rollupOptions: {
      output: {
        manualChunks: {
          exportPdf: ['jspdf'],
          exportSpreadsheet: ['xlsx-js-style'],
        },
      },
    },
  },
  server: {
    port,
    strictPort: true,
    host: 'localhost',
    allowedHosts: ['localhost', '127.0.0.1', '::1'],
    fs: {
      strict: true,
    },
  },
  preview: {
    port,
    host: 'localhost',
    allowedHosts: ['localhost', '127.0.0.1', '::1'],
  },
});
