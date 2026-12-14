'use strict';

// Installer failures must never use the payment command recovery message.
// Only expose known reasons. File errors can include private local paths.
function installationError(error, operation) {
  const reason = error.code || error.message;
  const problems = {
    extension_page_contribution_invalid:
      'This package uses an incompatible page layout. Ask the publisher for an updated signed ZIP.',
    extension_incompatible:
      'This extension requires a different version of Posnic. Check the package and till versions.',
    extension_version_already_exists:
      'A different package already uses this version. Ask the publisher for a newer version.',
    extension_install_not_configured:
      'Extension installation is unavailable on this till. Contact support.',
    ENOSPC: 'This till has insufficient disk space. Free some space and try again.',
    EACCES: 'Posnic cannot access its extension folder. Check folder permissions.',
    EPERM: 'Posnic cannot write to the extension folder. Check folder permissions.',
  };
  if (Object.hasOwn(problems, reason)) {
    return {
      status: error.status || (reason.startsWith('extension_') ? 422 : 500),
      error: { code: reason, message: problems[reason] },
    };
  }
  if (/^extension_[a-z0-9_-]{1,70}$/.test(reason) && operation === 'stage') {
    return {
      status: error.status || 422,
      error: {
        code: reason,
        message:
          'Verification failed (' +
          reason +
          '). Check you selected the correct signed ZIP or send this code to support.',
      },
    };
  }
  return {
    status: error.status || 500,
    error: {
      code: 'extension_install_failed',
      message:
        operation === 'stage'
          ? 'Could not verify the package. Check the ZIP and available disk space, then contact support if this continues.'
          : 'Could not complete the installation request. Reopen Extensions to check the pending version.',
    },
  };
}
module.exports = installationError;
