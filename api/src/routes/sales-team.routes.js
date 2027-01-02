'use strict';
const router = require('express').Router();
const { protect } = require('../middleware/auth');
const BaseModel = require('../models/base.model');
const BaseController = require('../controllers/base.controller');
const controller = new BaseController();
const team = require('../services/sales-team');
const { report } = require('../services/sales-team-report');
const qr = require('qrcode');
router.use(protect);
function handle(permission, fn) {
  return async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const user = req.user,
        can = (k, a) => controller.checkPermission(k, a, user);
      if (
        req.isApiKey ||
        !(permission === 'lookup'
          ? can('sales', 'write') || can('user', 'write')
          : can('branch', 'write') && can('user', 'write'))
      )
        team.fail('Sales Team access denied.', 403);
      const s = team.scope(
        req.tenantContext?.licenseId || user.license || user.license_id || BaseModel.license,
        req.tenantContext?.branchId ||
          req.session?.selectedBranchId ||
          req.session?.branch_id ||
          BaseModel.currentBranch ||
          user.branch_id
      );
      if (
        user.branch_access?.length &&
        !user.branch_access.some((x) => String(x.branch_id || x) === String(s.branch_id))
      )
        team.fail('Branch unavailable.', 403);
      const db = await BaseModel.getDb();
      const branch = await db.collection('branches').findOne(
        { _id: s.branch_id, license: s.license },
        {
          projection: {
            sales_team_enable: 1,
            time_zone: 1,
            staff_roster_enable: 1,
            staff_shifts_enable: 1,
          },
        }
      );
      if (!branch || (branch.sales_team_enable !== true && permission !== 'history'))
        team.fail('Sales Team is off.', 403);
      const data = await fn({ db, s, user, branch, body: req.body, query: req.query });
      res.json({ type: 'success', status: true, data });
    } catch (e) {
      const expected = [400, 403, 409, 422].includes(e.status);
      res.status(expected ? e.status : 500).json({
        type: 'error',
        status: false,
        message: expected ? e.message : 'Could not load Sales Team.',
      });
    }
  };
}
function managedInCloud() {
  return process.env.POSNIC_DESKTOP === '1' && process.env.POSNIC_SYNC_PAIRED === '1';
}
function adminView(doc) {
  return {
    managedInCloud: managedInCloud(),
    revision: doc.revision,
    mode: doc.mode,
    people: doc.people.map(({ id, code, name, active, user }) => ({
      id,
      code,
      name,
      active,
      user,
    })),
    plans: doc.plans,
  };
}
const readTeam = handle('admin', async ({ db, s, branch }) => {
  const accounts = await db
    .collection('users')
    .find(
      {
        license: s.license,
        $or: [
          { 'branch_access.branch_id': { $in: [s.branch_id, String(s.branch_id)] } },
          { branch_id: s.branch_id },
        ],
      },
      { projection: { firstname: 1, lastname: 1, username: 1 } }
    )
    .toArray();
  return {
    ...adminView(await team.read(db, s)),
    month: team.monthOf(new Date(), branch.time_zone),
    accounts: accounts.map((u) => ({
      id: String(u._id),
      name: [u.firstname, u.lastname].filter(Boolean).join(' ') || u.username,
    })),
  };
});
const changeTeam = handle('admin', async ({ db, s, user, body }) => {
  if (managedInCloud())
    team.fail('Manage Sales Team on the cloud server. This till uses the synced settings.', 409);
  return adminView(await team.change(db, s, body, user._id));
});
const badge = handle('admin', async ({ db, s, query }) => {
  const p = (await team.read(db, s)).people.find((x) => x.id === query.id && x.active);
  if (!p) team.fail('Choose an active salesperson.');
  return {
    name: p.name,
    code: p.code,
    image: await qr.toDataURL('PNSELL1-' + p.badge, { width: 280, margin: 4 }),
  };
});
const lookup = handle('lookup', async ({ db, s, user, branch }) => {
  const doc = await team.read(db, s);
  const now = team.local(new Date(), branch.time_zone),
    time = now.slice(11);
  const stretches =
    branch.staff_roster_enable === false || branch.staff_shifts_enable === false
      ? []
      : await db
          .collection('shift_schedules')
          .find(
            { ...s, date: now.slice(0, 10), start: { $lte: time }, end: { $gt: time } },
            { projection: { person_id: 1, user_id: 1 } }
          )
          .toArray();
  const people = doc.people
    .filter((p) => p.active)
    .map((p) => ({
      id: p.id,
      name: p.name,
      code: p.code,
      linked: !!p.user,
      self: p.user === String(user._id),
      scheduled: stretches.some(
        (r) => String(r.person_id) === p.id || (p.user && String(r.user_id) === p.user)
      ),
    }));
  return {
    mode: doc.mode,
    people: people.sort(
      (a, b) => Number(b.scheduled) - Number(a.scheduled) || a.name.localeCompare(b.name)
    ),
  };
});
const resolveSeller = handle('lookup', async ({ db, s, user, body }) => {
  if (!body.code) team.fail('Enter a code.');
  return team.resolve(await team.read(db, s), body.code, user._id, true);
});
const monthlyReport = handle('history', async ({ db, s, branch, query }) =>
  report(db, s, await team.read(db, s), query.month, branch.time_zone, String(query.q || ''))
);
const previewPlan = handle('admin', async ({ db, s, branch, body }) => {
  const doc = await team.read(db, s);
  const plan = team.validatePlan(body, doc.people);
  doc.plans.push(plan);
  const result = await report(db, s, doc, plan.month, branch.time_zone, '');
  return { ...result, rows: result.rows.filter((r) => plan.ids.includes(r.id)) };
});
router.get('/manage', readTeam);
router.post('/manage', changeTeam);
router.get('/badge', badge);
router.get('/lookup', lookup);
router.post('/resolve', resolveSeller);
router.get('/report', monthlyReport);
router.post('/preview', previewPlan);
module.exports = router;
