const express = require("express");
const bcrypt = require("bcrypt");
const jwt = require("jsonwebtoken");
const knex = require("../config/knex");
const { passwordSessionStamp } = require("../services/auth-session.service");
const { newPasswordError } = require("../services/password-policy");
const { digest } = require("../services/email-account-common");
const { createLoginAttempts } = require("../services/login-attempts");

const router = express.Router();
const loginAttempts = createLoginAttempts();
const unknownAccountHash = "$2b$10$FqD1Fcw9arqbI7dZ2AK0LOpbDNopujRZ/L/8PZzkR0AYw2iaeuVwe";

router.post("/api/register", async (req, res) => {
  try {
    const { nombre, email, password } = req.body;

    if (!nombre || !email || !password) {
      return res.status(400).json({ error: "Todos los campos son obligatorios." });
    }
    const passwordError = newPasswordError(password);
    if (passwordError) return res.status(400).json({ error: passwordError });

    const password_hash = await bcrypt.hash(password, 10);
    const [newUserId] = await knex("users").insert({
      nombre,
      email,
      password_hash,
    });

    res.status(201).json({
      message: "Usuario registrado con éxito en la base de datos.",
      userId: newUserId,
    });
  } catch (error) {
    console.error("Error al registrar usuario.");
    if (error.code === "ER_DUP_ENTRY") {
      return res.status(409).json({ error: "El email ya está registrado." });
    }
    res.status(500).json({ error: "Ocurrió un error en el servidor." });
  }
});

router.post("/api/login", async (req, res) => {
  let attempt;
  let outcome;
  try {
    const { email, password } = req.body ?? {};

    if (typeof email !== "string" || !email.trim() || typeof password !== "string" || !password) {
      return res
        .status(400)
        .json({ error: "Email y contraseña son obligatorios." });
    }

    const user = await knex("users").where({ email }).first();
    const account = user ? `user:${user.id}` : `email:${digest(email.trim().toLowerCase())}`;
    attempt = loginAttempts.reserve(account);
    if (attempt.retryAfter) {
      const seconds = attempt.retryAfter;
      const wait = seconds < 60 ? `${seconds} s` : `${Math.ceil(seconds / 60)} min`;
      res.set("Retry-After", String(seconds));
      return res.status(429).json({
        error: `Demasiados intentos de inicio de sesión. Probá de nuevo en ${wait}.`,
      });
    }

    // La comparación también se ejecuta para los correos sin cuenta.
    const passwordMatch = await bcrypt.compare(password, user?.password_hash ?? unknownAccountHash);
    if (!user || !passwordMatch) {
      outcome = "failure";
      return res.status(401).json({ error: "Credenciales inválidas." });
    }

    const token = jwt.sign(
      { userId: user.id, email: user.email, credential: passwordSessionStamp(user.password_hash, process.env.JWT_SECRET) },
      process.env.JWT_SECRET,
      { expiresIn: "1h" }
    );

    outcome = "success";
    res.json({ message: "Login exitoso.", token });
  } catch (error) {
    console.error("Error en el login.");
    res.status(500).json({ error: "Ocurrió un error en el servidor." });
  } finally {
    attempt?.finish?.(outcome);
  }
});

module.exports = router;
