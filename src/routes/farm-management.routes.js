const express = require("express");
const auth = require("../middleware/auth.middleware");
const { HttpInputError, routeId, knownFields } = require("./irrigation-simulations.http");
const { createFarmManagementService } = require("../services/farm-management.service");

function createFarmManagementRouter(db, { origin, additionalOrigin, weatherEnabled } = {}) {
  const allowedOrigins = [origin, additionalOrigin].filter(Boolean);
  const service = createFarmManagementService(db, { weatherEnabled });
  const router = express.Router({ mergeParams: true });
  router.use(auth);
  router.use((req, res, next) => {
    res.set("Cache-Control", "private, no-store");
    if (req.method !== "GET" && req.method !== "HEAD" && allowedOrigins.length && !allowedOrigins.includes(req.get("Origin"))) {
      return res.status(403).json({ error: "La operación requiere el origen autorizado.", code: "ORIGIN_NOT_ALLOWED" });
    }
    next();
  });

  function handler(operation, { query = false, body = false, item = false, status = 200 } = {}) {
    return async (req, res) => {
      try {
        if (!query) knownFields(req.query, [], "query");
        if (body && !req.is("application/json")) {
          return res.status(415).json({ error: "Se requiere un cuerpo JSON.", code: "INVALID_CONTENT_TYPE" });
        }
        const args = [req.user.userId, routeId(req.params.fincaId, "fincaId")];
        if (item) args.push(routeId(req.params.id, "id"));
        if (query) args.push(req.query);
        if (body) args.push(req.body);
        return res.status(status).json(await operation(...args));
      } catch (error) {
        if (error instanceof HttpInputError) return res.status(error.status || 400).json({ error: error.message, code: error.code, field: error.field });
        if (error.code === "ER_DUP_ENTRY") return res.status(409).json({
          error: "El registro ya está relacionado con otra tarea. Revisá los datos de la finca.", code: "FARM_MANAGEMENT_CONFLICT",
        });
        console.error("Error inesperado al gestionar la finca.");
        return res.status(500).json({ error: "Ocurrió un error en el servidor.", code: "INTERNAL_ERROR" });
      }
    };
  }

  router.get("/resumen", handler(service.overview));
  router.get("/indicadores", handler(service.analytics));
  router.get("/simulaciones-informe", handler(service.simulationsForReport, { query: true }));
  router.get("/ubicacion", handler(service.getLocation));
  router.get("/ubicacion/localidades", handler(service.searchLocalities, { query: true }));
  router.put("/ubicacion", handler(service.updateLocation, { body: true }));
  router.get("/clima", handler((userId, fincaId, query) => {
    knownFields(query, ["localidadId", "latitud", "longitud"], "query");
    return service.getWeather(userId, fincaId, query);
  }, { query: true }));
  router.get("/sectores", handler(service.listSectors, { query: true }));
  router.get("/sectores/:id", handler(service.readSector, { item: true }));
  router.post("/sectores", handler(service.createSector, { body: true, status: 201 }));
  router.put("/sectores/:id", handler(service.editSector, { body: true, item: true }));
  router.put("/sectores/:id/estado", handler(service.setSectorArchived, { body: true, item: true }));
  router.get("/turnos", handler(service.listTurns, { query: true }));
  router.post("/turnos", handler(service.createTurn, { body: true, status: 201 }));
  router.put("/turnos/:id", handler(service.editTurn, { body: true, item: true }));
  router.put("/turnos/:id/estado", handler(service.changeTurn, { body: true, item: true }));
  router.get("/observaciones", handler(service.listObservations, { query: true }));
  router.get("/observaciones/:id", handler(service.readObservation, { item: true }));
  router.post("/observaciones", handler(service.createObservation, { body: true, status: 201 }));
  router.put("/observaciones/:id", handler(service.editObservation, { body: true, item: true }));
  router.put("/observaciones/:id/tarea", handler(service.taskFromObservation, { body: true, item: true }));
  router.get("/tratamientos", handler(service.listTreatments, { query: true }));
  router.get("/tratamientos/:id", handler(service.readTreatment, { item: true }));
  router.post("/tratamientos", handler(service.createTreatment, { body: true, status: 201 }));
  router.put("/tratamientos/:id", handler(service.editTreatment, { body: true, item: true }));
  router.get("/riegos", handler(service.listWaterings, { query: true }));
  router.get("/riegos/:id", handler(service.readWatering, { item: true }));
  router.post("/riegos", handler(service.createWatering, { body: true, status: 201 }));
  router.put("/riegos/:id", handler(service.editWatering, { item: true, body: true }));
  router.put("/riegos/:id/anulacion", handler(service.voidWatering, { item: true, body: true }));
  router.get("/tareas", handler(service.listTasks, { query: true }));
  router.get("/tareas/:id", handler(service.readTask, { item: true }));
  router.post("/tareas", handler(service.createTask, { body: true, status: 201 }));
  router.put("/tareas/:id", handler(service.editTask, { item: true, body: true }));
  router.put("/tareas/:id/estado", handler(service.changeTaskStatus, { item: true, body: true }));
  return router;
}

module.exports = { createFarmManagementRouter };
