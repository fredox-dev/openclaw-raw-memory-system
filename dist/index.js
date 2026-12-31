/**
 * dist/index.js — OpenClaw Plugin Entry Point
 *
 * Raw Memory System v3.1.0
 * Forked from oceanwh/openclaw-memory-system
 *
 * The backup watcher is a standalone daemon built on Node builtins only —
 * no runtime dependency beyond OpenClaw itself.
 *
 * OpenClaw >= 2026.11 only instantiates a plugin entry whose manifest
 * declares activation.onStartup (otherwise it stays metadata-only), and
 * register(api) runs once per scope init — several times per boot and on
 * reloads. Startup work therefore happens here, deferred and guarded.
 * The legacy gateway:startup hook no longer fires for plugin
 * registrations, which silently stopped the watcher between 2026-10-29
 * and 2026-12-31 (fixed in 3.1.0).
 */

const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

let initialized = false;

function getWatcherPath(pluginDir) {
  // Try src/ as sibling of dist/ (plugin root is parent of dist/)
  const srcWatcher = path.join(pluginDir, '..', 'src', 'watcher.js');
  if (fs.existsSync(srcWatcher)) return srcWatcher;

  // Fallback: watcher.js inside dist/ (bundled)
  const distWatcher = path.join(pluginDir, 'watcher.js');
  if (fs.existsSync(distWatcher)) return distWatcher;

  return null;
}

function getBackupBase() {
  return process.env.RAW_MEMORY_BACKUP_PATH ||
    path.join(process.env.OPENCLAW_BASE || path.join(os.homedir(), '.openclaw'), 'raw-memory-backup');
}

function readPidFile(pidFile) {
  try {
    return JSON.parse(fs.readFileSync(pidFile, 'utf8'));
  } catch {
    return null;
  }
}

function isAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function logApi(api, msg) {
  if (api && api.logger && typeof api.logger.info === 'function') api.logger.info(msg);
  else if (api && typeof api.log === 'function') api.log(msg);
}

function reallySpawn(api, watcherScript) {
  const child = spawn('node', [watcherScript], {
    detached: true,
    stdio: 'ignore',
    env: { ...process.env },
  });
  child.unref();
  logApi(api, `Raw memory backup watcher started (PID: ${child.pid})`);
}

function spawnWatcher(api, watcherScript) {
  const pidFile = path.join(getBackupBase(), 'watcher.pid');
  const prev = readPidFile(pidFile);

  if (prev && prev.pid && isAlive(prev.pid)) {
    // Take over if the running watcher predates the current script
    // (covers gateway restarts and plugin updates: the fresh copy of
    // watcher.js has a newer mtime than the running daemon's start)
    let scriptMtime = 0;
    try { scriptMtime = fs.statSync(watcherScript).mtimeMs; } catch {}
    if (prev.startedAtMs && scriptMtime && prev.startedAtMs < scriptMtime) {
      logApi(api, `Raw memory backup: stopping outdated watcher (PID ${prev.pid}) so the updated script takes over`);
      try { process.kill(prev.pid); } catch {}
      setTimeout(() => reallySpawn(api, watcherScript), 2000);
      return;
    }
    logApi(api, `Raw memory backup watcher already running (PID ${prev.pid})`);
    return;
  }
  reallySpawn(api, watcherScript);
}

module.exports = {
  id: 'openclaw-raw-memory-system',
  name: 'OpenClaw Raw Memory System',
  description: 'Raw conversation backup system — zero token cost, full fidelity, searchable.',

  register(api) {
    // register() runs several times per boot and on reloads — init once per process
    if (initialized) return;
    initialized = true;

    const pluginDir = path.dirname(__filename);
    const watcherScript = getWatcherPath(pluginDir);

    if (!watcherScript) {
      logApi(api, `Raw memory backup: watcher script not found in ${pluginDir}`);
      return;
    }

    // Deferred fire-and-forget: let the gateway finish serving startup first
    setTimeout(() => {
      try {
        spawnWatcher(api, watcherScript);
      } catch (e) {
        logApi(api, `Raw memory backup: failed to start watcher: ${e && e.message}`);
      }
    }, 0);
  },
};
