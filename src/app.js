const express = require("express");
const cors = require("cors");
const authRoutes = require("./routes/auth.routes");
const { createEmailVerificationRouter } = require("./routes/email-verification.routes");
const { createPasswordRecoveryRouter } = require("./routes/password-recovery.routes");
const { createAccountMailer, readRegistrationEmailConfig } = require("./services/registration-email.service");
const fincasRoutes = require("./routes/fincas.routes");
const calculosRoutes = require("./routes/calculos.routes");
const contactRoutes = require("./routes/contact.routes");
const irrigationSimulationRoutes = require("./routes/irrigation-simulations.routes");
const auth = require("./middleware/auth.middleware");
const { createIrrigationSimulationRouter } = require("./routes/irrigation-simulations.router");
const { createFarmManagementRouter } = require("./routes/farm-management.routes");
const { ACTIVE_DESCRIPTOR, ACTIVE_V2 } = require("./services/irrigation-simulations.versions");
const { createTrialBudget } = require("./staging-trial-budget");
const { validOwnerId, validPilotUserIds } = require("./staging-pilot");

function installStagingRoutes(app, { origin, additionalOrigin, ready, log, creationEnabled, creationScope = "trial",
  creationUserId, creationFarmId, trialId, trialPublicKey, pilotUserIds, fieldSync, farmManagement }, descriptor) {
  const ownerPolicyEnabled = creationEnabled === true &&
    [creationUserId, creationFarmId, trialId, trialPublicKey].every(value => value === undefined);
  const ownersEnabled = ownerPolicyEnabled && creationScope === "owners" && pilotUserIds === undefined;
  const pilotIds = ownerPolicyEnabled && creationScope === "pilot" && validPilotUserIds(pilotUserIds)
    ? new Set(pilotUserIds)
    : new Set();
  let budget;
  if (creationEnabled === true && creationScope === "trial" && pilotUserIds === undefined) {
    try { budget = createTrialBudget({ trialId, userId: creationUserId, farmId: creationFarmId, publicKey: trialPublicKey }); }
    catch { budget = null; }
  }
  const canCreate = req => {
    const userId = req.user?.userId;
    if (!validOwnerId(userId)) return false;
    return ownersEnabled || pilotIds.has(userId) || (userId === creationUserId && budget?.available() === true);
  };
  const allowedOrigins = [origin, additionalOrigin].filter(Boolean);
  app.disable("x-powered-by");
  app.use((req, res, next) => {
    const started = Date.now();
    res.set("Cache-Control", "no-store");
    res.on("finish", () => log({ event: "staging_request", status: res.statusCode, durationMs: Date.now() - started }));
    const incoming = req.get("Origin");
    if (incoming && !allowedOrigins.includes(incoming)) {
      return res.status(403).json({ error: "Origen no permitido.", code: "ORIGIN_NOT_ALLOWED" });
    }
    next();
  });
  app.use(cors({ origin: allowedOrigins, methods: ["GET", "HEAD", "POST", "PUT", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization", "X-Riegar-Trial-Permit"], maxAge: 600 }));

  app.get("/api/ready", async (req, res) => {
    try {
      await ready();
      res.json({ status: "ready" });
    } catch {
      res.status(503).json({ status: "unavailable" });
    }
  });
  app.post("/api/contact", (req, res) => {
    res.status(503).json({ error: "El correo está deshabilitado en staging.", code: "STAGING_CONTACT_DISABLED" });
  });
  app.get("/api/capabilities/irrigation", auth, async (req, res) => {
    const enabled = canCreate(req);
    if (enabled && !budget) {
      try { await ready(); }
      catch { return res.status(503).json({ error: "El servicio de simulaciones no está disponible.", code: "IRRIGATION_MODEL_UNAVAILABLE" }); }
    }
    res.json({
      contractVersion: descriptor.contractVersion,
      modelVersion: descriptor.modelVersion,
      sourceHash: descriptor.sourceHash,
      creationEnabled: enabled,
      frontendOrigin: req.get("Origin") || origin,
      ...(enabled && !budget ? { creationScope } : {}),
      ...(enabled && ownersEnabled ? { irrigationDate: true } : {}),
      ...(enabled && ownersEnabled && farmManagement ? { wateringLink: true } : {}),
      ...(enabled && ownersEnabled && fieldSync === true ? { fieldSync: true, fieldIrrigatedAt: true } : {}),
      ...(enabled && budget ? { trial: budget.challenge() } : {}),
    });
  });
  app.post("/api/fincas/:fincaId/irrigation-simulations", auth, (req, res, next) => {
    if (creationEnabled !== true) return res.status(403).json({ error: "La creación de simulaciones está deshabilitada en staging.", code: "SIMULATION_CREATION_DISABLED" });
    if (!canCreate(req)) return res.status(403).json({ error: "Esta sesión no tiene habilitada la creación de simulaciones.", code: "SIMULATION_CREATION_DISABLED" });
    if (!allowedOrigins.includes(req.get("Origin"))) return res.status(403).json({ error: "La creación requiere un origen autorizado.", code: "ORIGIN_NOT_ALLOWED" });
    // El servicio transaccional identifica la finca con el usuario del JWT.
    if (!budget) return next();
    if (String(req.params.fincaId) !== String(creationFarmId) ||
        !budget.consume(req.get("X-Riegar-Trial-Permit"), { userId: req.user.userId, farmId: creationFarmId })) {
      return res.status(403).json({ error: "El ensayo requiere una autorización temporal de un solo uso. No se envió al cálculo.", code: "SIMULATION_CREATION_DISABLED" });
    }
    next();
  });
}

function installDefaultCors(app) {
  const allowedOrigins = (process.env.CORS_ORIGIN || "").split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
  app.use(cors({
    origin(origin, callback) {
      if (!origin || allowedOrigins.includes(origin)) {
        return callback(null, true);
      }

      return callback(new Error("Origin not allowed by CORS"));
    },
  }));
}

function createApp({ staging } = {}) {
  const app = express();
  const farmManagement = staging?.farmManagement === true;
  const descriptor = staging?.creationEnabled === true ? ACTIVE_V2 : ACTIVE_DESCRIPTOR;
  if (staging) installStagingRoutes(app, staging, descriptor);
  else installDefaultCors(app);
  app.use(express.json());

  app.get("/", (req, res) => {
    res.send("¡Hola Mundo desde el backend de RiegAR!");
  });
  app.get("/api/health", (req, res) => {
    res.status(200).json({ status: "ok" });
  });

  const registrationEmail = readRegistrationEmailConfig(process.env);
  app.get("/api/capabilities/account", (req, res) => {
    res.set("Cache-Control", "no-store").json({ passwordRecovery: Boolean(registrationEmail), ...(farmManagement && { farmManagement }) });
  });
  if (registrationEmail) {
    const db = require("./config/knex");
    const mail = createAccountMailer(registrationEmail);
    app.use(createEmailVerificationRouter(db, mail.sendRegistrationEmail));
    app.use(createPasswordRecoveryRouter(db, mail));
  } else {
    app.post(["/api/forgot-password", "/api/reset-password"], (req, res) => {
      res.status(404).json({ error: "La recuperación de contraseña todavía no está disponible." });
    });
  }
  app.use(authRoutes);
  app.use(fincasRoutes);
  if (farmManagement) app.use("/api/fincas/:fincaId/gestion", createFarmManagementRouter(require("./config/knex"), {
    origin: staging.origin, additionalOrigin: staging.additionalOrigin, weatherEnabled: staging.weatherEnabled === true,
  }));
  app.use(calculosRoutes);
  if (!staging) app.use(contactRoutes);
  app.use(descriptor === ACTIVE_V2
    ? createIrrigationSimulationRouter(require("./config/knex"), {
      descriptor, limitPilotSave: staging.creationScope === "pilot",
      fieldSync: staging.creationScope === "owners" && staging.fieldSync === true,
      irrigationDate: staging.creationScope === "owners",
      wateringLink: farmManagement && staging.creationScope === "owners",
    })
    : irrigationSimulationRoutes);

  app.use((error, req, res, next) => {
    if (error.type === "entity.too.large" && /^\/api\/fincas\/[^/]+\/(?:irrigation-simulations|gestion)(?:\/|$)/.test(req.path)) {
      return res.status(413).json({ error: "El cuerpo de la solicitud excede el límite permitido.", code: "PAYLOAD_TOO_LARGE" });
    }
    if (error.type === "entity.parse.failed" && error.status === 400) {
      return res.status(400).json({ error: "El cuerpo de la solicitud debe contener JSON válido.", code: "invalid_input" });
    }
    if (staging) {
      if (res.headersSent) return res.destroy();
      return res.status(500).json({ error: "Ocurrió un error en el servidor.", code: "INTERNAL_ERROR" });
    }
    next(error);
  });
  return app;
}

module.exports = createApp();
module.exports.createApp = createApp;
