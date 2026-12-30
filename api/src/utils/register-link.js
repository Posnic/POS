'use strict';

// A bare BSON ObjectId has an id property containing bytes, not a linked register.
function registerLinkId(link) {
  const value =
    typeof link?.toHexString === 'function'
      ? link
      : Object.hasOwn(link ?? {}, 'register_id')
        ? link.register_id
        : (link?.id ?? link);
  const id =
    typeof value?.toHexString === 'function' ? value.toHexString() : (value?.$oid ?? value);
  return typeof id === 'string' && /^[a-f0-9]{24}$/i.test(id) ? id.toLowerCase() : null;
}
module.exports = registerLinkId;
