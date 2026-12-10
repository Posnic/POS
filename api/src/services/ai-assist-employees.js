'use strict';

const platform = require('./ask-posnic-platform.service');
const employees = require('../controllers/users.controller');

function matches(question) {
  const text = question
    .toLowerCase()
    .trim()
    .replace(/[?.!]+$/, '')
    .trim();
  return /^(?:(?:please|can you|could you)\s+)*(?:(?:list|show|display)(?: me)? (?:a list of )?|who are |how many )(?:(?:all|the|our|my|current)\s+)*(?:employees|staff(?: members)?|team members)(?: (?:for|at|in) (?:this|my|our|the) (?:shop|branch|outlet|store)| do we have)?$/.test(
    text
  );
}

function canRead(req) {
  return employees.checkPermission('user', 'read', req.user);
}

async function answer(req, prefs) {
  if (!canRead(req) || !platform.capabilityAllowed(prefs, 'insights', req.user)) {
    throw Object.assign(
      new Error('Employee read access and AI Assist insights are required to list employees.'),
      { statusCode: 403 }
    );
  }
  const scope = platform.scope(req);
  const result = await employees.userModel.userPage(
    {},
    { page: 1, limit: 10, sort: { username: 1, _id: 1 } },
    {
      currentBranch: scope.branch_id,
      license: req.tenantContext?.licenseId || req.user.license,
      user: req.user,
    }
  );
  if (!result.status) throw new Error('Could not load the employee list.');
  const { total, list } = result.data;
  const names = list.map(
    (row) =>
      row.username || [row.firstname, row.lastname].filter(Boolean).join(' ') || 'Unnamed employee'
  );
  return {
    intent: 'employee_list',
    mode: 'direct',
    scope: { branch_id: scope.branch_id },
    answer: total
      ? total +
        ' employee' +
        (total === 1 ? '' : 's') +
        ' in this outlet.\n\n' +
        names.map((name) => '• ' + name).join('\n') +
        (total > names.length ? '\n\nShowing ' + names.length + ' of ' + total + '.' : '')
      : 'There are no employees listed for this outlet.',
    link: '#/users',
  };
}

module.exports = { matches, canRead, answer };
