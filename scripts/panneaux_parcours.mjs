// Créno : ajoute à des parcours d'examen TOUS leurs panneaux (passages piétons, ralentisseurs, carrefours prioritaires,
// limitations de vitesse…). Lancé par scripts/parcours_examen.py, avec les rues OpenStreetMap déjà téléchargées.
// Les règles ne sont écrites qu'une fois : les fonctions sont lues dans assets/app.js (les mêmes que « Apprendre à conduire »).
// Entrée (stdin) : { elements, origine: [lat, lon], parcours } ; sortie (stdout) : les parcours complétés.
import { readFileSync } from "node:fs";

const app = readFileSync(new URL("../assets/app.js", import.meta.url), "utf-8");
const fonction = (nom) => {
  const m = new RegExp(`^  function ${nom}\\([^\\n]*(?:\\}\\n|\\n[\\s\\S]*?^  \\}\\n)`, "m").exec(app);
  if (!m) throw new Error(`fonction ${nom} introuvable dans assets/app.js`);
  return m[0];
};
const dire = /^  var PARCOURS_DIRE = \{[\s\S]*?\};\n/m.exec(app);
if (!dire) throw new Error("PARCOURS_DIRE introuvable dans assets/app.js");
const noms = ["xyParcours", "navTrace", "ecartCap", "pointsDuTrace", "osmRanger", "typeSigne", "osmLimite", "analyserTrace", "fusionnerPanneaux"];
const outils = new Function(`var OSM = { ways: {}, nodes: {} }, SENS_UNIQUES = { ways: {} };\n${dire[0]}${noms.map(fonction).join("")}
  return { ranger: osmRanger, analyser: analyserTrace, fusionner: fusionnerPanneaux, trace: navTrace, points: pointsDuTrace };`)();

const { elements, origine, parcours } = JSON.parse(readFileSync(0, "utf-8"));
const noeuds = new Map(elements.filter((e) => e.type === "node").map((e) => [e.id, e]));
const ROUTES = /^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|road|motorway_link|trunk_link|primary_link|secondary_link|tertiary_link)$/;
outils.ranger({ elements: elements.filter((e) => e.type === "node" && e.tags) });
outils.ranger({ elements: elements.filter((e) => e.type === "way" && ROUTES.test(e.tags?.highway || "")
  || (e.type === "way" && e.tags?.highway === "service" && e.tags?.oneway)).map((e) => {
  const ids = (e.nodes || []).filter((n) => noeuds.has(n));
  return { ...e, nodes: ids, geometry: ids.map((n) => ({ lat: noeuds.get(n).lat, lon: noeuds.get(n).lon })) };
}) });
for (const p of parcours) {
  const tr = outils.trace(outils.points(p.d), (p.etapes.at(-1) || {}).d);
  outils.fusionner(p, outils.analyser(origine, tr, p.etapes));
}
process.stdout.write(JSON.stringify(parcours));
