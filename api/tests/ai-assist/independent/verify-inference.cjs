'use strict';

// A local policy refusal can legitimately have no inference. A failed call
// followed by a local reply is never proof that the provider was evaluated.
function verifyInference(record, planner = false) {
  const calls = record.calls;
  if (
    !Array.isArray(calls) ||
    record.failure ||
    (planner && !calls.length && !(record.restricted && record.plan?.mode === 'clarification'))
  ) {
    throw new Error('Missing planner evidence for ' + record.id);
  }
  for (const call of calls) {
    if (
      call.failure ||
      !Number.isSafeInteger(call.input) ||
      call.input <= 0 ||
      !Number.isSafeInteger(call.output) ||
      call.output <= 0 ||
      typeof call.text !== 'string' ||
      !call.text.trim()
    ) {
      throw new Error('Unverified provider response for ' + record.id);
    }
  }
}
module.exports = verifyInference;
