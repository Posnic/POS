'use strict';

// Only the authenticated Assist controller marks a Cloud request as included.
// JSON callers cannot supply this property.
const includedCloudAssist = Symbol('included Cloud AI Assist');
function usesIncludedInference(context, feature) {
  return (
    context?.[includedCloudAssist] === true &&
    (feature === 'ask_posnic_help' ||
      feature === 'ask_posnic_grounding_check' ||
      feature === 'assist_ocr_text' ||
      feature === 'assist_pdf_lines' ||
      feature === 'assist_report_routing' ||
      feature === 'assist_feature_discovery')
  );
}
module.exports = { includedCloudAssist, usesIncludedInference };
