const { createHmac, timingSafeEqual } = require("node:crypto");

function passwordSessionStamp(passwordHash, secret) {
  return createHmac("sha256", secret).update("riegar-auth-session-v1\0").update(passwordHash).digest("hex");
}

function sessionMatchesPassword(stamp, passwordHash, secret) {
  if (typeof stamp !== "string" || !/^[a-f0-9]{64}$/.test(stamp) || typeof passwordHash !== "string") return false;
  return timingSafeEqual(Buffer.from(stamp, "hex"), Buffer.from(passwordSessionStamp(passwordHash, secret), "hex"));
}

module.exports = { passwordSessionStamp, sessionMatchesPassword };
