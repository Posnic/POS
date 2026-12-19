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
    return {
        async products(query) {
            const response = await request('get', 'items/getOnlineItemsAjaxList', { query, type: 'normal', limit: 24 });
            return response.suggestions.map(item => ({
                id: item.item_id, name: item.item_name, price: Number(item.selling_price),
                sku: String(item.itemid || ''), image: session.image(item.image)
            }));
        },
        async findCustomers(query) {
            const response = await request('get', 'customers/getCustomersAjaxList', {query, limit: 12});
            return response.suggestions.map(({id, name}) => ({id, name}));
        },
        async preview(draft) {
            return request('post', session.previewRoute, draft);
        },
        async pay(draft, total, key) {
            verifyScope();
            const entry = session.journal.save({
                ...draft, sales_total: total, payment_mode: 'Cash', multi_payment: { Cash: total },
                idempotencyKey: key
            });
            if (entry.state !== 'pending') throw Error('Check the previous sale in Classic.');
            try {
                const result = await request('post', 'sales', entry.payload, key);
                session.journal.confirm(entry, result);
            } catch (error) {
                if (!session.journal.reject(entry, error.response)) error.uncertain = true;
                throw error;
            }
        }
    };
}
