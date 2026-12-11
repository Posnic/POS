'use strict';

const express = require('express');
const router = express.Router();
const controller = require('../controllers/purchase-orders.controller');
const { protect } = require('../middleware/auth');

router.use(protect);

// Purchase orders (PO_LIFECYCLE_DESIGN.md) - the plan, never the stock.
router.post('/', controller.create);
router.get('/', controller.list);
router.get('/history', controller.history);
const bills = require('../services/supplier-bills');
function billAction(action) {
  return async (req, res, next) => {
    try {
      res.set('Cache-Control', 'no-store');
      res.json({ type: 'success', data: await bills[action](req) });
    } catch (error) {
      next(error);
    }
  };
}
router.get('/:id/bills', billAction('list'));
router.get('/:id/bills/:billId/attachment', billAction('attachment'));
router.post('/:id/bills', billAction('record'));
router.post('/:id/bills/:billId/payments', billAction('pay'));
router.get('/:id', controller.getById);
router.put('/:id', controller.update);
router.post('/:id/transition', controller.transition);
router.delete('/:id', controller.remove);

module.exports = router;
