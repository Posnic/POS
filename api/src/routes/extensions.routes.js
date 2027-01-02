'use strict';
const express = require('express');
const { rateLimit } = require('express-rate-limit');
const auth = require('../middleware/auth');
const { protect } = auth;
const { createHash } = require('node:crypto');
const access = require('../utils/branch-access');
const namespace = require('../services/extension-namespace');
const runtime = require('../services/extension-runtime');
const effects = require('../services/extension-effects');
const catalogue = require('../services/extension-catalog');
const extensionAccess = require('../services/extension-access');
const sharedUpdate = require('../services/extension-shared-update');
const accessPolicy = require('../../../src/extension-access-policy');

function activeManager(user) {
  return (
    !!user &&
    user.activate !== false &&
    user.isActive !== false &&
    access.allowed(user, 'extensions', 'manage')
  );
}

function githubLoginKey(req, scope, user, operator) {
  const actor = String(user?._id || user?.id);
  const login = operator.operatorLogin(req);
  const credential =
    typeof login?.digest === 'string' && /^[a-f0-9]{64}$/.test(login.digest)
      ? ['login', login.digest]
      : typeof login?.sessionID === 'string' && login.sessionID
        ? ['session', login.sessionID]
        : null;
  if (!credential || !/^[a-f0-9]{24}$/i.test(actor) || !activeManager(user))
    access.fail('Sign in as an extension manager to connect GitHub.', 403);
  return createHash('sha256')
    .update(
      JSON.stringify([
        req.db.databaseName,
        String(scope.license),
        String(scope.branchId),
        actor,
        credential,
      ])
    )
    .digest('hex');
}

function createRouter({
  authenticate = protect,
  registry = runtime,
  executor = effects,
  operator = auth,
} = {}) {
  function managerGuard(req, scope, requireSales = false) {
    const actor = String(req.user._id || req.user.id);
    return async () => {
      try {
        const fresh = await operator.revalidateOperator(req);
        if (
          String(fresh._id || fresh.id) === actor &&
          String(req.tenantContext?.licenseId) === String(scope.license) &&
          String(req.tenantContext?.branchId) === String(scope.branchId) &&
          activeManager(fresh) &&
          (!requireSales || access.allowed(fresh, 'sales', 'write'))
        )
          return;
      } catch {
        // Session store errors must never reach the manager or grant access.
      }
      // Record only the original request scope. Never audit the provider
      // response, package, raw URL or credentials. A failed write still denies.
      try {
        const { ObjectId } = require('mongodb');
        await req.db.collection('audit_log').insertOne({
          at: new Date(),
          event: 'access_denied',
          entity: 'extensions',
          license: new ObjectId(String(scope.license)),
          branch_id: new ObjectId(String(scope.branchId)),
          actor_user_id: new ObjectId(actor),
          details: { method: req.method, status: 403 },
        });
      } catch {
        // Audit storage cannot authorize the operation.
      }
      access.fail('Access changed. Sign in and review extension permissions again.', 403);
    };
  }
  function lifecycleActor(req, scope, recovery = false) {
    const revalidate = managerGuard(req, scope);
    return {
      userId: String(req.user._id || req.user.id),
      permissions: ['manage'],
      async beforeWrite(descriptor, action) {
        const approved = await req.db.collection('extension_installations').findOne({
          ...extensionAccess.key(scope, descriptor),
          packageDigest: descriptor.packageDigest,
          enabled: true,
        });
        if (!approved) access.fail('Extension is not approved for this shop.', 403);
        if (action === 'enabled' || action === 'restored')
          extensionAccess.assertNotQuarantined(approved, descriptor.packageDigest);
        if (
          !recovery &&
          (action === 'removed' || action === 'disabled') &&
          (await require('../services/extension-device-policy').required(
            req.db,
            scope,
            descriptor.id
          ))
        )
          access.fail('This extension is required by Posnic. Use Recovery in an emergency.', 409);
        await revalidate();
      },
    };
  }
  const router = express.Router();
  router.use(
    rateLimit({ windowMs: 60000, limit: 600, standardHeaders: 'draft-8', legacyHeaders: false })
  );
  router.get('/recovery', require('../services/extension-recovery-page'));
  router.use(authenticate);
  const installer = express.Router();
  const github = require('../services/extension-github').createSource();
  installer.use(async (req, res, next) => {
    try {
      if (req.isApiKey || !access.allowed(req.user, 'extensions', 'manage'))
        access.fail('Extension management permission required.', 403);
      req.installScope = await access.context(req);
      next();
    } catch (error) {
      respondError(res, error);
    }
  });
  installer.get('/github-sources', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const sources = github.configured
        ? await require('../services/extension-github').installedSources(req.db, req.installScope)
        : [];
      res.json({ sources });
    } catch (error) {
      updateError(res, error);
    }
  });
  installer.post(
    '/github',
    rateLimit({
      windowMs: 60000,
      limit: 30,
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      handler(_req, res) {
        res
          .set('Cache-Control', 'no-store')
          .status(429)
          .json({
            error: {
              code: 'extension_github_busy',
              message: 'Too many repository requests. Wait one minute and try again.',
            },
          });
      },
    }),
    async (req, res) => {
      res.set('Cache-Control', 'no-store');
      try {
        const scope = req.installScope;
        const key = githubLoginKey(req, scope, req.user, operator);
        const revalidate = async () => {
          try {
            const fresh = await operator.revalidateOperator(req);
            if (githubLoginKey(req, scope, fresh, operator) === key) return;
          } catch {
            // Never forward identity-provider or session-store details.
          }
          access.fail('Access changed. Sign in and reconnect GitHub.', 403);
        };
        const result = await github.run(
          key,
          req.body,
          require('../services/extension-install-queue').configuration(),
          () =>
            require('../services/extension-github').installedSources(req.db, scope, {
              includePin: true,
            }),
          (ids) =>
            req.db
              .collection('extension_installations')
              .find(
                { license: scope.license, branch_id: scope.branchId, extensionId: { $in: ids } },
                { projection: { extensionId: 1, quarantinedDigests: 1 } }
              )
              .toArray(),
          revalidate
        );
        if (result.source) {
          const filter = extensionAccess.key(scope, result);
          const installation = await req.db.collection('extension_installations').findOne(filter);
          result.accessRevision = installation?.accessRevision || 0;
          await sharedUpdate.attach(req, result, registry);
          await github.confirm(key, req.body.ref, revalidate);
          const pin = { ...filter, packageDigest: result.packageDigest };
          await req.db
            .collection('extension_release_pins')
            .updateOne(pin, { $set: { source: result.source } }, { upsert: true });
          await github.confirm(key, req.body.ref, revalidate);
        }
        res.json(result);
      } catch (error) {
        respondError(res, error);
      }
    }
  );
  installer.post('/offline-kit', async (req, res) => {
    if (
      req.app?.locals?.extensionSafeMode ||
      !process.env.POSNIC_EXTENSION_KIT_DIR ||
      process.env.POSNIC_EXTENSION_POLICY_SYNC === '1'
    )
      return res.status(409).json({
        error: { code: 'kit_unavailable', message: 'Offline setup is unavailable on this host.' },
      });
    try {
      const items = await require('../services/extension-offline-kit').provision(
        req.db,
        req.installScope
      );
      res.set('Cache-Control', 'no-store').json({ items });
    } catch (error) {
      if (error.code === 'extension_release_withdrawn')
        return res.status(409).json({
          error: {
            code: error.code,
            message: 'This kit contains a withdrawn release. Request an updated kit from Posnic.',
          },
        });
      if (error.code === 'extension_review_unavailable')
        return res.status(409).json({
          error: {
            code: error.code,
            message: 'Refresh the signed approval list before checking the offline kit again.',
          },
        });
      res.status(409).json({
        error: {
          code: 'kit_invalid',
          message:
            'Check the offline kit, trusted keys, expiry and branch. Review existing assignments before retrying.',
        },
      });
    }
  });
  installer.post(
    '/refresh-assignments',
    rateLimit({ windowMs: 60000, limit: 6, standardHeaders: 'draft-8', legacyHeaders: false }),
    async (req, res) => {
      res.set('Cache-Control', 'no-store');
      try {
        if (req.app?.locals?.extensionSafeMode)
          access.fail('Assignment checks are paused in safe mode.', 409);
        const policy = require('../services/extension-device-policy');
        res.json(await policy.refresh(req.db, req.installScope));
      } catch (error) {
        updateError(res, error);
      }
    }
  );
  installer.get('/assignments', async (req, res) => {
    try {
      const items = await require('../services/extension-device-policy').pending(
        req.db,
        req.installScope
      );
      res.set('Cache-Control', 'no-store').json({ items });
    } catch (error) {
      respondError(res, error);
    }
  });
  installer.post('/recommendations', async (req, res) => {
    try {
      const result = await require('../services/extension-recommendations').respond(
        req.db,
        req.installScope,
        String(req.user._id || req.user.id),
        req.body
      );
      res.set('Cache-Control', 'no-store').json(await sharedUpdate.attach(req, result, registry));
    } catch (error) {
      updateError(res, error);
    }
  });
  installer.post('/assignments', async (req, res) => {
    try {
      const staged = await require('../services/extension-device-policy').review(
        req.db,
        req.installScope,
        req.body?.id
      );
      res.set('Cache-Control', 'no-store').json(await sharedUpdate.attach(req, staged, registry));
    } catch {
      res.status(409).json({
        error: {
          code: 'extension_assignment_unavailable',
          message: 'No pending assignment for this shop.',
        },
      });
    }
  });
  function recoveryRoute(path, service) {
    installer
      .route(path)
      .all(async (req, res, next) => {
        res.set('Cache-Control', 'no-store');
        try {
          if (!activeManager(req.user) || !access.allowed(req.user, 'sales', 'write'))
            access.fail('Sales and extension management access required.', 403);
          req.paymentGuard = managerGuard(req, req.installScope, true);
          await req.paymentGuard();
          next();
        } catch (error) {
          respondError(res, error);
        }
      })
      .get(async (req, res) => {
        try {
          res.json(
            await service().list(
              req.db,
              req.installScope,
              String(req.user._id || req.user.id),
              req.query.id
            )
          );
        } catch (error) {
          respondError(res, error);
        }
      })
      .post(async (req, res) => {
        try {
          if (!req.is('application/json')) access.fail('JSON required.', 415);
          res.json(
            await service().settle(
              req.db,
              req.installScope,
              String(req.user._id || req.user.id),
              req.body,
              req.paymentGuard
            )
          );
        } catch (error) {
          respondError(res, error);
        }
      });
  }
  recoveryRoute('/cash-recovery', () => require('../services/extension-cash-recovery'));
  recoveryRoute('/terminal-recovery', () => require('../services/extension-terminal-recovery'));
  installer.get('/emergency', async (req, res) => {
    try {
      const actor = String(req.user._id || req.user.id);
      const items = await require('../services/extension-recovery').list(
        req.db,
        req.installScope,
        actor
      );
      res.set('Cache-Control', 'no-store').json({
        branch: req.installScope.branch.branch_name || String(req.installScope.branchId),
        items,
      });
    } catch (error) {
      respondError(res, error);
    }
  });
  installer.post('/emergency', async (req, res) => {
    try {
      const actor = String(req.user._id || req.user.id);
      const result = await require('../services/extension-recovery').recover(
        req.db,
        req.installScope,
        actor,
        req.body,
        true,
        lifecycleActor(req, req.installScope, true).beforeWrite
      );
      res.set('Cache-Control', 'no-store').json(result);
    } catch (error) {
      respondError(res, error);
    }
  });
  const stockRecovery = require('../services/extension-stock-recovery');
  async function stockReview(req, res) {
    const scope = req.installScope;
    const write = req.method === 'POST';
    const canRead = (user) => activeManager(user) && access.allowed(user, 'items', 'read');
    const guard = async () => {
      let fresh;
      try {
        fresh = await operator.revalidateOperator(req);
      } catch {
        access.fail('Sign in again.', 403);
      }
      if (
        !stockRecovery.enabled() ||
        !canRead(req.user) ||
        !canRead(fresh) ||
        String(fresh._id || fresh.id) !== String(req.user._id || req.user.id) ||
        String(req.tenantContext?.licenseId) !== String(scope.license) ||
        String(req.tenantContext?.branchId) !== String(scope.branchId) ||
        (write &&
          (!access.allowed(fresh, 'items', 'write') || !access.allowed(req.user, 'items', 'write')))
      )
        access.fail('Check branch and item permissions.', 403);
      return access.allowed(fresh, 'items', 'write') && access.allowed(req.user, 'items', 'write');
    };
    res.set('Cache-Control', 'no-store');
    try {
      await guard();
      if (write) {
        if (!req.is('application/json')) access.fail('JSON required.', 415);
        if (req.body?.action === 'use_cloud_name') {
          return res.json(
            await stockRecovery.approveName(
              req.db,
              scope,
              req.body,
              guard,
              String(req.user._id || req.user.id)
            )
          );
        }
        return res.json(await stockRecovery.retry(req.db, scope, req.body, guard));
      }
      const result = await stockRecovery.list(req.db, scope, req.query.after);
      const names = req.query.after === undefined ? await stockRecovery.names(req.db, scope) : [];
      const canReview = await guard();
      res.json({
        ...result,
        ...(names.length && { names, canReview }),
        canRetry: canReview && require('../sync/outbox').isEnabled(),
      });
    } catch (error) {
      if ([403, 409, 415, 422, 503].includes(error.status)) return respondError(res, error);
      res.status(503).json({
        error: { code: 'stock_review_unavailable', message: 'Stock review unavailable.' },
      });
    }
  }
  installer.get('/stock-recovery', stockReview);
  installer.post(
    '/stock-recovery',
    rateLimit({ windowMs: 60000, limit: 30, standardHeaders: 'draft-8', legacyHeaders: false }),
    stockReview
  );
  installer.get('/recovery', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const canRecoverCash = activeManager(req.user) && access.allowed(req.user, 'sales', 'write');
      const { review, after } = req.query;
      if ((review !== undefined || after !== undefined) && !canRecoverCash)
        return res.status(403).json({ error: 'Payment review unavailable.' });
      const items = await require('../services/extension-recovery').list(
        req.db,
        req.installScope,
        undefined,
        canRecoverCash ? managerGuard(req, req.installScope, true) : undefined,
        { review, after }
      );
      res.json({
        items,
        canRecoverCash,
        canRecoverTerminal: canRecoverCash,
        ...(stockRecovery.enabled() &&
          activeManager(req.user) &&
          access.allowed(req.user, 'items', 'read') && { canReviewStock: true }),
      });
    } catch (error) {
      respondError(res, error);
    }
  });
  installer.post('/recovery', async (req, res) => {
    try {
      const actor = String(req.user._id || req.user.id);
      const result = await require('../services/extension-recovery').recover(
        req.db,
        req.installScope,
        actor,
        req.body,
        false,
        lifecycleActor(req, req.installScope, true).beforeWrite
      );
      res.set('Cache-Control', 'no-store').json(await sharedUpdate.attach(req, result, registry));
    } catch (error) {
      if (!error.status)
        return res.status(409).json({
          error: {
            code: 'extension_recovery_unavailable',
            message:
              'No compatible verified copy is available. Leave the extension disabled and install a signed repair.',
          },
        });
      respondError(res, error);
    }
  });
  installer.post('/till-choices', async (req, res) => {
    try {
      const result = await require('../services/extension-till-choices').choose(
        req.db,
        req.installScope,
        String(req.user._id || req.user.id),
        req.body
      );
      res.set('Cache-Control', 'no-store').json(result);
    } catch (error) {
      updateError(res, error);
    }
  });
  installer.get('/marketplace', async (req, res) => {
    try {
      const rows = await req.db
        .collection('extension_installations')
        .find(
          {
            license: req.installScope.license,
            branch_id: req.installScope.branchId,
            $or: [{ enabled: true }, { 'quarantinedDigests.0': { $exists: true } }],
          },
          { projection: { extensionId: 1, enabled: 1, version: 1, quarantinedDigests: 1 } }
        )
        .toArray();
      const installed = new Set(rows.filter((row) => row.enabled).map((row) => row.extensionId));
      const listings = await require('../services/extension-marketplace').browse(installed, rows);
      const choices = await require('../services/extension-till-choices').list(
        req.db,
        req.installScope
      );
      res.set('Cache-Control', 'no-store').json({ listings, choices });
    } catch (error) {
      updateError(res, error);
    }
  });
  installer.post('/marketplace', async (req, res) => {
    try {
      const input = req.body;
      if (typeof input?.id !== 'string' || !/^[a-z][a-z0-9.-]{2,99}$/.test(input.id))
        access.fail('Invalid extension.', 422);
      const scope = req.installScope;
      const installation = await req.db
        .collection('extension_installations')
        .findOne(extensionAccess.key(scope, input));
      const download = input.action === 'download';
      if (!download && installation?.enabled)
        access.fail('Use the installed extension update workflow.', 409);
      const result = await require('../services/extension-marketplace').acquire(
        input,
        download,
        installation
      );
      if (!download) await sharedUpdate.attach(req, result, registry);
      if (!download) result.accessRevision = installation?.accessRevision || 0;
      res.set('Cache-Control', 'no-store').json(result);
    } catch (error) {
      updateError(res, error);
    }
  });
  installer.get('/updates', async (req, res) => {
    try {
      const rows = await req.db
        .collection('extension_installations')
        .find({
          license: req.installScope.license,
          branch_id: req.installScope.branchId,
          enabled: true,
        })
        .toArray();
      const disabled = await req.db
        .collection('extension_namespaces')
        .find({
          license: req.installScope.license,
          branch_id: req.installScope.branchId,
          'lifecycle.enabled': false,
        })
        .toArray();
      const local = registry
        .list()
        .filter(
          (item) =>
            !disabled.some((row) => row.extensionId === item.id) &&
            rows.some(
              (row) => row.extensionId === item.id && row.packageDigest === item.packageDigest
            )
        );
      res.set('Cache-Control', 'no-store').json({
        updates: await require('../services/extension-updates').check({ list: () => local }, rows),
      });
    } catch (error) {
      updateError(res, error);
    }
  });
  installer.post('/updates', async (req, res) => {
    try {
      if (typeof req.body?.id !== 'string' || !/^[a-z][a-z0-9.-]{2,99}$/.test(req.body.id))
        access.fail('Invalid extension.', 422);
      const item = registry.get(req.body.id);
      const row =
        item &&
        (await req.db.collection('extension_installations').findOne({
          license: req.installScope.license,
          branch_id: req.installScope.branchId,
          extensionId: item.id,
          packageDigest: item.packageDigest,
          enabled: true,
        }));
      if (!row) access.fail('This extension is not installed for this shop.', 403);
      const disabled = await req.db.collection('extension_namespaces').findOne({
        license: req.installScope.license,
        branch_id: req.installScope.branchId,
        extensionId: item.id,
        'lifecycle.enabled': false,
      });
      if (disabled && (req.body?.repair !== true || disabled.lifecycle?.installed === false))
        access.fail('Use Recovery to repair an installed extension while disabled.', 409);
      const result = await require('../services/extension-updates').install(
        req.body.id,
        req.installScope,
        registry,
        row
      );
      await sharedUpdate.attach(req, result, registry);
      if (result.accessReview) result.accessRevision = row.accessRevision || 0;
      res.json(result);
    } catch (error) {
      updateError(res, error);
    }
  });
  installer.post(
    '/check-paused-assignment',
    rateLimit({ windowMs: 60000, limit: 6, standardHeaders: 'draft-8', legacyHeaders: false }),
    async (req, res) => {
      res.set('Cache-Control', 'no-store');
      if (req.app?.locals?.extensionSafeMode) return res.status(409).json({ state: 'paused' });
      try {
        const queue = require('../services/extension-install-queue');
        const state = await queue.checkPausedAssignment(
          req.db,
          queue.configuration().root,
          req.installScope,
          req.body
        );
        res.json({ state });
      } catch {
        res
          .status(409)
          .json({ error: { message: 'Cannot check the assignment. Reopen Extensions.' } });
      }
    }
  );
  installer.get('/status', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    let unavailableReason =
      process.env.POSNIC_EXTENSIONS_ROOT &&
      (process.env.POSNIC_EXTENSIONS_PUBLIC_KEY || process.env.POSNIC_EXTENSIONS_PUBLIC_KEY_FILE)
        ? 'configuration'
        : undefined;
    try {
      const queue = require('../services/extension-install-queue'),
        config = queue.configuration();
      unavailableReason = 'queue';
      const pending = queue.read(config.root);
      unavailableReason = 'status';
      const owned =
        pending &&
        pending.license === String(req.installScope.license) &&
        pending.branchId === String(req.installScope.branchId);
      let withdrawal;
      if (pending?.sharedPlan && !owned) {
        const row = await req.db
          .collection('extension_installations')
          .findOne(extensionAccess.key(req.installScope, pending));
        if (row?.pendingAccessConsent?.sharedPlan === pending.sharedPlan)
          withdrawal = {
            id: pending.id,
            version: pending.version,
            packageDigest: pending.packageDigest,
            sharedPlan: pending.sharedPlan,
            expectedRevision: row.accessRevision,
          };
      }
      const status =
        owned || withdrawal ? await queue.reviewPending(req.db, config.root, pending) : undefined;
      // Older dashboards already understand review-required.
      const incompatible = status === 'incompatible-host';
      res.json({
        withdrawal,
        queueStatus: incompatible ? 'review-required' : status,
        ...(incompatible && { queueReason: status }),
        available: true,
        safeMode: !!req.app?.locals?.extensionSafeMode,
        github: github.configured,
        githubAppSlug: github.appSlug,
        canRefreshAssignments:
          !req.app?.locals?.extensionSafeMode &&
          require('../services/extension-device-policy').canRefresh(req.db),
        assignments:
          process.env.POSNIC_EXTENSION_POLICY_SYNC === '1' ||
          !!process.env.POSNIC_EXTENSION_KIT_DIR,
        offlineKit:
          !!process.env.POSNIC_EXTENSION_KIT_DIR &&
          process.env.POSNIC_EXTENSION_POLICY_SYNC !== '1' &&
          !req.app?.locals?.extensionSafeMode,
        pending: owned ? { id: pending.id, version: pending.version } : null,
        sharedQueue: !!(owned && pending.sharedPlan),
        busy: !!pending,
      });
    } catch {
      res.json({
        available: false,
        unavailableReason,
        safeMode: !!req.app?.locals?.extensionSafeMode,
        pending: null,
        busy: false,
      });
    }
  });
  installer.post(
    '/stage',
    express.raw({ type: 'application/octet-stream', limit: '24mb' }),
    async (req, res) => {
      try {
        const options = require('../services/extension-install-queue').configuration();
        const staged = await require('../services/extension-installation').stageExtensionArchive(
          req.body,
          options
        );
        const installation = await req.db
          .collection('extension_installations')
          .findOne(extensionAccess.key(req.installScope, { id: staged.id }));
        if (installation?.quarantinedDigests?.includes(staged.packageDigest))
          access.fail(
            'This release was rolled back in this branch. Choose a different release.',
            409
          );
        staged.archiveReview = require('../services/extension-release-review').checkArchive(staged);
        await sharedUpdate.attach(req, staged, registry);
        res.json({
          selectionDigest: staged.selectionDigest,
          shared: staged.shared,
          rollbackUnavailable: staged.rollbackUnavailable,
          id: staged.id,
          version: staged.version,
          packageDigest: staged.packageDigest,
          existing: staged.existing,
          archiveReview: staged.archiveReview,
          accessReview: staged.accessReview,
          accessRevision: installation?.accessRevision || 0,
        });
      } catch (error) {
        respondError(res, error);
      }
    }
  );
  installer.post('/activate', async (req, res) => {
    try {
      const queue = require('../services/extension-install-queue');
      const options = queue.configuration();
      if (queue.read(options.root))
        access.fail('An installation is already queued. Refresh Extensions.', 409);
      const pending = await queue.queue({
        ...options,
        id: req.body?.id,
        version: req.body?.version,
        scope: req.installScope,
        archiveHash: req.body?.archiveReview?.sha256,
        recovery: req.body?.recovery === true,
        beforeQueue: async (descriptor) => {
          const prior = await req.db
            .collection('extension_installations')
            .findOne(extensionAccess.key(req.installScope, descriptor));
          if (prior?.quarantinedDigests?.includes(descriptor.packageDigest))
            access.fail('This version is quarantined. Choose a different release.', 409);
          if (req.body?.recovery !== true)
            await require('../services/extension-device-policy').assertPinned(
              req.db,
              req.installScope,
              descriptor
            );
          let rollbackFrom;
          if (req.body?.recovery === true) {
            const recovery = await require('../services/extension-recovery').recover(
              req.db,
              req.installScope,
              String(req.user._id || req.user.id),
              { id: descriptor.id, action: 'previous' }
            );
            if (recovery.packageDigest !== descriptor.packageDigest)
              access.fail('The saved version changed.', 409);
            rollbackFrom = recovery.currentDigest;
          }
          if (req.body?.recommendation !== undefined)
            await require('../services/extension-recommendations').assertCurrent(
              req.db,
              req.installScope,
              descriptor,
              req.body.recommendation
            );
          const impact = await sharedUpdate.inspect(
            req.db,
            req.installScope,
            descriptor,
            rollbackFrom
          );
          if (impact?.plan !== req.body?.sharedPlan) sharedUpdate.conflict();
          const reviewedSource = await queue.checkSource(
            req.db,
            req.installScope,
            descriptor.id,
            descriptor.packageDigest
          );
          const assignment =
            req.body.assignment === undefined
              ? undefined
              : await require('../services/extension-device-policy').assertAssignment(
                  req.db,
                  req.installScope,
                  descriptor,
                  req.body.assignment
                );
          if (
            assignment &&
            (assignment.releaseId !== req.body.archiveReview?.sha256 || rollbackFrom)
          )
            access.fail('Review this assigned ZIP again before installing.', 409);
          const review = require('../services/extension-release-review');
          const archiveReview =
            req.body.archiveReview === undefined && (reviewedSource || rollbackFrom)
              ? undefined
              : review.checkReceipt(options.root, descriptor, req.body.archiveReview);
          review.assertApprovedPackage(options.root, descriptor);
          const selectionDigest =
            !rollbackFrom && reviewedSource
              ? await require('../services/extension-github').checkSelection(
                  req.db,
                  req.installScope,
                  descriptor,
                  req.body.selectionDigest,
                  options
                )
              : undefined;
          if (req.body.selectionDigest !== selectionDigest)
            access.fail('Refresh releases and review access again.', 409);
          await extensionAccess.save(
            req.db,
            req.installScope,
            descriptor,
            { userId: String(req.user._id || req.user.id), permissions: ['manage'] },
            req.body?.approval,
            {
              pending: true,
              beforeWrite: managerGuard(req, req.installScope),
              sharedPlan: impact?.plan,
              selectionDigest,
              reviewedSource,
              assignment,
              archiveReview,
            }
          );
          if (impact) {
            const updated = await sharedUpdate.inspect(
              req.db,
              req.installScope,
              descriptor,
              rollbackFrom
            );
            if (updated?.plan !== impact.plan) sharedUpdate.conflict();
            return {
              reviewedSource,
              rollbackFrom,
              sharedPlan: impact.plan,
              waiting: updated.waiting,
            };
          }
          return { reviewedSource, rollbackFrom };
        },
      });
      if (pending.waiting) return res.json({ ...pending, restartRequired: false });
      res.json({ id: pending.id, version: pending.version, restartRequired: true });
    } catch (error) {
      respondError(res, error);
    }
  });
  installer.post('/withdraw-shared', async (req, res) => {
    try {
      const { id, packageDigest, sharedPlan } = req.body || {};
      if (
        typeof id !== 'string' ||
        typeof packageDigest !== 'string' ||
        typeof sharedPlan !== 'string' ||
        !sharedPlan
      )
        sharedUpdate.conflict();
      const row = await req.db
        .collection('extension_installations')
        .findOne(extensionAccess.key(req.installScope, { id }));
      if (
        row?.pendingAccessConsent?.sharedPlan !== sharedPlan ||
        row.pendingAccessConsent.packageDigest !== packageDigest ||
        row.accessRevision !== req.body.expectedRevision
      )
        sharedUpdate.conflict();
      const queue = require('../services/extension-install-queue');
      const { root } = queue.configuration();
      const pending = queue.read(root);
      if (
        pending?.sharedPlan === sharedPlan &&
        pending.id === id &&
        pending.packageDigest === packageDigest
      )
        queue.cancel({ root, scope: pending });
      await extensionAccess.cancelPending(
        req.db,
        req.installScope,
        { id, packageDigest },
        String(req.user._id || req.user.id),
        row.accessRevision
      );
      res.json({ cancelled: true });
    } catch (error) {
      respondError(res, error);
    }
  });
  installer.post('/cancel', async (req, res) => {
    try {
      const queue = require('../services/extension-install-queue');
      const options = queue.configuration(),
        queued = queue.snapshot(options.root);
      if (!queued) return res.json({ cancelled: true });
      const { request: pending, assertQueued } = queued;
      if (
        pending.license !== String(req.installScope.license) ||
        pending.branchId !== String(req.installScope.branchId)
      )
        access.fail('Installation belongs to another shop.', 403);
      function assertCurrent() {
        assertQueued();
        queue.assertCancellable(options.root, pending);
      }
      assertCurrent();
      await extensionAccess.cancelPending(
        req.db,
        req.installScope,
        pending,
        String(req.user._id || req.user.id),
        undefined,
        assertCurrent
      );
      assertQueued();
      queue.cancel({ ...options, scope: req.installScope });
      res.json({ cancelled: true });
    } catch (error) {
      respondError(res, error);
    }
  });
  router.use('/installation', installer);
  router.post('/contributions', async (req, res) => {
    try {
      if (req.isApiKey) access.fail('Staff session required.', 403);
      const scope = await access.context(req);
      res
        .set('Cache-Control', 'no-store')
        .json(
          await require('../services/extension-entity-contributions').list(
            req.db,
            scope,
            req.user,
            registry,
            req.body
          )
        );
    } catch (error) {
      respondError(res, error);
    }
  });
  router.get('/:extensionId/access', async (req, res) => {
    try {
      if (req.isApiKey || !access.allowed(req.user, 'extensions', 'manage'))
        access.fail('Extension management permission required.', 403);
      const descriptor = registry.get(req.params.extensionId);
      if (!descriptor) access.fail('Verified extension unavailable.', 404);
      const scope = await access.context(req);
      const row = await req.db
        .collection('extension_installations')
        .findOne(extensionAccess.key(scope, descriptor));
      if (!row || row.packageDigest !== descriptor.packageDigest)
        access.fail('Extension is not installed for this shop.', 403);
      res.set('Cache-Control', 'no-store').json({
        packageDigest: descriptor.packageDigest,
        review: accessPolicy.review(descriptor.accessPolicy),
        revision: row.accessRevision || 0,
        consent: row.accessConsent || null,
        history: row.accessHistory || [],
        legacy: !descriptor.accessPolicy,
      });
    } catch (error) {
      respondError(res, error);
    }
  });
  router.post('/:extensionId/access', async (req, res) => {
    try {
      if (req.isApiKey || !access.allowed(req.user, 'extensions', 'manage'))
        access.fail('Extension management permission required.', 403);
      const descriptor = registry.get(req.params.extensionId);
      if (!descriptor) access.fail('Verified extension unavailable.', 404);
      const scope = await access.context(req);
      res
        .set('Cache-Control', 'no-store')
        .json(
          await extensionAccess.save(
            req.db,
            scope,
            descriptor,
            { userId: String(req.user._id || req.user.id), permissions: ['manage'] },
            req.body,
            { beforeWrite: managerGuard(req, scope) }
          )
        );
    } catch (error) {
      respondError(res, error);
    }
  });
  router.get('/', async (req, res) => {
    try {
      const { extensions: inventory, canManage } =
        await require('../services/extension-directory').visibleExtensions(req, registry, {
          includeBackground: true,
        });
      // Navigation and workspace clients only consume extensions with a page.
      const extensions = inventory.filter((item) => !item.backgroundOnly);
      const backgroundExtensions = inventory.filter((item) => item.backgroundOnly);
      const offlineKit =
        canManage &&
        !!process.env.POSNIC_EXTENSION_KIT_DIR &&
        process.env.POSNIC_EXTENSION_POLICY_SYNC !== '1';
      res.set('Cache-Control', 'no-store').json({
        extensions,
        canManage,
        ...(backgroundExtensions.length && { backgroundExtensions }),
        ...(offlineKit ? { offlineKit: true } : {}),
        ...(req.app?.locals?.extensionSafeReason
          ? { safeReason: req.app.locals.extensionSafeReason }
          : {}),
      });
    } catch (error) {
      respondError(res, error);
    }
  });
  router.get('/:extensionId/lifecycle-history', async (req, res) => {
    try {
      if (req.isApiKey || !access.allowed(req.user, 'extensions', 'manage'))
        access.fail('Extension management permission required.', 403);
      const scope = await access.context(req);
      if (
        Object.keys(req.query).some((key) => key !== 'before') ||
        (req.query.before !== undefined && !/^[1-9][0-9]{0,15}$/.test(req.query.before))
      )
        access.fail('Invalid lifecycle history cursor.', 422);
      const events = await namespace.readLifecycleAudit(
        req.db,
        scope,
        { id: req.params.extensionId },
        { permissions: ['manage'] },
        req.query.before === undefined ? undefined : Number(req.query.before)
      );
      res
        .set('Cache-Control', 'no-store')
        .json({ events, next: events.length === 50 ? events[events.length - 1].generation : null });
    } catch (error) {
      respondError(res, error);
    }
  });
  router.post('/:extensionId/installed', async (req, res) => {
    try {
      if (req.isApiKey || !access.allowed(req.user, 'extensions', 'manage'))
        access.fail('Extension management permission required.', 403);
      if (
        req.body?.installed === false &&
        (await require('../services/extension-device-policy').required(
          req.db,
          await access.context(req),
          req.params.extensionId
        ))
      )
        access.fail('This extension is required by Posnic. Use Recovery in an emergency.', 409);
      if (req.body?.retainData !== true)
        access.fail('Removal preserves business data. Confirm retainData.', 422);
      const descriptor = registry.get(req.params.extensionId);
      if (!descriptor) access.fail('Verified package is unavailable on this host.', 404);
      const scope = await access.context(req);
      const approved = await req.db.collection('extension_installations').findOne({
        license: scope.license,
        branch_id: scope.branchId,
        extensionId: descriptor.id,
        packageDigest: descriptor.packageDigest,
        enabled: true,
      });
      if (!approved) access.fail('Extension is not approved for this shop.', 403);
      res
        .set('Cache-Control', 'no-store')
        .json(
          await namespace.setInstalled(
            req.db,
            scope,
            descriptor,
            lifecycleActor(req, scope),
            req.body?.installed
          )
        );
    } catch (error) {
      respondError(res, error);
    }
  });
  router.post('/:extensionId/enabled', async (req, res) => {
    try {
      if (req.isApiKey || !access.allowed(req.user, 'extensions', 'manage'))
        access.fail('Extension management permission required.', 403);
      if (
        req.body?.enabled === false &&
        (await require('../services/extension-device-policy').required(
          req.db,
          await access.context(req),
          req.params.extensionId
        ))
      )
        access.fail('This extension is required by Posnic. Use Recovery in an emergency.', 409);
      const descriptor = registry.get(req.params.extensionId);
      if (!descriptor) access.fail('Extension is not installed on this host.', 404);
      const scope = await access.context(req);
      const approved = await req.db.collection('extension_installations').findOne({
        license: scope.license,
        branch_id: scope.branchId,
        extensionId: descriptor.id,
        packageDigest: descriptor.packageDigest,
        enabled: true,
      });
      if (!approved) access.fail('Extension is not approved for this shop.', 403);
      res
        .set('Cache-Control', 'no-store')
        .json(
          await namespace.setEnabled(
            req.db,
            scope,
            descriptor,
            lifecycleActor(req, scope),
            req.body?.enabled
          )
        );
    } catch (error) {
      respondError(res, error);
    }
  });
  router.use('/:extensionId', async (req, res, next) => {
    try {
      const descriptor = registry.get(req.params.extensionId);
      if (!descriptor) access.fail('Extension is not installed on this host.', 404);
      const scope = await access.context(req);
      const approved = await req.db.collection('extension_installations').findOne({
        license: scope.license,
        branch_id: scope.branchId,
        extensionId: descriptor.id,
        packageDigest: descriptor.packageDigest,
        enabled: true,
      });
      if (!approved) access.fail('Extension is not enabled for this shop.', 403);
      let permissionRequest = req;
      if (req.method === 'GET' && req.path === '/connector-context') {
        const digest = req.get('x-posnic-package-digest');
        if (digest !== undefined && digest !== descriptor.packageDigest)
          access.fail('Connector version changed. Relink the active package.', 403);
        const query = { ...req.query };
        const operation = req.get('x-posnic-operation');
        if (query.operation !== undefined || (operation !== undefined && digest === undefined))
          access.fail('Invalid connector operation context.', 422);
        if (operation !== undefined) query.operation = operation;
        req.extensionContextQuery = query;
        permissionRequest = { method: req.method, path: req.path, query };
      }
      const accessRequirements = extensionAccess.routeRequirements(descriptor, permissionRequest);
      extensionAccess.authorize(descriptor, approved, accessRequirements);
      if (descriptor.accessPolicy && !req.isApiKey)
        extensionAccess.authorizeStaff(req.user, accessRequirements);
      if (
        req.isApiKey &&
        !require('../services/extension-connector-context').readerAllowed(req, approved) &&
        !require('../services/extension-external-sales').writerAllowed(req, approved)
      )
        access.fail('Scoped connector reader approval required.', 403);
      const state = await req.db.collection('extension_namespaces').findOne({
        license: scope.license,
        branch_id: scope.branchId,
        extensionId: descriptor.id,
      });
      if (state?.lifecycle?.enabled === false || state?.lifecycle?.installed === false)
        access.fail('Extension is disabled for this shop.', 403);
      const module = descriptor.permissionModule || 'extensions';
      const permissions = (req.isApiKey ? ['read'] : ['read', 'write', 'manage']).filter((action) =>
        access.allowed(req.user, module, action)
      );
      if (!permissions.includes('read')) access.fail('Extension read permission required.', 403);
      const actor = { userId: String(req.user._id || req.user.id), permissions };
      req.extension = { descriptor, scope, actor, orderStorage: state?.data?.orderStorage };
      req.extensionApproval = approved;
      req.extensionPostingAuthorized =
        require('../services/extension-external-sales').writerAllowed(req, approved);
      res.set('Cache-Control', 'no-store');
      next();
    } catch (error) {
      respondError(res, error);
    }
  });
  router.get('/:extensionId/capabilities', (req, res) =>
    res.json({
      extensionApiVersion: 1,
      extensionId: req.extension.descriptor.id,
      version: req.extension.descriptor.version,
      capabilities: registry.capabilities,
      permissions: req.extension.actor.permissions,
      actor: req.extension.actor,
    })
  );
  router.post('/:extensionId/product-measurements', async (req, res) => {
    try {
      await extensionAccess.assertCurrent(req.db, req.extension.scope, req.extension.descriptor, [
        'products.metadata.write',
      ]);
      res.json(await require('../services/extension-product-measurements').request(req));
    } catch (error) {
      respondError(res, error);
    }
  });
  router.post('/:extensionId/host-action', (req, res) => {
    if (req.isApiKey)
      return res.status(403).json({ error: { code: 'extension_staff_session_required' } });
    const actions = ['exportReport', 'document', 'download', 'receipt'];
    if (!actions.includes(req.body?.action))
      return res.status(422).json({ error: { code: 'extension_host_action_invalid' } });
    res.json({ authorized: true });
  });
  router.post('/:extensionId/entity-context', async (req, res) => {
    try {
      if (req.isApiKey) access.fail('Staff session required.', 403);
      res.json(
        await require('../services/extension-entity-contributions').context(
          req.db,
          req.extension.scope,
          req.user,
          req.body
        )
      );
    } catch (error) {
      respondError(res, error);
    }
  });
  router.get('/:extensionId/connector-context', async (req, res) => {
    try {
      if (!req.isApiKey) access.fail('Connector reader identity required.', 403);
      res.json(
        await require('../services/extension-connector-context').readContext({
          db: req.db,
          ...req.extension,
          query: req.extensionContextQuery,
        })
      );
    } catch (error) {
      respondError(res, error);
    }
  });
  router.post('/:extensionId/external-sales', async (req, res) => {
    try {
      const service = require('../services/extension-external-sales');
      if (req.extensionPostingAuthorized !== true)
        access.fail('Dedicated sales posting approval required.', 403);
      res.json(
        await service.postExternalSale({
          db: req.db,
          ...req.extension,
          approval: req.extensionApproval,
          input: req.body,
          notify: async (document) => {
            const { enqueue, REASONS } = require('../sync/outbox');
            await enqueue({ collection: 'sales', documentId: document._id, reason: REASONS.SALE });
            require('../sync/nudge').nudgeSyncAgent();
          },
        })
      );
    } catch (error) {
      respondError(res, error);
    }
  });
  router.get('/:extensionId/view', (req, res) => {
    const descriptor = req.extension.descriptor;
    if (!descriptor.view)
      return res.status(404).json({ error: { code: 'extension_page_unavailable' } });
    res.json({
      extensionId: descriptor.id,
      displayName: descriptor.displayName,
      page: descriptor.page || { header: 'host' },
      view: descriptor.view,
    });
  });
  router.get('/:extensionId/state', async (req, res) => {
    try {
      const e = req.extension;
      res.json(await namespace.readNamespace(req.db, e.scope, e.descriptor, e.actor));
    } catch (error) {
      respondError(res, error);
    }
  });
  router.get('/:extensionId/catalogue', async (req, res) => {
    try {
      if (Object.keys(req.query).some((key) => !['q', 'after'].includes(key)))
        access.fail('Unsupported catalogue query.', 422);
      res.json(
        await catalogue.searchProducts({
          db: req.db,
          scope: req.extension.scope,
          query: req.query.q,
          after: req.query.after,
        })
      );
    } catch (error) {
      respondError(res, error);
    }
  });
  router.post('/:extensionId/connector', async (req, res) => {
    try {
      res.json(
        await require('../services/extension-connector').requestConnector({
          ...req.extension,
          db: req.db,
          input: req.body,
        })
      );
    } catch (error) {
      respondError(res, error);
    }
  });
  router.get('/:extensionId/sales', async (req, res) => {
    try {
      if (Object.keys(req.query).some((key) => key !== 'after'))
        access.fail('Unsupported history query.', 422);
      res.json(
        await require('../services/extension-sales-history').listSales({
          db: req.db,
          ...req.extension,
          after: req.query.after,
        })
      );
    } catch (error) {
      respondError(res, error);
    }
  });
  router.get('/:extensionId/sales-report', async (req, res) => {
    try {
      if (Object.keys(req.query).some((key) => !['day', 'endDay'].includes(key)))
        access.fail('Unsupported report query.', 422);
      res.json(
        await require('../services/extension-sales-history').dailySales({
          db: req.db,
          ...req.extension,
          day: req.query.day,
          endDay: req.query.endDay,
        })
      );
    } catch (error) {
      respondError(res, error);
    }
  });
  router.post('/:extensionId/commands', async (req, res) => {
    try {
      const e = req.extension;
      res.json(
        await namespace.executeNamespace(
          req.db,
          e.scope,
          e.descriptor,
          e.actor,
          {
            requestKey: req.get('Idempotency-Key'),
            expectedRevision: req.body?.expectedRevision,
            command: req.body?.command,
          },
          extensionAccess.guardedExecutor(executor, req.db, e)
        )
      );
    } catch (error) {
      respondError(res, error);
    }
  });
  router.post('/:extensionId/recover', async (req, res) => {
    try {
      const e = req.extension;
      res.json(
        await namespace.recoverNamespace(
          req.db,
          e.scope,
          e.descriptor,
          e.actor,
          extensionAccess.guardedExecutor(executor, req.db, e)
        )
      );
    } catch (error) {
      respondError(res, error);
    }
  });
  router.post('/:extensionId/cash-drawer', async (req, res) => {
    try {
      res.json(
        await require('../services/extension-sale-hardware').claimCashDrawer({
          db: req.db,
          ...req.extension,
          saleId: req.body?.saleId,
        })
      );
    } catch (error) {
      respondError(res, error);
    }
  });
  router.post('/:extensionId/receipt', async (req, res) => {
    try {
      const e = req.extension;
      res.json(
        await require('../services/extension-receipts').readReceipt({
          db: req.db,
          scope: e.scope,
          descriptor: e.descriptor,
          actor: e.actor,
          request: req.body,
        })
      );
    } catch (error) {
      respondError(res, error);
    }
  });
  return router;
}
function updateError(res, error) {
  if (
    error.status === 422 &&
    ['extension_page_contribution_invalid', 'extension_print_profiles_invalid'].includes(error.code)
  )
    return respondError(res, error);
  res.status(error.status || 503).json({
    error: {
      code: 'extension_update_failed',
      message: error.status
        ? error.message
        : 'Unable to complete the update. Your installed extension is unchanged. Please try again.',
    },
  });
}
function respondError(res, error) {
  const status = error.status || error.statusCode;
  const accessMessages = {
    extension_version_quarantined:
      'This release is quarantined for this branch. Choose a different release.',
    extension_state_version_incompatible:
      'No compatible verified copy is available. Leave the extension disabled and install a signed repair.',
    extension_page_contribution_invalid:
      'This package has invalid page settings. Ask the publisher for a corrected release.',
    extension_print_profiles_invalid:
      'This package has invalid print settings. Ask the publisher for a corrected release.',
    extension_incompatible:
      'This package is incompatible with the current Posnic version or capabilities. Choose a compatible release.',
    extension_connector_not_provisioned:
      'The connector is not linked to this extension version for this branch. Ask an administrator to link it before trying again.',
    extension_access_approval_required:
      'This extension needs administrator approval before it can run.',
    extension_access_not_granted:
      'This action needs access that has not been approved for this extension.',
    extension_access_review_stale:
      'The package or its permissions changed. Review the package again.',
    extension_payment_unresolved: 'Resolve the outstanding payment before removing this extension.',
    extension_lifecycle_conflict:
      'The extension changed during this request. Refresh and check its current status.',
    extension_install_queue_changed:
      'The queued installation changed. Reload and review the current request.',
    extension_access_revision_conflict:
      'Access changed while you were reviewing it. Reload and review again.',
    extension_access_legacy_migration_required:
      'This package needs a signed access declaration before installation.',
    extension_access_downgrade_denied:
      'This version would remove permission protection and cannot be activated.',
    extension_resource_staff_permission_required: 'Your staff role does not allow this operation.',
    extension_access_audit_archive_required:
      'Access history needs administrative archival before another change.',
  };
  res.status(status || 500).json({
    error: {
      code: status ? error.code || 'extension_access_denied' : 'extension_operation_unresolved',
      ...(error.outcomeUnknown === true ? { outcomeUnknown: true } : {}),
      message:
        error.outcomeUnknown === true
          ? 'The provider may have accepted this action. Check its status before trying again.'
          : status
            ? accessMessages[error.code] || error.message
            : 'The operation needs recovery. Do not submit another payment.',
    },
  });
}
module.exports = createRouter();
module.exports.createRouter = createRouter;
