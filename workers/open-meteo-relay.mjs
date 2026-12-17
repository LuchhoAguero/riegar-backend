const endpoint = "https://api.open-meteo.com/v1/forecast";
const fields = {
  timezone: "America/Argentina/Buenos_Aires",
  forecast_days: "7",
  past_days: "2",
  temperature_unit: "celsius",
  wind_speed_unit: "kmh",
  precipitation_unit: "mm",
  current: "temperature_2m,relative_humidity_2m,wind_speed_10m,wind_direction_10m,precipitation,weather_code,is_day",
  daily: "temperature_2m_min,temperature_2m_max,precipitation_sum,precipitation_probability_max,et0_fao_evapotranspiration,weather_code",
};

function isCoordinate(value, min, max) {
  return typeof value === "string" && /^-\d{2}\.\d{3}$/.test(value) && Number(value) >= min && Number(value) <= max;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== "/v1/forecast" || url.search) return new Response(null, { status: 404 });
    if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
    if (!env.RIEGAR_WEATHER_RELAY_TOKEN || request.headers.get("Authorization") !== "Bearer " + env.RIEGAR_WEATHER_RELAY_TOKEN) {
      return new Response(null, { status: 401 });
    }
    const point = await request.json().catch(() => null);
    if (!isCoordinate(point?.latitude, -56, -21) || !isCoordinate(point?.longitude, -74, -53)) {
      return new Response(null, { status: 400 });
    }
    const forecast = new URL(endpoint);
    forecast.search = new URLSearchParams({ latitude: point.latitude, longitude: point.longitude, ...fields }).toString();
    try {
      const response = await fetch(forecast, {
        signal: AbortSignal.timeout(8500), redirect: "manual", headers: { Accept: "application/json" },
      });
      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel().catch(() => {});
        return new Response(null, { status: 502 });
      }
      const headers = new Headers({ "Cache-Control": "no-store" });
      for (const field of ["Content-Type", "Retry-After"]) {
        const value = response.headers.get(field);
        if (value) headers.set(field, value);
      }
      return new Response(response.body, { status: response.status, headers });
    } catch {
      return new Response(null, { status: 502 });
    }
  },
};
