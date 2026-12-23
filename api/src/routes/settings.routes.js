const { requireActions: messagingPermission } = require('../utils/messaging-access');
const { passwordResetLimiter } = require('../middleware/auth-rate-limit');
const express = require('express');
const { demoGuard } = require('../config/demo-mode');
const router = express.Router();
router.use('/wording', require('./wording.routes'));
require('express-validator');
const { protect } = require('../middleware/auth');
const { handleValidationErrors } = require('../middleware/validation');
const authController = require('../controllers/auth.controller');
const upload = require('../middleware/upload');

// Import settings validation middleware
const {
  validateGeneralSetting,
  validateTax,
  validateUnit,
  validateTaxGroup,
  validateDenom,
  validatePayment,
  validateCommonSettings,
  validateChangePassword,
  validateWay2SmsSetting,
  validateTextLocalSmsSetting,
} = require('../middleware/settings.validation');

const settingController = require('../controllers/settings.controller');

// Helper to preserve controller context when used as route handlers
const bindController = (handler) => {
  if (typeof handler !== 'function') {
    throw new TypeError('Invalid controller handler supplied to router');
  }
  return (req, res, next) => handler.call(settingController, req, res, next);
};

// Reference data (country/state/currency/timezone lists): anonymous,
// byte-identical for every caller, changed only by a release. A day in the
// plain HTTP cache turns the repeat ~450ms fetch into 0ms for every browser,
// with or without the service worker (owner: "getJSONState this is not
// covered with service worker?" - it was, but the versioned SW cache resets
// on every deploy; the HTTP cache does not).
const referenceCache = (req, res, next) => {
  res.set('Cache-Control', 'public, max-age=86400, stale-while-revalidate=604800');
  next();
};

// Use the controller instance methods
router.get('/getJSONCountry', referenceCache, bindController(settingController.getJSONCountry));
router.get('/getJSONState', referenceCache, bindController(settingController.getJSONState));
router.get('/getJSONCurrency', referenceCache, bindController(settingController.getJSONCurrency));
router.get('/getJSONTimeZone', referenceCache, bindController(settingController.getJSONTimeZone));

// Legacy unauthenticated endpoints expected under /setting
router.post(
  '/forgotPassword',
  demoGuard,
  passwordResetLimiter,
  bindController(settingController.forgotPassword)
);

// Routes below require authentication
router.use(protect);
router.use(require('../utils/assigned-branches').requireAssignedTargets);
router.post('/receiptDesignQr', bindController(settingController.previewReceiptQr));

router.get('/getDefaultCustomer', bindController(settingController.getDefaultCustomer));

router.get('/getDefaultSupplier', bindController(settingController.getDefaultSupplier));

router.get(
  '/getDefaultCustomerSupplier',
  bindController(settingController.getDefaultCustomerSupplier)
);

router.get('/backupTable', bindController(settingController.backupTable));

/*
 * The tills allowed to print this shop's bills.
 *
 * Behind `protect` like everything else here: allowing a machine to take this
 * shop's bills is a shopkeeper's decision, and the bills carry customer names
 * and totals. The key itself is stored as a digest and never comes back out,
 * so these read as "which machines", not "what are their keys".
 */
router.get('/printTills', bindController(settingController.listPrintTills));
router.post('/printTills', bindController(settingController.allowPrintTill));
router.delete('/printTills/:id', bindController(settingController.forgetPrintTill));

router.put('/starterLocale', bindController(settingController.updateStarterLocale));

// PUT /api/setting/general - Update general settings
router.put(
  '/general',
  validateGeneralSetting,
  handleValidationErrors,
  bindController(settingController.updateGeneralSetting)
);

// Legacy PHP endpoint - PUT /api/setting/updateGeneralSetting
router.put(
  '/updateGeneralSetting',
  validateGeneralSetting,
  handleValidationErrors,
  bindController(settingController.updateGeneralSetting)
);

// Also support POST for backward compatibility
router.post(
  '/updateGeneralSetting',
  validateGeneralSetting,
  handleValidationErrors,
  bindController(settingController.updateGeneralSetting)
);

router.post(
  '/updateCommonSettings',
  validateCommonSettings,
  handleValidationErrors,
  bindController(settingController.updateCommonSettings)
);

router.put(
  '/updateCommonSettings',
  validateCommonSettings,
  handleValidationErrors,
  bindController(settingController.updateCommonSettings)
);

// M4 branch selector: one branch's module switches, read before editing.
router.get('/branchModules', bindController(settingController.getBranchModules));

// T2: the session branch's tax profile - presentation only.
router.get('/taxProfile', bindController(settingController.getTaxProfile));

// Price lists (V4): customer-group pricing, one list per category.
router.get('/priceLists', bindController(settingController.getPriceLists));
router.post('/priceLists', bindController(settingController.savePriceList));
router.delete('/priceLists/:id', bindController(settingController.deletePriceList));

// Modifier groups (V2): Restaurant option sets with min/max + price deltas.
router.get('/modifierGroups', bindController(settingController.getModifierGroups));
router.post('/modifierGroups', bindController(settingController.addModifierGroup));
router.put('/modifierGroups/:id', bindController(settingController.editModifierGroup));
router.delete('/modifierGroups/:id', bindController(settingController.deleteModifierGroup));

router.get('/getTaxAll', bindController(settingController.getTaxAll));
router.get('/getTaxAjaxList', bindController(settingController.getTaxAjaxList));
router.get('/getTaxGroup', bindController(settingController.getTaxGroup));

// PHP: Tax CRUD routes
router.post(
  '/addTax',
  validateTax,
  handleValidationErrors,
  bindController(settingController.addTax)
);
router.post(
  '/editTax',
  validateTax,
  handleValidationErrors,
  bindController(settingController.editTax)
);
router.put(
  '/editTax',
  validateTax,
  handleValidationErrors,
  bindController(settingController.editTax)
);
router.delete('/deleteTax', bindController(settingController.deleteTax));

// PHP: Unit routes
router.get('/getUnitAll', bindController(settingController.getUnitAll));
router.get('/getUnitAjaxList', bindController(settingController.getUnitAjaxList));
router.post(
  '/addUnit',
  validateUnit,
  handleValidationErrors,
  bindController(settingController.addUnit)
);
router.post(
  '/editUnit',
  validateUnit,
  handleValidationErrors,
  bindController(settingController.editUnit)
);
router.put(
  '/editUnit',
  validateUnit,
  handleValidationErrors,
  bindController(settingController.editUnit)
);
router.delete('/deleteUnit', bindController(settingController.deleteUnit));

// PHP: Tax Group routes
router.post(
  '/addTaxGroup',
  validateTaxGroup,
  handleValidationErrors,
  bindController(settingController.addTaxGroup)
);
router.post(
  '/editTaxGroup',
  validateTaxGroup,
  handleValidationErrors,
  bindController(settingController.editTaxGroup)
);
router.put(
  '/editTaxGroup',
  validateTaxGroup,
  handleValidationErrors,
  bindController(settingController.editTaxGroup)
);
router.delete('/deleteTaxGroup', bindController(settingController.deleteTaxGroup));

// Counting cash needs read access only. Changing the list uses the same
// branch capabilities as the existing Settings controls.
const { moduleAccessAllowed } = require('../utils/access-resolver');
function denominationAccess(req, res, next) {
  const action = req.method === 'DELETE' ? 'delete' : 'write';
  if (!moduleAccessAllowed(req.user, 'branch', action)) return res.sendStatus(403);
  const expected = req.query.denomination_branch;
  if (expected !== undefined) {
    const model = settingController.createModelWithContext(req);
    if (!model.branchId || typeof expected !== 'string' || expected !== String(model.branchId)) {
      return res.sendStatus(409);
    }
  }
  return next();
}
async function denominationAmount(req, res, next) {
  try {
    const raw = req.body?.denom_value;
    if (!['string', 'number'].includes(typeof raw)) return res.sendStatus(400);
    const value = String(raw).trim();
    if (!/^\d{1,11}(?:\.\d{1,4})?$/.test(value) || Number(value) <= 0) return res.sendStatus(400);
    const branch = await settingController.createModelWithContext(req).denominationBranch();
    if (!branch) return res.sendStatus(409);
    const { currencyDigits } = require('../utils/currency').policy(branch);
    const fraction = (value.split('.')[1] || '').replace(/0+$/, '');
    if (fraction.length > currencyDigits) return res.sendStatus(400);
    return next();
  } catch (error) {
    return next(error);
  }
}
router.post(
  '/addDenomForm',
  denominationAccess,
  denominationAmount,
  validateDenom,
  handleValidationErrors,
  bindController(settingController.addDenomForm)
);
router.post(
  '/addDenomData',
  denominationAccess,
  denominationAmount,
  validateDenom,
  handleValidationErrors,
  bindController(settingController.addDenomData)
);
router.get('/getDenomAll', bindController(settingController.getDenomAll));
router.put(
  '/editDenomForm',
  denominationAccess,
  denominationAmount,
  validateDenom,
  handleValidationErrors,
  bindController(settingController.editDenomForm)
);
router.delete('/deleteDenom', denominationAccess, bindController(settingController.deleteDenom));

// PHP: Payment routes
router.get('/getPaymentAll', bindController(settingController.getPaymentAll));
router.post(
  '/addPaymentData',
  validatePayment,
  handleValidationErrors,
  bindController(settingController.addPaymentData)
);
router.put(
  '/editPaymentForm',
  validatePayment,
  handleValidationErrors,
  bindController(settingController.editPaymentForm)
);
router.delete('/deletePayment', bindController(settingController.deletePayment));

// PHP: SMS Settings routes
router.post(
  '/updateWay2SmsSetting',
  messagingPermission('manage_settings'),
  validateWay2SmsSetting,
  handleValidationErrors,
  bindController(settingController.updateWay2SmsSetting)
);
router.post(
  '/updateTextLocalSmsSetting',
  messagingPermission('manage_settings'),
  validateTextLocalSmsSetting,
  handleValidationErrors,
  bindController(settingController.updateTextLocalSmsSetting)
);

// PHP: Image routes
router.post(
  '/updateBranchLogo',
  upload.single('file'),
  bindController(settingController.updateBranchLogo)
);
// PHP expects multiple files: kiosk_logo, kiosk_banner, kiosk_homebanner, kiosk_advertisement
router.post(
  '/updateKioskImages',
  upload.fields([
    { name: 'kiosk_logo', maxCount: 1 },
    { name: 'kiosk_banner', maxCount: 1 },
    { name: 'kiosk_homebanner', maxCount: 1 },
    { name: 'kiosk_advertisement', maxCount: 1 },
  ]),
  bindController(settingController.updateKioskImages)
);
router.post('/storedImageData', bindController(settingController.storedImageData));
router.put('/storedImageData', bindController(settingController.storedImageData));
router.delete('/branchImageDelete', bindController(settingController.branchImageDelete));

// PHP: Customer/Supplier Settings routes
router.get('/updateCustomerSettings', bindController(settingController.updateCustomerSettings));
router.get('/updateSupplierSettings', bindController(settingController.updateSupplierSettings));

// PHP: Password routes
router.post(
  '/changePassword',
  demoGuard,
  validateChangePassword,
  handleValidationErrors,
  bindController(settingController.changePassword)
);

// PHP: SMS Receipt route
router.post(
  '/salesSmsReceipt',
  messagingPermission('send_sms'),
  bindController(settingController.salesSmsReceipt)
);

// WhatsApp Receipt routes
router.post(
  '/saveWhatsAppReceipt',
  messagingPermission('manage_automation'),
  bindController(settingController.saveWhatsAppReceipt)
);
router.get('/getWhatsAppReceipt', bindController(settingController.getWhatsAppReceipt));

// PHP: Payment Key routes
router.post('/paymentsKey', bindController(settingController.paymentsKey));
router.post('/phonepepaymentsKey', bindController(settingController.phonepepaymentsKey));

// PHP: Data Management routes
router.delete('/deleteCollection', bindController(settingController.deleteCollection));
router.post(
  '/deleteAllSelectedCollection',
  bindController(settingController.deleteAllSelectedCollection)
);

// PHP: JSON routes
router.get('/getJSONGstState', referenceCache, bindController(settingController.getJSONGstState));

// PHP: Backup routes
router.post('/restoreBackup', bindController(settingController.restoreBackup));

// PHP: Dashboard route
router.get('/getDasboardSalesCount', bindController(settingController.getDasboardSalesCount));

// PHP: Recycle Bin routes
router.get('/getRecycleBin', bindController(settingController.getRecycleBin));
router.get(
  '/autoSuggestionRecycleBinTableField',
  bindController(settingController.autoSuggestionRecycleBinTableField)
);

// PHP: Collection routes
router.get('/getAllCollectionTotal', bindController(settingController.getAllCollectionTotal));

// PHP: Email Setting route
router.post(
  '/emailSetting',
  messagingPermission('manage_settings'),
  bindController(settingController.emailSetting)
);
router.put(
  '/emailSetting',
  messagingPermission('manage_settings'),
  bindController(settingController.emailSetting)
);

// PHP: Kiosk Settings routes
router.post('/kioskAccountSettings', bindController(settingController.kioskAccountSettings));
router.put('/kioskAccountSettings', bindController(settingController.kioskAccountSettings));
router.post('/kioskPrinterSettings', bindController(settingController.kioskPrinterSettings));
router.put('/kioskPrinterSettings', bindController(settingController.kioskPrinterSettings));
router.post('/kioskPayment', bindController(settingController.kioskPayment));
router.put('/kioskPayment', bindController(settingController.kioskPayment));
router.post('/kioskupdateInfo', bindController(settingController.kioskupdateInfo));
router.put('/kioskupdateInfo', bindController(settingController.kioskupdateInfo));

// PHP: Table Order routes
router.post('/addTableOrderData', bindController(settingController.addTableOrderData));
router.get('/getTableOrderAll', bindController(settingController.getTableOrderAll));
router.put('/editTableOrderForm', bindController(settingController.editTableOrderForm));
router.delete('/deleteTableOrder', bindController(settingController.deleteTableOrder));

// PHP: Theme Settings routes
router.get('/getThemeSettings', bindController(settingController.getThemeSettings));
router.post('/updateThemeSettings', bindController(settingController.updateThemeSettings));
router.put('/updateThemeSettings', bindController(settingController.updateThemeSettings));

module.exports = router;
