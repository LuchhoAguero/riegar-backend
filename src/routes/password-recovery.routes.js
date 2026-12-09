const express = require("express");
const bcrypt = require("bcrypt");
const { randomBytes } = require("node:crypto");
const { EMAIL_LIFETIME, tokenPattern, digest, emailAddress, noStore, windowLimit, reserveEmailToken } =
  require("../services/email-account-common");
const { newPasswordError } = require("../services/password-policy");

const TABLE = "password_resets";
const INVALID_LINK = { error: "El enlace venció o ya se usó. Pedí uno nuevo." };

function createPasswordRecoveryRouter(db, mail, now = Date.now) {
  const router = express.Router();

  router.post("/api/forgot-password", noStore, windowLimit(now, 12), (req, res) => {
    const address = emailAddress(req.body?.email);
    if (!address) return res.status(400).json({ error: "Ingresá un correo válido." });

    // La consulta y el envío quedan fuera de la respuesta pública, exista o no la cuenta.
    res.status(202).json({ message: "Si el correo está registrado, vas a recibir un enlace para cambiar tu contraseña." });
    setImmediate(async () => {
      try {
        const user = await db("users").where({ email: address }).first("id", "email");
        if (!user) return;
        const timestamp = now();
        const token = randomBytes(32).toString("hex");
        const identity = { user_id: user.id };
        const reserved = await reserveEmailToken(db, TABLE, identity, {
          ...identity, token_hash: digest(token), requested_at: new Date(timestamp),
          expires_at: new Date(timestamp + EMAIL_LIFETIME),
        }, timestamp);
        if (reserved) await mail.sendPasswordReset(user.email, token);
      } catch {
        console.error("No se pudo solicitar el enlace de recuperación.");
      }
    });
  });

  router.post("/api/reset-password", noStore, windowLimit(now, 20), async (req, res) => {
    const { token, password } = req.body ?? {};
    if (typeof token !== "string" || !tokenPattern.test(token)) return res.status(400).json(INVALID_LINK);
    const passwordError = newPasswordError(password);
    if (passwordError) return res.status(400).json({ error: passwordError });

    const identity = { token_hash: digest(token) };
    try {
      const pending = await db(TABLE).where(identity).where("expires_at", ">", new Date(now())).first("user_id");
      if (!pending) return res.status(400).json(INVALID_LINK);
      const passwordHash = await bcrypt.hash(password, 10);
      const changed = await db.transaction(async (trx) => {
        const consumed = await trx(TABLE).where(identity).where("expires_at", ">", new Date(now())).del();
        if (consumed !== 1) return false;
        const account = trx("users").where({ id: pending.user_id });
        const user = await account.clone().first("email");
        const updated = user && await account.update({ password_hash: passwordHash });
        return updated === 1 ? user.email : false;
      });
      if (!changed) return res.status(400).json(INVALID_LINK);
      res.json({ message: "Cambiaste tu contraseña. Ya podés iniciar sesión con la nueva." });
      setImmediate(() => mail.sendPasswordChanged(changed).catch(() => {
        console.error("No se pudo enviar el aviso de cambio de contraseña.");
      }));
    } catch {
      console.error("No se pudo actualizar la contraseña.");
      return res.status(500).json({ error: "Ocurrió un error en el servidor." });
    }
  });

  return router;
}

module.exports = { createPasswordRecoveryRouter };
