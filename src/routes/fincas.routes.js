const express = require("express");
const knex = require("../config/knex");
const authMiddleware = require("../middleware/auth.middleware");

const router = express.Router();

const textFields = [
  ["nombre_finca", "Nombre de la finca", 255],
  ["ubicacion", "Ubicación", 255],
  ["provincia", "Provincia", 120],
  ["departamento", "Departamento", 120],
  ["localidad_finca", "Localidad", 120],
  ["cultivo_principal", "Cultivo principal", 120],
  ["sistema_riego", "Sistema de riego", 80],
  ["observaciones", "Observaciones", 1500],
];
const irrigatedAreaLimit = "La superficie irrigada no puede superar la superficie total.";

function parseSurface(value, allowZero) {
  if (value === null) return null;
  if (typeof value !== "string" && typeof value !== "number") return undefined;
  const text = String(value).trim().replace(",", ".");
  if (text === "") return null;
  if (/^\d{1,7}(?:\.\d{1,3})?$/.test(text) && (allowZero || Number(text) > 0)) return text;
}

function readFarmData(body, current = {}) {
  const values = {};
  for (const [key, label, limit] of textFields) {
    const value = body[key];
    if (value === undefined) continue;
    if (value !== null && typeof value !== "string") return { error: `${label} debe ser texto.` };
    const clean = value?.trim() || null;
    if (clean?.length > limit) return { error: `${label} admite hasta ${limit} caracteres.` };
    values[key] = clean;
  }

  const next = key => Object.hasOwn(values, key) ? values[key] : current[key];
  if (!next("nombre_finca")) return { error: "El nombre de la finca es obligatorio." };

  for (const key of ["superficie_ha", "superficie_irrigada_ha"]) {
    if (body[key] === undefined) continue;
    const irrigated = key === "superficie_irrigada_ha";
    const value = parseSurface(body[key], irrigated);
    if (value === undefined) return {
      error: `Ingresá una superficie ${irrigated ? "irrigada no negativa" : "total mayor que cero"}, con hasta 7 dígitos enteros y 3 decimales.`,
    };
    values[key] = value;
  }

  const total = next("superficie_ha");
  const irrigated = next("superficie_irrigada_ha");
  if (total != null && irrigated != null && Number(irrigated) > Number(total)) return { error: irrigatedAreaLimit };
  return { values };
}

function isIrrigatedAreaConstraint(error) {
  return error.code === "ER_CHECK_CONSTRAINT_VIOLATED" &&
    error.sqlMessage?.includes("fincas_superficie_irrigada_ck");
}

router.post("/api/fincas", authMiddleware, async (req, res) => {
  try {
    const user_id = req.user.userId;
    const { error, values } = readFarmData(req.body ?? {});
    if (error) return res.status(400).json({ error });
    const [newFincaId] = await knex("fincas").insert({ ...values, user_id });

    res.status(201).json({ message: "Finca creada con éxito.", fincaId: newFincaId });
  } catch (error) {
    console.error("Error al crear finca.");
    res.status(500).json({ error: "Ocurrió un error en el servidor." });
  }
});

router.get("/api/fincas", authMiddleware, async (req, res) => {
  try {
    const user_id = req.user.userId;
    const fincas = await knex("fincas").where({ user_id });

    res.json(fincas);
  } catch (error) {
    console.error("Error al obtener fincas.");
    res.status(500).json({ error: "Ocurrió un error en el servidor." });
  }
});

router.delete("/api/fincas/:id", authMiddleware, async (req, res) => {
  try {
    const { id } = req.params;
    const user_id = req.user.userId;
    const deleted = await knex.transaction(async (trx) => {
      // Lock the owned parent while checking dependencies and deleting children.
      const finca = await trx("fincas").where({ id, user_id }).forUpdate().first();
      if (!finca) return false;

      const simulation = await trx("irrigation_simulations")
        .where({ finca_id: id }).select("id").first();
      if (simulation) {
        const conflict = new Error("La finca posee simulaciones de riego guardadas y no puede eliminarse.");
        conflict.code = "FARM_HAS_IRRIGATION_SIMULATIONS";
        throw conflict;
      }

      await trx("calculos").where({ finca_id: id }).del();
      await trx("fincas").where({ id, user_id }).del();
      return true;
    });

    if (!deleted) {
      return res
        .status(404)
        .json({ error: "Finca no encontrada o no tienes permiso." });
    }

    res.json({ message: "Finca y sus cálculos eliminados correctamente." });
  } catch (error) {
    if (error.code === "FARM_HAS_IRRIGATION_SIMULATIONS") {
      return res.status(409).json({ error: error.message, code: error.code });
    }
    // Knex rejects only after rollback. Keep FK failures controlled and generic:
    // another dependent row must not cause partial loss of Manning history.
    if (error.code === "ER_ROW_IS_REFERENCED_2" || error.errno === 1451) {
      return res.status(409).json({
        error: "La finca tiene registros asociados y no puede eliminarse.",
        code: "FARM_DELETE_CONFLICT",
      });
    }
    console.error("Error al eliminar finca.");
    res.status(500).json({ error: "Error en el servidor." });
  }
});

router.put("/api/fincas/:id", authMiddleware, async (req, res) => {
  try {
    const { id } = req.params;
    const user_id = req.user.userId;
    const ownedFarm = { id, user_id };
    const finca = await knex("fincas").where(ownedFarm).first();

    if (!finca) {
      return res
        .status(404)
        .json({ error: "Finca no encontrada o no tienes permiso." });
    }

    const { error, values } = readFarmData(req.body ?? {}, finca);
    if (error) return res.status(400).json({ error });

    const updated = await knex("fincas").where(ownedFarm).update({ ...values, updated_at: knex.fn.now() });
    if (!updated) return res.status(404).json({ error: "Finca no encontrada o no tienes permiso." });

    res.json({ message: "Finca actualizada correctamente." });
  } catch (error) {
    if (isIrrigatedAreaConstraint(error)) return res.status(400).json({ error: irrigatedAreaLimit });
    console.error("Error al actualizar finca.");
    res.status(500).json({ error: "Error en el servidor." });
  }
});

module.exports = router;
