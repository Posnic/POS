// src/controllers/install.controller.js
const BaseController = require('./base.controller');
const InstallService = require('../services/install.service');
const { validationResult } = require('express-validator');
const { HTTP_STATUS, ERROR_MESSAGES } = require('../constants/install.constants');

/**
 * Install Controller
 * Handles HTTP requests for installation operations
 * Uses service layer for business logic
 */
class InstallController extends BaseController {
  async confirmInstallation(req, res) {
    res.set('Cache-Control', 'no-store');
    if (!validationResult(req).isEmpty()) return res.sendStatus(400);
    const { attempt, license, email, tenantDb } = req.body;
    if (
      !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress) ||
      !process.env.POSNIC_INSTALL_ATTEMPT ||
      attempt !== process.env.POSNIC_INSTALL_ATTEMPT ||
      typeof license !== 'string' ||
      !/^[a-f0-9]{24}$/.test(license) ||
      typeof email !== 'string' ||
      !email ||
      !req.db ||
      req.db.databaseName !== tenantDb
    )
      return res.sendStatus(403);
    try {
      const { ObjectId } = require('mongodb');
      const scope = { license: new ObjectId(license) };
      const receipt = await req.db
        .collection('installation_receipts')
        .findOne({ _id: attempt, ...scope });
      if (!receipt || !(receipt.completedAt instanceof Date)) return res.sendStatus(404);
      const owner = await req.db.collection('users').findOne(
        {
          ...scope,
          _id: receipt.userId,
          email: email.trim().toLowerCase(),
          usertype: 'super_admin',
          activate: true,
          disabled: { $ne: true },
          isActive: { $ne: false },
          'branch_access.branch_id': receipt.branchId,
        },
        { projection: { _id: 1 } }
      );
      const branch = await req.db
        .collection('branches')
        .findOne({ ...scope, _id: receipt.branchId }, { projection: { _id: 1 } });
      if (!owner || !branch) return res.sendStatus(409);
      // A pending installation can predate routing IDs. Only assign one
      // after the original owner, branch and license have been verified.
      let routeId = receipt.routeId;
      if (routeId === undefined) {
        const receipts = req.db.collection('installation_receipts');
        const filter = { _id: attempt, ...scope, userId: receipt.userId, branchId: receipt.branchId };
        await receipts.updateOne(
          { ...filter, routeId: { $exists: false } },
          { $set: { routeId: require('node:crypto').randomUUID() } }
        );
        routeId = (await receipts.findOne(filter, { projection: { routeId: 1 } }))?.routeId;
      }
      if (typeof routeId !== 'string' || !/^[a-f0-9-]{36}$/.test(routeId)) return res.sendStatus(409);
      return res.json({ confirmed: true, routeId });
    } catch {
      return res.sendStatus(503);
    }
  }

  constructor() {
    super();
    this.service = new InstallService();
  }

  /**
   * Add/Install new Posnic account
   * @param {Object} req - Express request object
   * @param {Object} res - Express response object
   */
  async add(req, res) {
    try {
      res.set('Cache-Control', 'no-store');
      console.log('🎯 Controller received req.body:', {
        register_demo: req.body.register_demo,
        businessType: req.body.businessType,
        register_demo_type: typeof req.body.register_demo,
        db_username: req.body.db_username,
        db_password: req.body.db_password ? '[REDACTED]' : undefined,
      });

      // Validate request (validation middleware should have run)
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        const readableErrors = errors
          .array()
          .map((err) => `${err.param}: ${err.msg}`)
          .join(', ');
        return this.sendError(res, ERROR_MESSAGES.VALIDATION_ERROR, HTTP_STATUS.BAD_REQUEST, {
          errors: errors.array(),
          readable: readableErrors,
        });
      }

      // Call service to process installation
      const response = await this.service.processInstallation(req.body);

      if (response.status === true) {
        return this.sendResponse(res, response.data, response.message, HTTP_STATUS.OK);
      } else {
        return this.sendError(res, response.message, HTTP_STATUS.BAD_REQUEST, response.data);
      }
    } catch (error) {
      console.error('Error in InstallController.add:', error);
      return this.sendError(res, 'Internal server error', HTTP_STATUS.INTERNAL_ERROR, null);
    }
  }

  /**
   * Cleanup all data by license ID
   * @param {Object} req - Express request object
   * @param {Object} res - Express response object
   */
  async cleanup(req, res) {
    try {
      // Validate request (validation middleware should have run)
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        const readableErrors = errors
          .array()
          .map((err) => `${err.param}: ${err.msg}`)
          .join(', ');
        return this.sendError(res, ERROR_MESSAGES.VALIDATION_ERROR, HTTP_STATUS.BAD_REQUEST, {
          errors: errors.array(),
          readable: readableErrors,
        });
      }

      const { license_id } = req.body;

      // Call service to cleanup data
      const response = await this.service.cleanupByLicense(license_id);

      if (response.status === true) {
        return this.sendResponse(res, response.data, response.message, HTTP_STATUS.OK);
      } else {
        return this.sendError(res, response.message, HTTP_STATUS.BAD_REQUEST, response.data);
      }
    } catch (error) {
      console.error('Error in InstallController.cleanup:', error);
      return this.sendError(res, 'Internal server error', HTTP_STATUS.INTERNAL_ERROR, null);
    }
  }
}

module.exports = new InstallController();
