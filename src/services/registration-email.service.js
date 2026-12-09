const { renderAccountEmail } = require("./account-email.template");

const ENDPOINT = "https://api.brevo.com/v3/smtp/email";

function readRegistrationEmailConfig(env) {
  if (env.RIEGAR_VERIFY_REGISTRATION_EMAIL !== "true") return null;
  const { BREVO_API_KEY: apiKey, BREVO_SENDER_EMAIL: email, RIEGAR_AUTH_FRONTEND_ORIGIN: origin } = env;
  let frontend;
  try { frontend = new URL(origin); } catch { /* Configuración incompleta */ }
  const loopback = frontend?.protocol === "http:" && ["127.0.0.1", "localhost"].includes(frontend.hostname);
  if (!apiKey?.trim() || /\s/.test(apiKey) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email ?? "") ||
      frontend?.origin !== origin || !(frontend?.protocol === "https:" || loopback)) {
    throw new Error("Configuración de verificación de registro incompleta.");
  }
  return { apiKey, email, origin };
}

function createAccountMailer({ apiKey, email, origin }, send = globalThis.fetch) {
  function accountLink(path, token) {
    const link = new URL(path, origin);
    link.hash = new URLSearchParams({ token }).toString();
    return String(link);
  }

  async function deliver(recipient, { subject, tag, ...message }) {
    const response = await send(ENDPOINT, {
      method: "POST",
      headers: { "api-key": apiKey, "content-type": "application/json", accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(8000),
      body: JSON.stringify({
        sender: { email, name: "RiegAR" },
        to: [{ email: recipient }],
        subject,
        tags: [tag],
        ...renderAccountEmail(message),
      }),
    });
    const accepted = response.status === 201 && typeof (await response.json())?.messageId === "string";
    if (!accepted) throw new Error("Brevo no confirmó el envío.");
  }

  return {
    sendRegistrationEmail: (recipient, token) => deliver(recipient, {
      subject: "Confirmá tu correo en RiegAR",
      tag: "riegar-confirmacion",
      title: "Confirmá tu correo",
      intro: "Activá tu cuenta para empezar a usar RiegAR.",
      action: { label: "Confirmar mi correo", url: accountLink("/verificar-correo", token) },
      detailTitle: "Tenés 30 minutos para confirmar",
      detail: "Después de abrir el enlace, ingresá la contraseña que elegiste al registrarte.",
      footer: "Si no pediste crear una cuenta en RiegAR, podés ignorar este correo.",
    }),
    sendPasswordReset: (recipient, token) => deliver(recipient, {
      subject: "Recuperá tu contraseña de RiegAR",
      tag: "riegar-recuperacion",
      title: "Recuperá tu contraseña",
      intro: "Pediste cambiar la contraseña de tu cuenta de RiegAR. Elegí una nueva para volver a ingresar.",
      action: { label: "Cambiar mi contraseña", url: accountLink("/restablecer-contrasena", token) },
      detailTitle: "El enlace vence en 30 minutos",
      detail: "Podés usarlo una sola vez para guardar tu nueva contraseña.",
      footer: "Si no solicitaste el cambio, podés ignorar este correo.",
    }),
    sendPasswordChanged: (recipient) => deliver(recipient, {
      subject: "Cambió tu contraseña de RiegAR",
      tag: "riegar-contrasena-actualizada",
      title: "Tu contraseña se actualizó",
      intro: "Ya podés ingresar a RiegAR con tu nueva contraseña. Las sesiones anteriores quedaron cerradas.",
      detailTitle: "¿No hiciste este cambio?",
      detail: "Pedí un enlace de recuperación desde el inicio de sesión de RiegAR.",
      footer: "Este correo confirma un cambio en tu cuenta de RiegAR.",
    }),
  };
}

module.exports = { createAccountMailer, readRegistrationEmailConfig };
