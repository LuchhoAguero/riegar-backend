const bcryptInput = (value) => typeof value === "string" && value.length > 0 && Buffer.byteLength(value) <= 72;

function newPasswordError(value) {
  if (!bcryptInput(value)) {
    return typeof value === "string" && value.length > 0
      ? "La contraseña es demasiado larga. Probá una más corta."
      : "Ingresá una contraseña.";
  }
  if ([...value].length < 8) return "Usá al menos 8 caracteres.";
  if (!/\p{Lu}/u.test(value) || !/\p{Ll}/u.test(value)) {
    return "Incluí una mayúscula y una minúscula.";
  }
  return null;
}

module.exports = { bcryptInput, newPasswordError };
