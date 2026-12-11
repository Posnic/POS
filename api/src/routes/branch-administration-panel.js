/* global document, Option, location */
'use strict';
const field = (id) => document.getElementById(id);
let credential = '',
  employees = [];
async function request(action, body = {}) {
  const response = await fetch('./actions/' + action, {
    method: 'POST',
    credentials: 'omit',
    headers: { Authorization: 'Bearer ' + credential, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok) throw Error(result.error || 'Request denied.');
  return result;
}
function selectEmployee() {
  const user = employees.find((row) => row._id === field('staff').value);
  field('first').value = user?.firstname || '';
  field('last').value = user?.lastname || '';
  field('active').checked = user?.activate === true;
  const assigned = new Set((user?.registers || []).map((row) => String(row.register_id)));
  for (const opt of field('staff-registers').options) opt.selected = assigned.has(opt.value);
}
async function refresh() {
  const { branch, staff, financials } = await request('view');
  field('summary').hidden = !financials;
  field('branch').textContent = branch.branch_name;
  field('address').value = branch.printing_address || '';
  field('phone').value = branch.store_telephone || '';
  field('registers').replaceChildren(
    ...(branch.register || []).map((row) => {
      const item = document.createElement('li');
      item.textContent = row.register_name;
      return item;
    })
  );
  field('staff-registers').replaceChildren(
    ...(branch.register || []).map((row) => new Option(row.register_name, row.register_id))
  );
  employees = staff;
  field('staff').replaceChildren(
    ...staff.map(
      (user) => new Option([user.firstname, user.lastname].filter(Boolean).join(' '), user._id)
    )
  );
  field('staff-form').hidden = !staff.length;
  selectEmployee();
  field('workspace').hidden = false;
  field('login').hidden = true;
}
field('staff').addEventListener('change', selectEmployee);
field('summary').onclick = async () => {
  try {
    const totals = await request('sales-summary');
    field('message').textContent = totals.count + ' sales, total ' + totals.amount.toLocaleString();
  } catch (err) {
    field('message').textContent = err.message;
  }
};
field('close').onclick = () => location.reload();
document.addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.target;
  const button = form.querySelector('button');
  button.disabled = true;
  try {
    if (form.id === 'login') {
      credential = field('key').value.trim();
      field('key').value = '';
    }
    if (form.id === 'settings')
      await request('settings', { address: field('address').value, phone: field('phone').value });
    if (form.id === 'register') {
      await request('register', { name: field('name').value });
      field('name').value = '';
    }
    if (form.id === 'staff-form')
      await request('staff', {
        id: field('staff').value,
        first: field('first').value,
        last: field('last').value,
        active: field('active').checked,
        registers: Array.from(field('staff-registers').selectedOptions, (option) => option.value),
      });
    await refresh();
    field('message').textContent = form.id === 'login' ? '' : 'Saved.';
  } catch (err) {
    field('message').textContent = err.message;
  } finally {
    button.disabled = false;
  }
});
