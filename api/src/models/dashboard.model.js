const { saleFinancialStages } = require('../helpers/report-profit');
const {
  reportPaymentEntries,
  postedSales,
  reportSaleValue,
  reportSaleTotal,
  reportSaleTax,
  reportStockUnits,
} = require('../helpers/reportable-sales');
const BaseModel = require('./base.model');
const { ObjectId } = require('mongodb');
const path = require('path');

const quotesFile = path.join(__dirname, '..', '..', 'json', 'quotes.json');

const quotes = require(quotesFile).map((quote, index) => ({
  id: quote.id || String(index + 1).padStart(2, '0'),
  quote: quote.quote || quote.text || '',
  tamilquote: quote.tamilquote || quote.text || '',
}));

class DashboardModel extends BaseModel {
  constructor() {
    super('branches');
    this.branchId = null;
    this.licenseId = null;
    this.timeZone = 'UTC';
  }

  getContextMatch(baseMatch = {}) {
    let branchId = this.branchId;

    if (!branchId && BaseModel.currentBranch) {
      branchId = BaseModel.currentBranch;
    }

    const match = {
      ...baseMatch,
    };

    const buildIdMatch = (value) => {
      if (!value) return null;
      const values = [];
      if (value instanceof ObjectId) {
        values.push(value, value.toString());
      } else {
        values.push(value);
        if (ObjectId.isValid(String(value))) {
          values.push(new ObjectId(String(value)));
        }
      }
      return { $in: values };
    };

    if (branchId) {
      match.branch_id = buildIdMatch(branchId);
    } else {
      console.warn('DashboardModel: branch context missing, defaulting to license-level data.');
    }

    if (this.licenseId) {
      match.license = buildIdMatch(this.licenseId);
    }
    return match;
  }

  /**
   * Get dashboard payment mode data
   * @param {Object} data - Filter data with start and end dates
   * @returns {Promise<Object>} - Payment mode statistics
   */
  async getDashboardPaymentModeDataModel(data, currencyDigits = 2) {
    try {
      const salesCollection = await this.getCollection('sales');

      const fromTimestamp = BaseModel.startingDate(data.starting_date, this.timeZone);
      const toTimestamp = BaseModel.endingDate(data.ending_date, this.timeZone);

      const condition = this.getContextMatch({
        date: {
          $gte: new Date(fromTimestamp || 0),
          $lte: new Date(toTimestamp || Date.now()),
        },
        ...postedSales(),
      });

      const paymentModes = await salesCollection
        .aggregate([
          { $match: condition },
          { $project: { payment_entries: reportPaymentEntries() } },
          { $unwind: '$payment_entries' },
          {
            $group: {
              _id: '$payment_entries.k',
              count: { $sum: 1 },
              total_amount: { $sum: { $toDouble: '$payment_entries.v' } },
            },
          },
        ])
        .toArray();
      const paymodeData = [];
      let totalAmount = 0;

      // Calculate total amount
      paymentModes.forEach((mode) => {
        totalAmount += mode.total_amount || 0;
      });

      // Prepare data for each payment mode found in database
      paymentModes.forEach((mode) => {
        const paymentMode = mode._id || 'Others';
        const amount = mode.total_amount || 0;
        const count = mode.count || 0;
        const percentage = totalAmount > 0 ? (amount * 100) / totalAmount : 0;

        paymodeData.push({
          payment_mode: paymentMode,
          sales_count: count,
          amount: parseFloat(amount.toFixed(currencyDigits)), // Frontend expects 'amount' field
          total_amount: parseFloat(amount.toFixed(currencyDigits)),
          percentage: parseFloat(percentage.toFixed(2)),
        });
      });

      // Prepare series data for charts
      const percentageSeries = paymodeData.map((item) => item.percentage);
      const payModeSeries = paymodeData.map((item) => item.payment_mode);

      return {
        status: true,
        data: {
          paymode_data: paymodeData,
          percentage_series: percentageSeries,
          pay_mode_series: payModeSeries,
          total_amount: parseFloat(totalAmount.toFixed(currencyDigits)), // Frontend expects total_amount at root level
        },
        message: 'success',
      };
    } catch (error) {
      console.error('Error in getDashboardPaymentModeDataModel:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  /**
   * Get pending activities (unpaid sales)
   * @param {Object} data - Filter data with start and end dates
   * @returns {Promise<Object>} - List of pending activities
   */
  async getPendingActivitiesModel(data) {
    try {
      console.log('[PENDING ACTIVITIES] ========== START ==========');
      console.log('[PENDING ACTIVITIES] Input data:', data);
      console.log('[PENDING ACTIVITIES] Context:', {
        branchId: this.branchId,
        licenseId: this.licenseId,
      });

      const transactionCollection = await this.getCollection('transaction');

      // Check total transaction count
      const totalCount = await transactionCollection.countDocuments({});
      console.log('[PENDING ACTIVITIES] Total transactions in collection:', totalCount);

      // Sample a transaction to see the actual data structure
      const sampleTransaction = await transactionCollection.findOne({});
      if (sampleTransaction) {
        console.log('[PENDING ACTIVITIES] Sample transaction:', {
          _id: sampleTransaction._id,
          branch_id: sampleTransaction.branch_id,
          branch_id_type: typeof sampleTransaction.branch_id,
          license: sampleTransaction.license,
          license_type: typeof sampleTransaction.license,
          customer_id: sampleTransaction.customer_id,
          customer_name: sampleTransaction.customer_name,
          pending: sampleTransaction.pending,
        });
      }

      const condition = this.getContextMatch({});
      // Match PHP: use branch_id + license without null/exists fallbacks
      const finalCondition = condition;

      console.log(
        '[PENDING ACTIVITIES] Final query condition:',
        JSON.stringify(finalCondition, null, 2)
      );

      // Check matching count with final condition
      const matchingCount = await transactionCollection.countDocuments(finalCondition);
      console.log('[PENDING ACTIVITIES] Matching transactions:', matchingCount);

      const pipeline = [
        { $match: finalCondition },
        {
          $group: {
            _id: {
              customer_id: '$customer_id',
              customer_name: '$customer_name',
            },
            totalInAmount: {
              $sum: {
                $cond: [{ $eq: ['$type', 'in'] }, '$amount', 0],
              },
            },
            totalOutAmount: {
              $sum: {
                $cond: [{ $eq: ['$type', 'out'] }, '$amount', 0],
              },
            },
            totalPendingAmount: { $sum: '$pending' },
          },
        },
        {
          $addFields: {
            totalAmountDue: { $subtract: ['$totalInAmount', '$totalOutAmount'] },
          },
        },
        {
          $addFields: {
            due: {
              $cond: [
                {
                  $and: [{ $lt: ['$totalAmountDue', 0] }, { $gte: ['$totalPendingAmount', 0] }],
                },
                {
                  $round: [{ $add: ['$totalPendingAmount', { $abs: '$totalAmountDue' }] }, 2],
                },
                { $round: ['$totalPendingAmount', 2] },
              ],
            },
          },
        },
        {
          $match: {
            $or: [{ due: { $gt: 0 } }],
          },
        },
        { $sort: { updated_date: -1 } },
        { $limit: 4 },
      ];

      // Run aggregation without the due > 0 filter to see all results
      const pipelineWithoutDueFilter = pipeline.slice(0, -3); // Remove match, sort, limit
      const beforeFilter = await transactionCollection
        .aggregate(pipelineWithoutDueFilter)
        .toArray();

      console.log(
        '[PENDING ACTIVITIES] Results BEFORE due > 0 filter:',
        JSON.stringify(
          beforeFilter.map((doc) => ({
            customer: doc._id?.customer_name,
            totalInAmount: doc.totalInAmount,
            totalOutAmount: doc.totalOutAmount,
            totalPendingAmount: doc.totalPendingAmount,
            totalAmountDue: doc.totalAmountDue,
            due: doc.due,
          })),
          null,
          2
        )
      );

      const aggregateAmount = await transactionCollection.aggregate(pipeline).toArray();

      console.log(
        '[PENDING ACTIVITIES] Aggregation result count AFTER filter:',
        aggregateAmount.length
      );
      console.log('[PENDING ACTIVITIES] Raw results:', JSON.stringify(aggregateAmount, null, 2));

      const transactionData = aggregateAmount
        .map((doc) => BaseModel.simplifyFields(doc))
        .map((doc) => ({
          id: doc._id?.customer_id || '',
          name: doc._id?.customer_name || '',
          wallet: Number(
            (typeof doc.totalAmountDue === 'number' ? doc.totalAmountDue : 0).toFixed(2)
          ),
          pending: Number(
            (typeof doc.totalPendingAmount === 'number' ? doc.totalPendingAmount : 0).toFixed(2)
          ),
          due: Number((typeof doc.due === 'number' ? doc.due : 0).toFixed(2)),
          // PHP sets this from session and then flips it to true; here we always
          // default to false so the modal can be shown by the frontend logic.
          outstandingCustomersModal: false,
        }));

      console.log('[PENDING ACTIVITIES] Final transaction data:', transactionData);
      console.log('[PENDING ACTIVITIES] ========== END ==========');

      return {
        status: true,
        data: transactionData,
        message: 'Success',
      };
    } catch (error) {
      console.error('Error in getPendingActivitiesModel:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  employeeReceiptStages(dateRange, sellerId) {
    const { branch_id: outlet, ...context } = this.getContextMatch({ date: dateRange });
    // Use the saved branch_id when present. Older Node receipts used branch.
    const { $and, ...flags } = postedSales();
    const predicates = [
      {
        $or: [
          { $and },
          {
            branch: { $ne: null },
            created_by: { $ne: null },
            total: { $ne: null },
            sale_process: { $exists: false },
            payment_status: { $ne: 'Cancelled' },
          },
        ],
      },
    ];
    if (outlet)
      predicates.push({ $or: [{ branch_id: outlet }, { branch_id: null, branch: outlet }] });
    // Narrow before converting IDs. The canonical seller check downstream still
    // applies, and the creator only owns receipts without an explicit seller.
    if (sellerId && ObjectId.isValid(String(sellerId))) {
      const ids = [String(sellerId), new ObjectId(String(sellerId))];
      predicates.push({
        $or: [{ user_id: { $in: ids } }, { user_id: null, created_by: { $in: ids } }],
      });
    }
    return [
      { $match: { ...context, ...flags, $and: predicates } },
      {
        $set: {
          seller: {
            $convert: {
              input: { $ifNull: ['$user_id', '$created_by'] },
              to: 'string',
              onError: null,
              onNull: null,
            },
          },
        },
      },
      { $match: { seller: { $nin: [null, ''] } } },
    ];
  }

  employeeSalesStages(dateRange) {
    return [
      ...this.employeeReceiptStages(dateRange),
      {
        $set: {
          amount: {
            $convert: { input: reportSaleValue(), to: 'double', onError: null, onNull: null },
          },
        },
      },
      { $match: { amount: { $gte: 0, $lte: Number.MAX_VALUE } } },
    ];
  }

  /**
   * Get top performers (users with highest sales)
   * @param {Object} data - Filter data with start and end dates
   * @returns {Promise<Object>} - Top performer details
   */
  async getDashboardTopPerformersModel(data) {
    try {
      const salesCollection = await this.getCollection('sales');
      const usersCollection = await this.getCollection('users');

      const fromTimestamp = BaseModel.startingDate(data.starting_date, this.timeZone);
      const toTimestamp = BaseModel.endingDate(data.ending_date, this.timeZone);

      const dateRange = {
        $gte: new Date(fromTimestamp || 0),
        $lte: new Date(toTimestamp || Date.now()),
      };

      const { license } = this.getContextMatch();
      const topPerformer = await salesCollection
        .aggregate([
          ...this.employeeSalesStages(dateRange),
          {
            $group: { _id: '$seller', sales_amount: { $sum: '$amount' }, sales_count: { $sum: 1 } },
          },
          { $sort: { sales_amount: -1, sales_count: -1, _id: 1 } },
          { $limit: 1 },
        ])
        .toArray();

      if (topPerformer.length === 0) {
        return {
          status: true,
          data: {},
          message: 'No sales data found for the period',
        };
      }

      const seller = topPerformer[0]._id;
      const ids = ObjectId.isValid(seller) ? [seller, new ObjectId(seller)] : [seller];
      const userFilter = { _id: { $in: ids } };
      if (license) userFilter.license = license;
      const userData = await usersCollection.findOne(userFilter);

      const result = {
        user_name: userData?.username || 'Unknown',
        user_type: userData?.usertype || 'Staff',
        email: userData?.email || '',
        sales_count: topPerformer[0].sales_count,
        sales_amount: topPerformer[0].sales_amount,
      };

      return {
        status: true,
        data: result,
        message: 'Top performer data retrieved successfully',
      };
    } catch (error) {
      console.error('Error in getDashboardTopPerformersModel:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  async sumCollectionField(collectionName, match, field) {
    const collection = await this.getCollection(collectionName);
    const pipeline = [
      { $match: match },
      {
        $group: {
          _id: null,
          total: {
            $sum:
              collectionName === 'sales' && field === 'items_total'
                ? reportSaleTotal()
                : collectionName === 'sales' && field === 'tax_amount'
                  ? reportSaleTax()
                  : `$${field}`,
          },
        },
      },
    ];
    const [result] = await collection.aggregate(pipeline).toArray();
    if (result === undefined) return 0;
    if (!Number.isFinite(result?.total)) throw new Error('Invalid report total.');
    return result.total;
  }

  async getDashboardBestSellingProductsModel(data, fullRanking = false, category, product) {
    try {
      const salesCollection = await this.getCollection('sales');
      // Only the recorded SKU or name counts. Catalog edits and a reused
      // SKU must not silently combine distinct receipt identities.
      const exact =
        product && new RegExp('^' + product.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&') + '$', 'i');
      const fromTimestamp = fullRanking
        ? data.starting_date
        : BaseModel.startingDate(data.starting_date, this.timeZone);
      const toTimestamp = fullRanking
        ? data.ending_date
        : BaseModel.endingDate(data.ending_date, this.timeZone);
      const match = this.getContextMatch({
        date: {
          $gte: new Date(fromTimestamp || 0),
          $lte: new Date(toTimestamp || Date.now()),
        },
        ...postedSales(),
      });

      const pipeline = [
        { $match: match },
        { $unwind: '$items' },
        // Only the recorded receipt label counts, even after a catalogue move.
        ...(category
          ? [
              {
                $match: {
                  'items.category_name': new RegExp(
                    '^' + category.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&') + '$',
                    'i'
                  ),
                },
              },
            ]
          : []),
        {
          $set: {
            productId: {
              $convert: {
                input: { $ifNull: ['$items.item_id', '$items.item'] },
                to: 'string',
                onError: '',
                onNull: '',
              },
            },
            name: { $ifNull: ['$items.item_name', '$items.name'] },
            sku: { $ifNull: ['$items.item_sku', ''] },
          },
        },
        ...(exact ? [{ $match: { $or: [{ name: exact }, { sku: exact }] } }] : []),
        {
          $group: {
            _id: {
              $switch: {
                branches: [
                  { case: { $ne: ['$productId', ''] }, then: { id: '$productId' } },
                  { case: { $ne: ['$sku', ''] }, then: { sku: '$sku' } },
                ],
                default: { name: '$name' },
              },
            },
            name: { $max: '$name' },
            sku: { $max: '$sku' },
            total_qty: { $sum: reportStockUnits() },
            total_amount: { $sum: { $ifNull: ['$items.total_amount', '$items.total'] } },
          },
        },
        { $match: { total_qty: { $gt: 0 } } },
        { $sort: { total_qty: -1, name: 1, _id: 1 } },
        ...(fullRanking ? [] : [{ $limit: 5 }]),
      ];

      const result = await salesCollection
        .aggregate(pipeline, { allowDiskUse: true, maxTimeMS: 15000 })
        .toArray();
      const bestSellingProducts = result.map((item) => ({
        item_name:
          item.name || item.sku || (typeof item._id === 'string' ? item._id : 'Unnamed item'),
        ...(item._id?.id ? { item_id: item._id.id } : {}),
        ...(item.sku ? { item_sku: item.sku } : {}),
        total_qty: Number((item.total_qty || 0).toFixed(9)),
        total_amount: parseFloat((item.total_amount || 0).toFixed(2)),
      }));

      return {
        status: true,
        data: { best_selling_products: bestSellingProducts },
        message: 'dashboard report successfully',
      };
    } catch (error) {
      console.error('Error in getDashboardBestSellingProductsModel:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  async getDashboardSalesPurchaseModel(data) {
    try {
      const salesCollection = await this.getCollection('sales');
      const purchaseCollection = await this.getCollection('receivings');
      const fromTimestamp = BaseModel.startingDate(data.starting_date, this.timeZone);
      const toTimestamp = BaseModel.endingDate(data.ending_date, this.timeZone);

      const salesMatch = this.getContextMatch({
        date: {
          $gte: new Date(fromTimestamp || 0),
          $lte: new Date(toTimestamp || Date.now()),
        },
        ...postedSales(),
      });
      const purchaseMatch = this.getContextMatch({
        date: {
          $gte: new Date(fromTimestamp || 0),
          $lte: new Date(toTimestamp || Date.now()),
        },
        /* Deny-list, not allow-list. Legacy and imported rows carry other
           spellings ('completed', absent entirely) and an allow-list of two
           words silently dropped them from every purchase report and
           dashboard number - the owner's "purchase not showing report".
           Goods are IN unless the status says they never arrived. */
        receiving_status: { $nin: ['Open', 'Cancelled', 'FullReturn'] },
      });

      const [salesTotal, purchaseTotal] = await Promise.all([
        this.sumCollectionField('sales', salesMatch, 'items_total'),
        this.sumCollectionField('receivings', purchaseMatch, 'items_total'),
      ]);

      const dataSet = [
        { month: data.filter || 'total', sales: salesTotal, purchase: purchaseTotal },
      ];

      return {
        status: true,
        data: dataSet,
        message: 'dashboard report successfully',
      };
    } catch (error) {
      console.error('Error in getDashboardSalesPurchaseModel:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  /*
   * A period's profit, the way a shop owner asks it: what came in, what the
   * goods actually cost, what else was spent, and what is left.
   *
   * Cost of goods sold is total_companyprice - the cost captured on each sale
   * as it happened - so this is real historical margin, not today's cost
   * applied to last month's sales. Net profit is the accounting figure,
   * revenue - COGS - expenses. Purchases (stock bought this period) is reported
   * alongside as cash out, and a cash-flow line (sales - purchases - expenses)
   * too, because the two answer different questions and an owner wants both.
   */
  async getProfitSummaryModel(data, currencyDigits = 2) {
    try {
      const from = new Date(BaseModel.startingDate(data.starting_date, this.timeZone) || 0);
      const to = new Date(BaseModel.endingDate(data.ending_date, this.timeZone) || Date.now());
      const inRange = { date: { $gte: from, $lte: to } };

      const salesMatch = this.getContextMatch({
        ...inRange,
        ...postedSales(),
      });
      const purchaseMatch = this.getContextMatch({
        ...inRange,
        /* Deny-list, not allow-list. Legacy and imported rows carry other
           spellings ('completed', absent entirely) and an allow-list of two
           words silently dropped them from every purchase report and
           dashboard number - the owner's "purchase not showing report".
           Goods are IN unless the status says they never arrived. */
        receiving_status: { $nin: ['Open', 'Cancelled', 'FullReturn'] },
      });
      const expenseMatch = this.getContextMatch({
        ...inRange,
        ...require('../utils/cash-book-debits')(),
      });

      const salesCol = await this.getCollection('sales');
      const [financials, returns, purchases, expenses, damage] = await Promise.all([
        salesCol
          .aggregate([
            { $match: salesMatch },
            ...saleFinancialStages(),
            {
              $group: {
                _id: null,
                revenue: { $sum: '$_profitNet' },
                cogs: { $sum: '$_profitCost' },
                gross: { $sum: '$_profitGross' },
              },
            },
          ])
          .toArray(),
        this.sumCollectionField('sales', salesMatch, 'items_return_total'),
        this.sumCollectionField('receivings', purchaseMatch, 'items_total'),
        this.sumCollectionField('expenses', expenseMatch, 'amount'),
        require('../helpers/return-loss')(this, inRange.date),
      ]);
      const { revenue = 0, cogs = 0, gross = 0 } = financials[0] || {};
      if (damage[0]?.bad) throw new Error('Check damaged return costs and refund reconciliation.');
      const { toMinor, fromMinor } = require('../utils/currency');
      const damageLoss = fromMinor(toMinor(String(damage[0]?.loss || 0), { currencyDigits }), {
        currencyDigits,
      });
      const salesCount = await salesCol.countDocuments(salesMatch);

      const round = (v) => Math.round((Number(v) || 0) * 100) / 100;
      const roundAmount = (value) => Number(value.toFixed(currencyDigits));
      const grossProfit = revenue - cogs;

      /*
       * Whether Cash Book expenses count against net profit is a shop
       * choice (Core Settings > Sale; default ON = the historical
       * behaviour). Off keeps the expenses figure visible but out of net
       * profit and margin. cash_flow always includes them - money left
       * either way.
       */
      let includeCashbook = true;
      try {
        const branchId = this.branchId || BaseModel.currentBranch;
        if (branchId) {
          const bCol = await this.getCollection('branches');
          const q = ObjectId.isValid(String(branchId)) ? new ObjectId(String(branchId)) : branchId;
          const bDoc = await bCol.findOne({ _id: q }, { projection: { pl_include_cashbook: 1 } });
          if (bDoc && bDoc.pl_include_cashbook === false) includeCashbook = false;
        }
      } catch (e) {
        /* default: include */
      }
      const netProfit = grossProfit - damageLoss - (includeCashbook ? expenses : 0);

      /*
       * How much of this rests on real cost data.
       *
       * Profit only means something when the goods' cost was recorded on the
       * sale. A sale that has value but no company price is not a zero-cost
       * sale - its cost is simply unknown, and counting it as pure margin (or,
       * when the recorded cost is wrong, as a loss) turns a data gap into a
       * confident-looking number the owner may act on. So sales without a
       * recorded cost are counted rather than assumed, and cogs > revenue -
       * selling below cost across a whole period, which a real shop does not do
       * - is treated as a sign the cost prices are missing or wrong. The client
       * uses these to say "profit is an estimate, set your cost prices" instead
       * of presenting a hard loss.
       */
      const missingCost = await salesCol.countDocuments(
        this.getContextMatch({
          ...inRange,
          ...postedSales(),
          items_total: { $gt: 0 },
          $or: [
            { total_companyprice: { $exists: false } },
            { total_companyprice: null },
            { total_companyprice: 0 },
          ],
        })
      );
      const costCoverage = salesCount
        ? round(((salesCount - missingCost) / salesCount) * 100)
        : 100;
      const costReliable = missingCost === 0 && cogs <= revenue;

      return {
        status: true,
        data: {
          filter: data.filter || 'month',
          revenue: roundAmount(revenue),
          cogs: roundAmount(cogs),
          gross_profit: roundAmount(grossProfit),
          returns: roundAmount(returns),
          expenses: roundAmount(expenses),
          damage_loss: damageLoss,
          net_profit: roundAmount(netProfit),
          purchases: roundAmount(purchases),
          cash_flow: roundAmount(gross - purchases - expenses),
          margin_percent: revenue ? round((netProfit / revenue) * 100) : 0,
          sales_count: salesCount || 0,
          pl_includes_cashbook: includeCashbook,
          // Trust signals for the client (see the block above).
          cost_missing_sales: missingCost,
          cost_coverage: costCoverage,
          cost_reliable: costReliable,
        },
        message: 'profit summary',
      };
    } catch (error) {
      console.error('Error in getProfitSummaryModel:', error);
      return { status: false, data: null, message: error.message };
    }
  }

  /*
   * A light low-stock glance for the dashboard: how many items are at or below
   * a threshold, and the few lowest. The full, branch-threshold-aware list
   * lives on its own page; this is just the number a shop should see at a
   * glance without another round trip.
   */
  async getLowStockSummary(data) {
    const ItemService = require('../services/item.service');
    const result = await new ItemService().getLowStockItems(
      { limit: 5, notificationRange: data?.low_stock_threshold },
      { branchId: this.branchId || BaseModel.currentBranch, licenseId: this.licenseId }
    );
    if (!result.status) throw new Error('Could not read low-stock items.');
    return {
      count: result.data.total,
      items: result.data.list.map((item) => ({
        name: item.name,
        qty: Number(item.available_quantity),
        unit: item.unit || '',
      })),
    };
  }

  /*
   * One call for the whole dashboard.
   *
   * The dashboard is every user's first screen, so it used to fire eight
   * separate requests the instant it opened - a real cost on a phone. This runs
   * the same work in parallel on the server and returns it in a single, small
   * payload: the period's sales trend and count, the payment mix, top items,
   * and a low-stock glance. Money-health (profit, and the rupee amounts behind
   * the payment mix) is included ONLY when the caller is allowed it - the
   * controller decides via canSeeFinancials and passes it in here.
   */
  async getOverviewModel(data, options = {}) {
    const financials = !!(options && options.financials);
    const { branch_id, license } = this.getContextMatch();
    const branchSettings =
      branch_id && license
        ? this.getCollection('branches').then((collection) =>
            collection.findOne(
              { _id: branch_id, license },
              { projection: { number_format: 1, country: 1, sortname: 1 } }
            )
          )
        : null;
    const [totalsR, paymentR, topR, lowStock, profitR, branch] = await Promise.all([
      this.getDashboardTotalAmountsModel(data, options.currencyDigits),
      this.getDashboardPaymentModeDataModel(data, options.currencyDigits),
      this.getDashboardBestSellingProductsModel(data),
      options.inventory === true ? this.getLowStockSummary(data) : null,
      financials ? this.getProfitSummaryModel(data, options.currencyDigits) : Promise.resolve(null),
      branchSettings,
    ]);

    // These readers return a failure object on query errors. Promise.all
    // resolving does not mean every requested section was read successfully.
    const sections = [totalsR, paymentR, topR];
    if (financials) sections.push(profitR);
    if (sections.some((section) => !section?.status || !section.data)) {
      return {
        status: false,
        data: null,
        message: 'The dashboard could not load all requested reports.',
      };
    }
    const totals = totalsR.data;
    const payment = paymentR.data;
    const top = topR.data.best_selling_products || [];
    const list = totals.list_data || {};
    const totalData = totals.total_data || {};
    const round = (v) => Math.round((Number(v) || 0) * 100) / 100;

    const roundAmount = (value) =>
      Number((Number(value) || 0).toFixed(options.currencyDigits ?? 2));
    // Payment mix: percentages for everyone; rupee amounts only for financials.
    const paymentMix = (payment.pay_mode_series || []).map((mode, i) => {
      const row = { mode, pct: round((payment.percentage_series || [])[i] || 0) };
      if (financials) {
        row.amount = roundAmount(((payment.paymode_data || [])[i] || {}).amount || 0);
      }
      return row;
    });

    const salesAmounts = (list.sales_y_axis || []).map(Number);
    const salesTotal = Number(
      salesAmounts.reduce((a, b) => a + b, 0).toFixed(options.currencyDigits ?? 2)
    );

    /*
     * The six headline totals a manager flicks between periods to read: sales,
     * purchases, expenses, tax collected, cash and UPI taken. Financial layer
     * only - a salesperson never sees the shop's money totals. Purchases and
     * expenses are reused from the profit summary already computed above; tax is
     * summed here; cash and UPI are split out of the payment mix by mode name.
     */
    let kpis = null;
    if (financials) {
      const profit = (profitR && profitR.data) || {};
      const from = new Date(BaseModel.startingDate(data.starting_date, this.timeZone) || 0);
      const to = new Date(BaseModel.endingDate(data.ending_date, this.timeZone) || Date.now());
      const salesMatch = this.getContextMatch({
        date: { $gte: from, $lte: to },
        ...postedSales(),
      });
      const tax = await this.sumCollectionField('sales', salesMatch, 'tax_amount');
      let cash = 0;
      let upi = 0;
      let card = 0;
      // Mode names live in pay_mode_series, amounts in paymode_data, aligned by
      // index - the same pairing the payment mix above uses.
      (payment.pay_mode_series || []).forEach((mode, i) => {
        const m = String(mode || '').toLowerCase();
        const amt = Number(((payment.paymode_data || [])[i] || {}).amount) || 0;
        if (/cash/.test(m)) cash += amt;
        else if (/upi|gpay|phonepe|paytm/.test(m)) upi += amt;
        else if (/^(?:(?:credit|debit)[ _-]*)?cards?$/.test(m.trim())) card += amt;
      });
      kpis = {
        total_sales: salesTotal,
        total_purchase: roundAmount(profit.purchases || 0),
        total_expenses: roundAmount(profit.expenses || 0),
        total_tax: roundAmount(tax),
        total_cash: roundAmount(cash),
        total_upi: roundAmount(upi),
        show_upi: upi !== 0 || require('../utils/branch-country')(branch || {}) === 'IN',
        total_card: roundAmount(card),
      };
    }

    return {
      status: true,
      data: {
        filter: (data && data.filter) || 'month',
        financials,
        numberLocale: branch
          ? require('../helpers/receipt-design').numberLocale(branch) || null
          : undefined,
        totals: {
          sales_days: list.sales_x_axis || [],
          sales_amounts: salesAmounts,
          sales_count: totalData.Total_Sales_Amount || 0,
          sales_amount: salesTotal,
        },
        kpis,
        paymentMix,
        topItems: top,
        ...(lowStock && { lowStock }),
        profit: financials ? (profitR && profitR.data) || null : null,
      },
      message: 'overview',
    };
  }

  /**
   * Get expired products for dashboard
   * Mirrors PHP getDashboardExpiredProductsModel()
   * @param {{ start_date: Date, end_date: Date }} data
   * @returns {Promise<{status: boolean, data: any, message: string}>}
   */
  async getDashboardExpiredProducts(data) {
    try {
      const itemsCollection = await this.getCollection('items');

      const { license, branch_id } = this.getContextMatch();
      if (!license || !branch_id)
        throw new Error('An outlet and shop are required for the expiry report.');
      const match = {
        license,
        ...require('../utils/item-barcodes').branchScope(branch_id),
        items_expiry_date: { $exists: true, $lte: new Date().toISOString().slice(0, 10) },
        available_quantity: { $gt: 0 },
      };

      const cursor = await itemsCollection.find(match, {
        projection: {
          name: 1,
          available_quantity: 1,
          items_expiry_date: 1,
        },
      });

      const items = await cursor.toArray();

      const expiredItems = items.map((item) => {
        let expiryDate = '';
        if (item.items_expiry_date) {
          // items_expiry_date may be stored as Date or as a numeric timestamp
          const dateValue =
            item.items_expiry_date instanceof Date
              ? item.items_expiry_date
              : new Date(item.items_expiry_date);
          if (!isNaN(dateValue.getTime())) {
            expiryDate = dateValue.toISOString().slice(0, 10);
          }
        }

        return {
          item_name: item.name || '',
          quantity: item.available_quantity || 0,
          expiry_date: expiryDate,
        };
      });

      return {
        status: true,
        data: { expired_stock_items: expiredItems },
        message: 'Expired stock items retrieved successfully',
      };
    } catch (error) {
      console.error('Error in getDashboardExpiredProducts:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  async getDashboardTotalAmountsModel(data, currencyDigits = 2) {
    try {
      const salesCollection = await this.getCollection('sales');
      const purchaseCollection = await this.getCollection('receivings');

      const fromTimestamp = BaseModel.startingDate(data.starting_date, this.timeZone);
      const toTimestamp = BaseModel.endingDate(data.ending_date, this.timeZone);

      const dateRange = {
        $gte: new Date(fromTimestamp || 0),
        $lte: new Date(toTimestamp || Date.now()),
      };

      // Conditions matching PHP
      const condition = this.getContextMatch({
        date: dateRange,
        ...postedSales(),
      });

      const purchasecondition = this.getContextMatch({
        date: dateRange,
        /* Deny-list, not allow-list. Legacy and imported rows carry other
           spellings ('completed', absent entirely) and an allow-list of two
           words silently dropped them from every purchase report and
           dashboard number - the owner's "purchase not showing report".
           Goods are IN unless the status says they never arrived. */
        receiving_status: { $nin: ['Open', 'Cancelled', 'FullReturn'] },
      });

      const return_condition = this.getContextMatch({
        $and: [
          { $or: [{ sale_process: 'FullReturn' }, { sale_process: 'PartialReturn' }] },
          { date: dateRange },
        ],
      });

      // Fix: $and structure in PHP was slightly redundant but logic is:
      // (FullReturn OR PartialReturn) AND DateRange AND Branch/License
      // In JS simplifyFields logic we need to be careful.
      // PHP return_condition: ['$and' => [['$or' => [["sale_process" => 'FullReturn'], ["sale_process" => 'PartialReturn']]], ['date' => ['$gte' => $FromDate, '$lte' => $ToDate], 'branch_id' => self::$currentBranch], ['license' => self::$license]]];

      const returnpurchase_condition = this.getContextMatch({
        $and: [
          { $or: [{ receiving_status: 'FullReturn' }, { receiving_status: 'PartialReturn' }] },
          { date: dateRange },
        ],
      });

      const filter = data.filter || 'month';
      const groupDate = {
        $dateToString: { format: '%Y-%m-%d', date: '$date', timezone: this.timeZone },
      };

      // Keep one graph point per persisted receipt, including legacy documents
      // without an external receipt number. Identical amounts are distinct sales.
      const receiptSeries = (collection, match, amount) =>
        collection
          .aggregate([
            { $match: match },
            { $project: { datetime: groupDate, amount: { $sum: amount } } },
            { $sort: { datetime: 1, _id: 1 } },
          ])
          .toArray();
      const [salesList, purchaseList, returnList, returnPurchaseList] = await Promise.all([
        receiptSeries(salesCollection, condition, reportSaleTotal()),
        receiptSeries(purchaseCollection, purchasecondition, '$items_total'),
        receiptSeries(salesCollection, return_condition, '$items_return_total'),
        receiptSeries(purchaseCollection, returnpurchase_condition, '$items_return_total'),
      ]);

      const processGraphData = (list) => {
        const x_axis = [];
        const y_axis = [];
        list.forEach(({ datetime, amount }) => {
          // MongoDB has already converted the receipt date to the outlet calendar.
          const day = new Date(datetime + 'T00:00:00Z');
          const format = (options) =>
            day.toLocaleDateString('en-US', { ...options, timeZone: 'UTC' });
          let label;
          if (filter === 'year') label = format({ month: 'short', year: 'numeric' });
          else if (filter === 'week') label = format({ weekday: 'long' });
          else if (filter === 'day')
            label = format({
              day: '2-digit',
              month: 'short',
              year: 'numeric',
              weekday: 'short',
            }).replace(/,/g, '');
          else
            label =
              format({ month: 'short' }) +
              '-' +
              datetime.slice(-2) +
              ' ' +
              format({ weekday: 'short' });
          x_axis.push(label);
          y_axis.push(parseFloat(amount.toFixed(currencyDigits)));
        });
        return { x_axis, y_axis };
      };

      const salesGraph = processGraphData(salesList);
      const purchaseGraph = processGraphData(purchaseList);
      const returnGraph = processGraphData(returnList);
      const returnPurchaseListGraph = processGraphData(returnPurchaseList);

      const arrGraphData = {
        sales_x_axis: salesGraph.x_axis,
        sales_y_axis: salesGraph.y_axis,

        purchase_x_axis: purchaseGraph.x_axis,
        purchase_y_axis: purchaseGraph.y_axis,

        return_x_axis: returnGraph.x_axis,
        return_y_axis: returnGraph.y_axis,

        purchasereturn_x_axis: returnPurchaseListGraph.x_axis,
        purchasereturn_y_axis: returnPurchaseListGraph.y_axis,
      };

      const total_sales_amount = await salesCollection.countDocuments(condition);
      const total_purchase_amount = await purchaseCollection.countDocuments(purchasecondition);
      const total_return_amount = await salesCollection.countDocuments(return_condition);
      const total_return_purchase =
        await purchaseCollection.countDocuments(returnpurchase_condition);

      const total_data = {
        Total_Sales_Amount: total_sales_amount,
        Total_Purchase_Amount: total_purchase_amount,
        Total_Return_Amount: total_return_amount,
        Total_returnpurchase_Amount: total_return_purchase,
      };

      return {
        status: true,
        data: {
          total_data: total_data,
          list_data: arrGraphData,
        },
        message: 'dashboard report successfully',
      };
    } catch (error) {
      console.error('Error in getDashboardTotalAmountsModel:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  /**
   * Get current wish based on time of day
   * @returns {Object} - Wish message and quotes
   */
  getDashboardCurrentWish() {
    const now = new Date();
    const hours = now.getHours();

    let wish;
    if (hours >= 6 && hours < 12) {
      wish = 'Good Morning';
    } else if (hours >= 12 && hours < 17) {
      wish = 'Good Noon';
    } else if (hours >= 17 && hours < 20) {
      wish = 'Good Evening';
    } else {
      wish = 'Good Night';
    }

    return {
      status: true,
      data: {
        current_wish: wish,
        current_date: now.getDate(),
        quotes: quotes,
      },
      message: 'Wish and quotes retrieved successfully',
    };
  }
}

module.exports = DashboardModel;
