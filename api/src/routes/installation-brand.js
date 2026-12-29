'use strict';
const fs = require('fs');
const path = require('path');

const BRAND_DIR = process.env.POSNIC_BRAND_DIR || null;
const BRAND_TTL_MS = 30_000;
let brandCache = { at: 0, brand: null };

async function loadBrand() {
  if (Date.now() - brandCache.at < BRAND_TTL_MS) return brandCache.brand;
  let brand = null;
  try {
    if (BRAND_DIR) {
      const file = path.join(BRAND_DIR, 'brand.json');
      if (fs.existsSync(file)) brand = JSON.parse(fs.readFileSync(file, 'utf8'));
    } else {
      const mongoose = require('mongoose');
      if (mongoose.connection && mongoose.connection.readyState === 1) {
        brand = await mongoose.connection.db.collection('app_brand').findOne({ _id: 'brand' });
      }
    }
  } catch (err) {
    brand = null; // branding must never be the reason a till fails to load
  }
  brandCache = { at: Date.now(), brand: brand && brand.enabled ? brand : null };
  return brandCache.brand;
}

function brandLogoBytes(brand, which) {
  if (BRAND_DIR) {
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
    res.json(brand ? { enabled: true, name: brand.name || '' } : { enabled: false });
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
