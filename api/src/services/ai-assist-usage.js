'use strict';

// Only the authenticated Assist controller marks a Cloud request as included.
// JSON callers cannot supply this property.
const includedCloudAssist = Symbol('included Cloud AI Assist');
const includedFeatures = new Set([
  'ask_posnic_help',
  'ask_posnic_grounding_check',
  'assist_ocr_text',
  'assist_pdf_lines',
  'assist_report_routing',
  'assist_feature_discovery',
]);

function usesIncludedInference(context, feature) {
  return context?.[includedCloudAssist] === true && includedFeatures.has(feature);
}

// Usage visibility never grants a billing exemption to a new feature.
function isAssistFeature(feature) {
  return includedFeatures.has(feature) || String(feature).startsWith('ask_posnic_');
}

module.exports = { includedCloudAssist, usesIncludedInference, isAssistFeature };
