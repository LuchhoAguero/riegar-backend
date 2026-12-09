const { createHash } = require("node:crypto");

const EMAIL_LIFETIME = 30 * 60_000;
const RESEND_DELAY = 2 * 60_000;
const tokenPattern = /^[a-f0-9]{64}$/;
const digest = (token) => createHash("sha256").update(token).digest("hex");
const emailAddress = (value) => {
  if (typeof value !== "string") return "";
  const address = value.trim().toLowerCase();
  return Buffer.byteLength(address) <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address) ? address : "";
};

const noStore = (req, res, next) => { res.set("Cache-Control", "no-store"); next(); };

// Limita el trabajo de bcrypt y los envíos por instancia sin confiar en cabeceras de IP.
function windowLimit(now, maximum) {
  let expires = 0;
  let requests = 0;
  return (req, res, next) => {
    const time = now();
    if (time >= expires) {
      expires = time + 60_000;
      requests = 0;
    }
    if (requests >= maximum) {
      res.set("Retry-After", String(Math.ceil((expires - time) / 1000)));
      return res.status(429).json({ error: "Hay muchos intentos. Probá de nuevo en un minuto." });
    }
    requests++;
    next();
  };
}

async function reserveEmailToken(db, table, identity, record, timestamp) {
  try {
    await db(table).insert(record);
    return true;
  } catch (error) {
    if (error.code !== "ER_DUP_ENTRY") throw error;
    return await db(table).where(identity)
      .where("requested_at", "<=", new Date(timestamp - RESEND_DELAY)).update(record) === 1;
  }
}

module.exports = { EMAIL_LIFETIME, tokenPattern, digest, emailAddress, noStore, windowLimit, reserveEmailToken };
