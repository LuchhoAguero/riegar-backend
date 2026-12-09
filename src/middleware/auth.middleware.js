const jwt = require("jsonwebtoken");
const { sessionMatchesPassword } = require("../services/auth-session.service");

async function authMiddleware(req, res, next) {
  const authHeader = req.headers.authorization;
  const token = authHeader && authHeader.split(" ")[1];

  if (token == null) {
    return res
      .status(401)
      .json({ error: "Acceso denegado: No se proporcionó token." });
  }

  const invalid = () => res.status(403).json({ error: "Token inválido o expirado." });
  let user;
  try { user = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ["HS256"] }); }
  catch { return invalid(); }
  if (typeof user !== "object" || user === null) return invalid();
  if (user.credential !== undefined || process.env.RIEGAR_VERIFY_REGISTRATION_EMAIL === "true") {
    if (!Number.isSafeInteger(user.userId) || user.userId <= 0 ||
        typeof user.credential !== "string" || !/^[a-f0-9]{64}$/.test(user.credential)) return invalid();
    try {
      const account = await require("../config/knex")("users").where({ id: user.userId }).first("password_hash");
      if (!sessionMatchesPassword(user.credential, account?.password_hash, process.env.JWT_SECRET)) return invalid();
    } catch {
      return res.status(503).json({ error: "Ocurrió un error en el servidor." });
    }
  }

  req.user = user;
  next();
}

module.exports = authMiddleware;
