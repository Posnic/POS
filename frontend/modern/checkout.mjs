// Share the till's credential, branch, device and CSRF handling.
export function checkout(client, session) {
    const branch = String(session.branch);
    const user = String(session.user);
    function verifyScope() {
        if (client.local.get('branch_id_set') !== branch || client.local.get('userid') !== user) {
            throw Error('The cashier or branch changed. Reopen the sale.');
        }
    }
    function request(method, url, data, key) {
        verifyScope();
        return new Promise((resolve, reject) => {
            client[method]({
                url, data: method === 'post' ? JSON.stringify(data) : data,
                idempotencyKey: key, timeout: 20000, quietStatuses: [400, 403, 404, 409, 422, 500]
            }, response => {
                if (response?.type === 'error' || response?.status === false)
                    reject(Error(response.message || 'Unable to complete the request.'));
                else resolve(response);
            }, xhr => {
                const error = Error(xhr.responseJSON?.message || 'Unable to reach the shop.');
                error.status = xhr.status;
                error.response = xhr.responseJSON;
                error.uncertain = !xhr.status || xhr.status >= 500 || xhr.status === 408;
                reject(error);
            });
        });
    }
    const balances = new Map();
    let generation = 0;
    async function items(query, type) {
        const version = ++generation;
        const response = await request('get', 'items/getOnlineItemsAjaxList',
            type === 'barcode' ? {query,type} : {query,type,limit:24});
        verifyScope();
        return response.suggestions.map(item => {
            const id = item.item_id;
            const count = Number(item.available_quantity);
            // A slow suggestion must not undo a newer barcode or sale balance.
            if (!balances.has(id) || balances.get(id).version < version) {
                const available = item.track_inventory && !item.negative_stock ?
                    (Number.isFinite(count) ? count : 0) : Infinity;
                balances.set(id,{version,available});
            }
            return {
                id, name:item.item_name, price:Number(item.selling_price), image:session.image(item.image),
                weighed:item.item_weight_machine_based === true, baseUnit:item.unit || 'qty', units:item.selling_units || [],
                sku:String(item.itemid || item.item_code || ''), barcode:item.barcode_id,
                supplier:item.supplier_name, category:item.category_name, locations:item.stock_locations,
                fields:item.sales_search_display_fields,
                get available() { return balances.get(id).available; }
            };
        });
    }
    return {
        products: query => items(query, 'normal'),
        lookup: code => items(code, 'barcode'),
        async findCustomers(query) {
            const response = await request('get', 'customers/getCustomersAjaxList', {query, limit: 12});
            return response.suggestions.map(({id, name}) => ({id, name}));
        },
        async preview(draft) {
            return request('post', session.previewRoute, draft);
        },
        async pay(draft, total, key, pricedLines = []) {
            verifyScope();
            const entry = session.journal.save({
                ...draft, sales_total: total, payment_mode: 'Cash', multi_payment: { Cash: total },
                idempotencyKey: key
            });
            if (entry.state !== 'pending') throw Error('Check the previous sale in Classic.');
            try {
                const result = await request('post', 'sales', entry.payload, key);
                session.journal.confirm(entry, result);
                for (const [index,line] of draft.items.entries()) {
                    const stock = balances.get(line.item_id);
                    if (stock) {
                        stock.version = ++generation;
                        const sold = pricedLines[index]?.baseQuantity ?? line.item_quantity;
                        stock.available = Math.round((stock.available - sold) * 1e9) / 1e9;
                    }
                }
            } catch (error) {
                if (!session.journal.reject(entry, error.response)) error.uncertain = true;
                throw error;
            }
        }
    };
}
