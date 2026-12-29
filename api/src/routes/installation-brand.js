'use strict';
const fs = require('fs');
const path = require('path');

const BRAND_DIR = process.env.POSNIC_BRAND_DIR || null;
const BRAND_TTL_MS = 30_000;
const { currentDb, currentTenant, isMultiTenant } = require('../db/tenant-context');
const desktop = {};
const cache = new WeakMap();
function useLocalFiles() {
  return BRAND_DIR && !isMultiTenant() && !currentTenant();
}

async function loadBrand() {
  try {
    const local = useLocalFiles();
    const db = local ? desktop : currentDb(require('mongoose').connection.db);
    if (!db) return null;
    const hit = cache.get(db);
    if (hit && Date.now() - hit.at < BRAND_TTL_MS) return hit.brand;
    let brand = null;
    if (local) {
      const file = path.join(BRAND_DIR, 'brand.json');
      if (fs.existsSync(file)) brand = JSON.parse(fs.readFileSync(file, 'utf8'));
    } else {
      brand = await db.collection('app_brand').findOne({ _id: 'brand' });
    }
    if (!brand?.enabled) brand = null;
    cache.set(db, { at: Date.now(), brand });
    return brand;
  } catch {
    // A missing shop context must never fall back to another installation.
    return null;
  }
}

function brandLogoBytes(brand, which) {
  if (useLocalFiles()) {
    const file = path.join(
      BRAND_DIR,
      which === 'loginLogo' ? 'brand-login-logo.png' : 'brand-logo.png'
    );
    return fs.existsSync(file) ? fs.readFileSync(file) : null;
  }
  const val = brand[which];
  if (!val) return null;
  if (Buffer.isBuffer(val)) return val;
  return val.buffer ? Buffer.from(val.buffer) : null;
}

function installBrandRoutes(app) {
  const descriptor = async (_req, res) => {
    const brand = await loadBrand();
    res.set('cache-control', 'no-store');
    if (!brand) return res.json({ enabled: false });
    const descriptor = { enabled: true, name: brand.name || '' };
    // This is public configuration, independent of the requesting host and tenant artwork.
    const origin = process.env.WEBPOS_ACCOUNT_ORIGIN;
    if (origin && /^https:\/\/([a-z0-9-]+\.)+[a-z]{2,63}$/.test(origin)) {
      descriptor.accountOrigin = origin;
    }
    return res.json(descriptor);
  };
  // This path must never fall through to a stock logo.
  const loginLogo = async (_req, res) => {
    res.set('cache-control', 'no-store');
    try {
      const brand = await loadBrand();
      const bytes = brand && (brandLogoBytes(brand, 'loginLogo') || brandLogoBytes(brand, 'logo'));
      if (bytes?.length) return res.type('image/png').send(bytes);
    } catch {
      // The login page retains the business name if a local file is unreadable.
    }
    return res.status(404).end();
  };
  for (const prefix of ['', '/public']) {
    app.get(prefix + '/brand.json', descriptor);
    app.get(prefix + '/brand-login.png', loginLogo);
  }
}

module.exports = { loadBrand, brandLogoBytes, installBrandRoutes };
