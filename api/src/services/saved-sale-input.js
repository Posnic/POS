'use strict';

module.exports = function savedSaleInput(sale, scope, quantities) {
  // Only the saved sale supplies the customer, lines, discounts and prices.
  return {
    ...(scope.register ? { register_id: scope.register.id } : {}),
    items: sale.items.map((item, i) => ({
      item_id: String(item.item_id), item_quantity: quantities ? quantities[i] : item.item_quantity,
      line_id: item.line_id, item_unit: item.item_unit, item_name: item.item_name,
      sale_inline_item_price: item.sale_inline_item_price,
      sale_inline_discount_value: item.sale_inline_discount_value,
      sale_inline_discount_pervalue: item.sale_inline_discount_pervalue,
    })),
    customer_id: sale.customer_id ? String(sale.customer_id) : '',
    customer_name: sale.customer_name,
    extra_discount: sale.extra_discount || 0, extra_discount_type: sale.extra_discount_type || 'price',
  };
};
