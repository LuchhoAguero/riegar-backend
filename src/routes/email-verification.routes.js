const express = require("express");
const bcrypt = require("bcrypt");
const { randomBytes } = require("node:crypto");
const { EMAIL_LIFETIME, tokenPattern, digest, emailAddress, noStore, windowLimit, reserveEmailToken } =
  require("../services/email-account-common");
const { bcryptInput, newPasswordError } = require("../services/password-policy");
const TABLE = "pending_registrations";
const accepted = { message: "Si podés registrar este correo, vas a recibir un enlace para confirmarlo.", verificationRequired: true };
const invalid = { error: "El enlace o la contraseña son incorrectos, o el enlace ya venció. Podés pedir uno nuevo al registrarte." };

function createEmailVerificationRouter(db, sendEmail, now = Date.now) {
  const router = express.Router();

  router.post("/api/register", noStore, windowLimit(now, 12), async (req, res) => {
    const { nombre, email, password } = req.body ?? {};
    const name = typeof nombre === "string" ? nombre.trim() : "";
    const address = emailAddress(email);
    if (!name || [...name].length > 255 || !address) {
      return res.status(400).json({ error: "Ingresá tu nombre y un correo válido." });
    }
    const passwordError = newPasswordError(password);
    if (passwordError) return res.status(400).json({ error: passwordError });
    try {
      const user = await db("users").where({ email: address }).first("id");
      if (user) return res.status(202).json(accepted);
      const timestamp = now();
      const token = randomBytes(32).toString("hex");
      const pending = {
        email: address, nombre: name, password_hash: await bcrypt.hash(password, 10),
        token_hash: digest(token), requested_at: new Date(timestamp), expires_at: new Date(timestamp + EMAIL_LIFETIME),
      };
      const send = await reserveEmailToken(db, TABLE, { email: address }, pending, timestamp);
      if (send) {
        try { await sendEmail(address, token); }
        catch { return res.status(503).json({ error: "No se pudo enviar el correo. Podés volver a intentarlo en dos minutos.", code: "EMAIL_UNAVAILABLE" }); }
      }
      return res.status(202).json(accepted);
    } catch {
      console.error("No se pudo preparar la verificación de registro.");
      return res.status(500).json({ error: "Ocurrió un error en el servidor." });
    }
  });

  router.post("/api/verify-email", noStore, windowLimit(now, 20), async (req, res) => {
    const { token, password } = req.body ?? {};
    if (typeof token !== "string" || !tokenPattern.test(token) || !bcryptInput(password)) return res.status(400).json(invalid);
    const tokenHash = digest(token);
    try {
      const pending = await db(TABLE).where({ token_hash: tokenHash }).where("expires_at", ">", new Date(now())).first();
      if (!pending || !await bcrypt.compare(password, pending.password_hash)) return res.status(400).json(invalid);
      const verified = await db.transaction(async (trx) => {
        const current = await trx(TABLE).where({ token_hash: tokenHash })
          .where("expires_at", ">", new Date(now())).forUpdate().first();
        if (!current) return false;
        await trx("users").insert({ email: current.email, nombre: current.nombre, password_hash: current.password_hash });
        await trx(TABLE).where({ token_hash: tokenHash }).del();
        return true;
      });
      return verified
        ? res.status(200).json({ message: "Confirmaste tu correo. Ya podés iniciar sesión." })
        : res.status(400).json(invalid);
    } catch (error) {
      if (error.code === "ER_DUP_ENTRY") return res.status(400).json(invalid);
      console.error("No se pudo confirmar el registro.");
      return res.status(500).json({ error: "Ocurrió un error en el servidor." });
    }
  });
  return router;
}

module.exports = { createEmailVerificationRouter };
