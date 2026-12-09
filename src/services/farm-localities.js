const localities = require("../data/argentina-localities.json");

function normalize(value) {
  return value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, " ").trim();
}

const index = localities.map(place => ({
  place,
  name: normalize(place.nombre),
  province: normalize(place.provincia),
  department: normalize(place.departamento ?? ""),
  words: normalize([place.nombre, place.departamento, place.provincia].filter(Boolean).join(" ")).split(" "),
}));
const compareText = new Intl.Collator("es").compare;
const provinces = [...new Set(localities.map(place => place.provincia))].sort(compareText);
const departmentSets = new Map(provinces.map(province => [province, new Set()]));
for (const { provincia, departamento } of localities) {
  if (departamento) departmentSets.get(provincia).add(departamento);
}
const departmentsByProvince = Object.fromEntries([...departmentSets].map(([province, departments]) =>
  [province, [...departments].sort(compareText)]));
const byId = new Map(localities.map(place => [place.id, place]));

function lookupLocalities(value, province, department) {
  const query = normalize(value);
  if (query.length < 3) return [];
  const terms = query.split(" ");
  const provinceKey = province && normalize(province);
  const departmentKey = department && normalize(department);
  return index.filter(entry => {
    if (provinceKey && entry.province !== provinceKey) return false;
    if (departmentKey && entry.department !== departmentKey) return false;
    const words = provinceKey ? entry.name.split(" ") : entry.words;
    return terms.every(term => words.some(word => word.startsWith(term)));
  })
    .sort((a, b) => Number(b.name === query) - Number(a.name === query)
      || Number(b.name.startsWith(query)) - Number(a.name.startsWith(query))
      || compareText(a.place.nombre, b.place.nombre)
      || compareText(a.place.provincia, b.place.provincia)
      || compareText(a.place.departamento ?? "", b.place.departamento ?? ""))
    .slice(0, 12)
    .map(entry => entry.place);
}

const findLocality = id => byId.get(id);

function resolveFarmLocality({ localidad_finca, departamento, provincia }) {
  if (!localidad_finca || !provincia) return null;
  const name = normalize(localidad_finca);
  const province = normalize(provincia);
  const department = normalize(departamento ?? "");
  if (!name || !province) return null;
  const matches = index.filter(entry => entry.name === name && entry.province === province
    && (!department || entry.department === department));
  return matches.length === 1 ? matches[0].place : null;
}

module.exports = { lookupLocalities, findLocality, provinces, departmentsByProvince, resolveFarmLocality };
