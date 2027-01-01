'use strict';
const { randomBytes } = require('node:crypto');

// Keep this shell independent of the dashboard, loader and extension assets.
module.exports = function recoveryPage(req, res) {
  const nonce = randomBytes(18).toString('base64');
  res
    .set({
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
    })
    .type('html').send(`<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Extension recovery · Posnic</title>
<style nonce="${nonce}">
body{background:#f4f6fb;color:#15243d;font:16px/1.5 system-ui;margin:0}
main{max-width:640px;margin:7vh auto;padding:24px;overflow-wrap:anywhere}
header,article,footer{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
header{color:#3657bd;font-weight:700}header span{font-weight:400;color:#53637a}
h1{font-size:30px;margin:24px 0 6px}p{color:#53637a;margin:8px 0 22px}
article{padding:20px;background:white;border:1px solid #dce2ed;border-radius:12px;margin:12px 0}
small bdi.digest{font-family:monospace;direction:ltr;display:block}.mismatch{font-weight:600;color:#8c3414}article div{flex:1;min-width:150px}small{display:block;margin-top:4px;color:#53637a}
button,a{color:#294fb5;font:600 15px system-ui}button{background:white;border:1px solid #bdc9df;border-radius:8px;min-height:44px;padding:8px 16px;cursor:pointer}
.danger{color:white;background:#b42318;border-color:#b42318}footer{margin-top:26px}
</style>
<main><header>Posnic <span id="host"></span></header>
<h1>Extension recovery</h1>
<p>Disable an extension for this branch while keeping its settings and data. Check the branch before you confirm.</p>
<h2 id="branch"></h2><div role="status" id="status" tabindex="-1"></div><section id="items"></section>
<footer><button id="refresh">Refresh</button><a href="/dashboard.html">Return to dashboard</a><a hidden id="login" href="/login.html">Sign in</a></footer></main>
<script nonce="${nonce}">
'use strict';
const get = id => document.getElementById(id);
const endpoint = location.pathname.replace(/recovery[/]?$/, 'installation/emergency');
get('host').textContent = location.host;
function element(tag,text) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}
function button(label,action) {
  const b = element('button',label);
  b.onclick = action;
  return b;
}
function show(data,token) {
  get('branch').textContent = data.branch;
  if (!data.items.length) get('status').textContent = 'No installed extensions for this branch.';
  for (const item of data.items) {
    const row = element('article','');
    const info = element('div','');
    info.append(element('strong',item.id), element('small', 'Version ' + item.version + (item.enabled ? ' · Enabled' : ' · Disabled')));
    row.append(info);
    if (item.busy) {
      const required = item.requiredPackage;
      info.append(element('small', required?.mismatch ? 'Unfinished operation. Do not repeat the transaction.' : 'Unfinished operation. Check the original transaction before retrying. Refresh after it is resolved.'));
      if (required) {
        if (required.mismatch) {
          const warning = element('small', 'The installed package differs. Restore the original approved package before resuming.');
          warning.className = 'mismatch';
          info.append(warning);
        }
        const version = element('small', 'Required version ');
        version.append(element('bdi', required.version));
        info.append(version);
        const identity = element('small', 'Manifest SHA-256 ');
        if (required.packageDigest) {
          const hash = element('bdi', required.packageDigest);
          hash.className = 'digest';
          identity.append(hash);
        }
        else identity.textContent = 'Only the version was saved. Verify the original package before resuming.';
        info.append(identity);
      }
    }
    else if (item.enabled) row.append(button('Disable', () => {
      const confirm = button('Confirm disable', () => request({id:item.id,action:'disable',confirmation:item.confirmation},token));
      confirm.className = 'danger';
      const cancel = button('Cancel', () => request());
      get('items').replaceChildren(element('h3','Disable ' + item.id + ' for ' + data.branch + '?'),cancel,confirm);
      cancel.focus();
    }));
    get('items').append(row);
  }
}
async function request(body,token,notice='') {
  get('items').replaceChildren();
  get('branch').textContent = '';
  get('login').hidden = true;
  get('refresh').disabled = true;
  const status = get('status');
  status.textContent = body ? 'Disabling…' : 'Checking access…';
  try {
    const response = await fetch(endpoint, {cache:'no-store',credentials:'same-origin',redirect:'error',
      ...(body ? {method:'POST',headers:{'Content-Type':'application/json','X-XSRF-TOKEN':token},body:JSON.stringify(body)} : {})});
    if (response.status === 401) {
      get('login').hidden = false;
      status.textContent = 'Sign in to manage extensions.';
    } else if (response.status === 403) {
      status.textContent = 'Check your session, branch and extension management permission.';
    } else if (response.status === 409) {
      status.textContent = 'Refresh and check the branch, installation and pending operations before retrying.';
    } else if (!response.ok) throw Error();
    else if (body) return await request(null,null,body.id + ' disabled.');
    else {
      status.textContent = notice;
      show(await response.json(),response.headers.get('X-CSRF-TOKEN') || '');
    }
  } catch {
    get('items').replaceChildren();
    status.textContent = 'Unable to verify extension status. Refresh before trying again.';
  } finally {
    get('refresh').disabled = false;
  }
}
get('refresh').onclick = () => request();
request();
</script></html>`);
};
