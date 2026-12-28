'use strict';
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { readExtensionFile } = require('./extension-file');

function hasStartupWork(root) {
  let entries;
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
  return entries.some(
    (entry) =>
      entry.name === '.activation-request.json' ||
      (entry.isDirectory() &&
        /^[a-z][a-z0-9.-]{2,99}$/.test(entry.name) &&
        ['current', 'activation.pending.json'].some((name) =>
          fs.existsSync(path.join(root, entry.name, name))
        ))
  );
}

// The single-instance desktop owns this profile. Never change pointers, grants,
// activation journals or business records to detect an interrupted launch.
function createStartupGuard(
  profile,
  { manual = false, schedule = setTimeout, cancel = clearTimeout } = {}
) {
  const filename = path.join(profile, '.extension-startup.json');
  let started = false,
    reason = manual ? 'manual' : null,
    ticket,
    timer,
    ready = false,
    failed = false,
    responsive = true;
  function read() {
    try {
      const state = JSON.parse(readExtensionFile(filename, 1024));
      if (![1, 2].includes(state.attempts) || typeof state.ticket !== 'string')
        throw Error('invalid_marker');
      return state;
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  }
  function begin(root) {
    if (started || manual) return reason;
    started = true;
    try {
      const previous = read();
      if (previous?.attempts === 2) return (reason = 'interrupted');
      if (!hasStartupWork(root)) {
        if (previous) fs.unlinkSync(filename);
        return null;
      }
      const token = crypto.randomUUID();
      const temporary = filename + '.' + token + '.tmp';
      const fd = fs.openSync(temporary, 'wx', 0o600);
      try {
        try {
          fs.writeFileSync(
            fd,
            JSON.stringify({ attempts: (previous?.attempts || 0) + 1, ticket: token })
          );
          fs.fsyncSync(fd);
        } finally {
          fs.closeSync(fd);
        }
        fs.renameSync(temporary, filename);
        ticket = token;
      } catch (error) {
        try {
          fs.unlinkSync(temporary);
        } catch {}
        throw error;
      }
    } catch {
      return (reason = 'unavailable');
    }
    return null;
  }
  function stop() {
    if (timer !== undefined) cancel(timer);
    timer = undefined;
  }
  function healthy() {
    stop();
    if (!ticket || !ready || failed || !responsive) return;
    try {
      if (read()?.ticket === ticket) fs.unlinkSync(filename);
      ticket = null;
    } catch {
      /* retain the interruption count if storage is unavailable */
    }
  }
  function interfaceReady() {
    if (!ticket || failed || !responsive || timer !== undefined) return;
    ready = true;
    timer = schedule(healthy, 30000);
    timer?.unref?.();
  }
  function rendererFailed() {
    if (!ticket) return;
    failed = true;
    stop();
  }
  function setResponsive(value) {
    responsive = value;
    if (!value) stop();
    else if (ready) interfaceReady();
  }
  function exitSafeMode() {
    if (!reason) return false;
    try {
      const stat = fs.lstatSync(filename);
      if (!stat.isFile() || stat.isSymbolicLink()) return false;
      fs.unlinkSync(filename);
      return true;
    } catch (error) {
      return error.code === 'ENOENT';
    }
  }
  return {
    begin,
    interfaceReady,
    rendererFailed,
    setResponsive,
    cleanQuit: healthy,
    exitSafeMode,
    get reason() {
      return reason;
    },
  };
}
module.exports = { createStartupGuard };
