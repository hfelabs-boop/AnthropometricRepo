// By country & role: aggregated statistics from the four open datasets plus every paper we extracted tables from.
// Four sub-views: design values (P5/P50/P95 of one country and role: body charts and a table ready to paste into slides),
// ranking (dot plot + table), matrix (countries x measures heat table) and every population (traceable rows).
import { h, $, $$, fmtInt, fmtNum, fmtFixed, dataTable, toCSV, download, readHash, writeHash, toast, mixPercentiles, rowDist } from "./util.js";
import { objects } from "./db.js";
import { dotplot } from "./charts.js";
import { bodyMap, valueCard, specFor } from "./mannequin.js";
import { categoryOf, categoryOrder } from "./measurecat.js";
import { plainName, plainWords } from "./plainnames.js";

const SEX_COLOR = { M: "--s1", F: "--s2", both: "--s3" };
const SEX_LABEL = { M: "Men", F: "Women", both: "Mixed / not stated" };
const PCTS = [["p5", "P5"], ["p50", "P50"], ["p95", "P95"]];
const PCT_LABEL = Object.fromEntries(PCTS);
const REL = { high: "High", medium: "Medium", low: "Low" };
const REL_TAG = { high: "good", medium: "warn", low: "bad" };
const REL_OK = { high: ["high"], medium: ["high", "medium"], all: ["high", "medium", "low"] };
const REL_RANK = { high: 0, medium: 1, low: 2 };
// 95% confidence half-width of a 5th or 95th percentile, in SD / sqrt(n): a sample percentile of a normal population has a
// standard error of 2.113 SD / sqrt(n); one estimated as mean ± 1.645 SD has sqrt(1 + 1.645² / 2) = 1.534 SD / sqrt(n).
const CI_REPORTED = 1.96 * 2.113, CI_ESTIMATED = 1.96 * 1.534;
const LENGTH_UNITS = ["mm", "cm", "0.1 mm", "in", "m"];
// Sidebar categories whose measures are heights or lengths of the whole body or a limb: only those scale the figures.
const SCALE_CATS = ["Heights (standing)", "Seated", "Limbs & reach"];
// Girths, breadths and depths in those categories (hip breadth sitting, waist depth ...) are not heights or lengths.
const NOT_LENGTH = /circumference|girth|perimeter|breadth|width|depth|diameter|thickness|clearance|^shoulder_length$|neck_length|^elbow_rest_height$/;
const MATRIX_MEASURES = ["stature", "mass", "bmi", "sitting_height", "chest_circumference", "waist_circumference",
  "head_circumference", "hand_length", "foot_length", "buttock_knee_length"];

export async function initCompare() {
  const [measures, roll, papers, surveys, otherUnits] = await Promise.all([
    objects("SELECT * FROM measures ORDER BY sort"),
    objects("SELECT * FROM rollup"),
    objects("SELECT paper_id, title, open_copy_url, original_url, local_file, survey_id FROM papers"),
    // One entry per survey population (subgroups of a survey left out), for picking a single survey in the design view.
    objects(`SELECT country, service_role, survey_group, MIN(population) AS population, MIN(year_start) AS year, MAX(CASE WHEN sex = 'M' THEN n END) AS n_m, MAX(CASE WHEN sex = 'F' THEN n END) AS n_f, MAX(CASE WHEN sex = 'both' THEN n END) AS n_b, MAX(n) AS n, GROUP_CONCAT(DISTINCT sex) AS sexes
      FROM aggregates WHERE is_primary = 1 AND population_type != 'civilian' AND survey_group NOT LIKE '%#sub%' AND mean IS NOT NULL
      GROUP BY country, service_role, survey_group`),
    // Lengths are stored in mm; other `other:` measures keep their printed unit (kg, %, ratio, degrees, N ...).
    objects("SELECT measure_key, MIN(unit_original) AS unit FROM aggregates WHERE measure_key LIKE 'other:%' GROUP BY measure_key"),
  ]);
  const M = Object.fromEntries(measures.map(m => [m.key, m]));
  const paperByFile = Object.fromEntries(papers.filter(p => p.local_file).map(p => [p.local_file, p]));
  const paperBySource = Object.fromEntries(papers.map(p => [p.paper_id, p]));
  // Labels for `other:` measures come from the data.
  const labelVotes = {};
  for (const r of roll) if (r.measure_key.startsWith("other:")) { const v = labelVotes[r.measure_key] ||= new Map(); v.set(r.measure_label, (v.get(r.measure_label) || 0) + 1); }
  const otherLabel = Object.fromEntries(Object.entries(labelVotes).map(([k, v]) =>
    [k, [...v].sort((a, b) => (/^[\x00-\x7f]*$/.test(b[0]) - /^[\x00-\x7f]*$/.test(a[0])) || b[1] - a[1])[0][0]]));
  const label = k => M[k]?.label || otherLabel[k] || k.replace(/^other:/, "").replace(/_/g, " ");
  const otherUnit = Object.fromEntries(otherUnits.map(r => [r.measure_key, LENGTH_UNITS.includes(r.unit) ? "mm" : r.unit]));
  const unitOf = k => M[k]?.unit || otherUnit[k] || "mm";

  const fresh = () => ({ sub: "design", country: "United States", role: "Army", m: "stature", cat: "", pct: "p95", sex: "M", rel: "medium", scope: "category", survey: "",
    sort: "mean-desc", minN: 0, civilians: false, all: false, zoom: true, dzoom: false, body: true, range: "pct", only: false });
  // Links made before the design view carried lists of countries and roles; one entry becomes the choice, several mean all.
  const parseState = text => {
    const o = JSON.parse(text);
    if (!("country" in o) && ("countries" in o || "roles" in o || "matrixRole" in o || "sub" in o)) {
      const cs = o.countries || [], rs = o.roles || [];
      o.country = cs.length === 1 ? cs[0] : "";
      o.role = rs.length === 1 ? rs[0] : (o.matrixRole || "");
      o.sub ||= "ranking"; o.only = !!(o.country || o.role);
      if (!("minN" in o)) o.minN = 100;
    }
    delete o.countries; delete o.roles; delete o.matrixRole;
    return { ...fresh(), ...o };
  };
  let st = fresh();
  const { view, params } = readHash();
  if (view === "compare" && params.get("s")) { try { st = parseState(params.get("s")); } catch { /* ignore */ } }
  const save = () => { if (readHash().view === "compare") writeHash("compare", new URLSearchParams({ s: JSON.stringify(st) })); };

  // measure choices: those with data, most widely covered first within category order
  const cover = {};
  for (const r of roll) (cover[r.measure_key] ||= new Set()).add(`${r.country}|${r.service_role}`);
  const measureKeys = Object.keys(cover).sort((a, b) => (M[a] ? 0 : 1) - (M[b] ? 0 : 1) || cover[b].size - cover[a].size || label(a).localeCompare(label(b)));
  const catOf = k => categoryOf(k, M[k]?.category);
  const catNames = categoryOrder([...new Set(measureKeys.map(catOf))]);
  const catCount = Object.fromEntries(catNames.map(c => [c, measureKeys.filter(k => catOf(k) === c).length]));
  // Where a measure is taken ("Vertical distance from the floor to the acromion (tip of the shoulder).") and its everyday name, for the selected measure.
  const whereOf = k => { const s = specFor(k, "M"); return s.kind === "exact" ? s.desc.replace(/\.?$/, ".") : ""; };
  // The search also reads where the harmonized measures are taken, so "shoulder floor" finds Acromion height.
  const searchText = k => `${label(k)} ${k.replace(/^other:/, "").replace(/_/g, " ")} ${catOf(k)} ${plainWords(k)} ${M[k] ? whereOf(k) : ""}`.toLowerCase();
  const aboutOf = k => [plainName(k), whereOf(k)].filter(Boolean);
  const searchIndex = new Map(measureKeys.map(k => [k, searchText(k)]));
  let measureQuery = "";
  const countries = [...new Set(roll.map(r => r.country))].sort();
  const rolesOf = new Map();  // country -> Map(role -> Set(measure keys))
  for (const r of roll) {
    const byRole = rolesOf.get(r.country) || rolesOf.set(r.country, new Map()).get(r.country);
    (byRole.get(r.service_role) || byRole.set(r.service_role, new Set()).get(r.service_role)).add(r.measure_key);
  }
  const allRoles = new Map();
  for (const m of rolesOf.values()) for (const [role, ks] of m) { const a = allRoles.get(role) || allRoles.set(role, new Set()).get(role); ks.forEach(k => a.add(k)); }
  const relOK = r => REL_OK[st.rel].includes(r.reliability);
  const inChoice = r => (!st.country || r.country === st.country) && (!st.role || r.service_role === st.role);
  const scoped = () => st.sub === "design" || st.only;
  const inScope = r => !scoped() || inChoice(r);
  const where = () => `${st.country || "All countries"} · ${st.role || "All roles"}`;
  const shownWhere = () => scoped() ? where() : "All countries · All roles";
  const isApprox = (r, p) => r.pct_estimated != null ? r.pct_estimated.split(" ").includes(p) : r.pct_basis !== "reported";
  const used = new Set(roll.flatMap(r => { try { return JSON.parse(r.survey_groups || "[]").map(g => `${r.country}|${r.service_role}|${g}`); } catch { return []; } }));
  const inCombined = x => used.has(`${x.country}|${x.service_role}|${x.survey_group}`);
  // Surveys of a group: those in the combined values, plus (when all reliability levels are shown) the ones left out of them.
  const surveysOf = (c, role) => surveys.filter(x => x.country === c && x.service_role === role && (inCombined(x) || st.rel === "all"))
    .sort((a, b) => (b.year ?? -1) - (a.year ?? -1) || (b.n ?? 0) - (a.n ?? 0) || a.population.localeCompare(b.population));
  const surveyName = x => `${x.population}${x.year ? ` (${x.year})` : ""}`;
  const sexWords = x => (x.sexes || "").split(",").map(s => ({ M: "men", F: "women", both: "mixed" }[s])).filter(Boolean).join(" & ");
  const surveyN = x => [["n_m", "men"], ["n_f", "women"], ["n_b", "mixed"]].filter(([k]) => x[k]).map(([k, w]) => `${fmtInt(x[k])} ${w}`).join(", ");
  // Rows of the one survey chosen in the design view, shaped like roll-up rows (percentiles from the row's own distribution).
  const surveyCache = new Map();
  let surveyData = null;
  async function loadSurvey() {
    const key = `${st.country}|${st.role}|${st.survey}`;
    if (!surveyCache.has(key)) {
      const data = await objects("SELECT * FROM aggregates WHERE country = ? AND service_role = ? AND survey_group = ? AND is_primary = 1 AND mean IS NOT NULL", [st.country, st.role, st.survey]);
      surveyCache.set(key, data.map(r => {
        const d = rowDist(r);
        return { ...r, n_total: r.n, p5: d ? d.a : null, p50: d ? d.m : null, p95: d ? d.c : null,
          pct_basis: !d ? "" : d.rep.every(Boolean) ? "reported" : d.rep.some(Boolean) ? "mixed" : "estimated",
          pct_estimated: d ? PCTS.map(([p]) => p).filter((p, i) => !d.rep[i]).join(" ") : "",
          sources: r.source_id, year_min: r.year_start, year_max: r.year_start, n_surveys: 1 };
      }));
    }
    return surveyCache.get(key);
  }

  const root = $("#view-compare");
  root.replaceChildren(
    h("div", { class: "hero" }, h("h1", {}, "By country & role"),
      h("p", {}, "Body measurements of military populations, by country and role (army, air force, aircrew, pilots, recruits …). ",
        "Choose a country, a role and a measure: ", h("b", {}, "Design values"), " gives the 5th, 50th and 95th percentiles with body charts and a table ready to paste into slides. ",
        h("b", {}, "Ranking"), " and ", h("b", {}, "Matrix"), " compare groups; ", h("b", {}, "Every population"), " lists each source with a link to the paper and page.")),
    h("div", { class: "layout" },
      h("aside", { class: "panel sidebar", id: "compare-sidebar", "aria-label": "Filters" },
        h("div", { class: "sidebar-head" }, h("h2", {}, "Filters"),
          h("div", {}, h("button", { class: "btn ghost small", id: "cmp-reset", type: "button" }, "Reset"),
            h("button", { class: "icon-btn only-mobile", "data-close-sidebar": "", type: "button", "aria-label": "Close" }, "✕"))),
        h("div", { id: "cmp-filters" })),
      h("div", { class: "panel", style: { minWidth: 0 } }, h("div", { class: "content-pad" },
        h("div", { class: "cmp-title" }, h("span", { class: "small muted" }, "Survey population"), h("h2", { id: "cmp-title" })),
        h("div", { class: "toolbar", style: { marginBottom: "6px" } },
          h("button", { class: "btn only-mobile", type: "button", "data-open-sidebar": "compare-sidebar" }, "☰ Filters"),
          h("div", { class: "result-count", id: "cmp-count", "aria-live": "polite" }), h("div", { class: "grow" }),
          h("button", { class: "btn", id: "cmp-body-toggle", type: "button", "aria-pressed": "true", title: "Show or hide the body map" }, "Body map: on"),
          h("button", { class: "btn", id: "cmp-share", type: "button" }, "🔗 Share"),
          h("button", { class: "btn", id: "cmp-export", type: "button" }, "⤓ CSV")),
        h("div", { class: "subtabs", role: "tablist", id: "cmp-subtabs" },
          [["design", "Design values"], ["ranking", "Ranking"], ["matrix", "Matrix"], ["detail", "Every population"]].map(([k, t]) =>
            h("button", { class: "subtab", role: "tab", "data-sub": k, "aria-selected": "false", onclick: () => { st.sub = k; render(); } }, t))),
        h("div", { id: "cmp-body" })))));

  let lastExport = null;

  // Measure picker: pick a category, type to search any word of the name, then click a result. Enter takes the top match.
  const measureHere = k => (surveyData || roll).some(r => r.measure_key === k && (surveyData || inScope(r)));

  function measurePicker() {
    const MAX = 300;
    let active = 0, shown = [];
    // Measures with data for the chosen country and role (and the reliability filter): groups and sexes per measure.
    const avail = new Map();
    for (const r of surveyData || roll) {
      if ((!surveyData && !inScope(r)) || !relOK(r) || (st.sub !== "design" && (r.n_total ?? 0) < st.minN)) continue;
      const e = avail.get(r.measure_key) || avail.set(r.measure_key, { groups: new Set(), sexes: new Set(), label: r.measure_label }).get(r.measure_key);
      e.groups.add(`${r.country}|${r.service_role}`); e.sexes.add(r.sex);
    }
    const one = scoped() && st.country && st.role;
    const nameOf = label;
    const badge = k => { const e = avail.get(k); return one ? ["M", "F", "both"].filter(x => e.sexes.has(x)).map(x => ({ M: "M", F: "F", both: "mixed" }[x])).join(" ") : e.groups.size; };
    const keys = measureKeys.filter(k => avail.has(k));
    if (st.cat && !keys.some(k => catOf(k) === st.cat)) st.cat = "";
    const input = h("input", { class: "input", id: "cmp-msearch", type: "search", placeholder: `Search ${keys.length} measures…`, "aria-label": "Search measures",
      autocomplete: "off", value: measureQuery });
    const catSel = h("select", { class: "input", "aria-label": "Measure category" },
      h("option", { value: "" }, `All categories (${keys.length})`),
      catNames.map(c => [c, keys.filter(k => catOf(k) === c).length]).filter(([, n]) => n).map(([c, n]) => h("option", { value: c, selected: c === st.cat }, `${c} (${n})`)));
    const list = h("div", { class: "mpick-list", role: "listbox", "aria-label": "Measures" });
    const count = h("div", { class: "small muted", "aria-live": "polite" });
    const pick = k => { const top = list.scrollTop; st.m = k; render().then(() => { const l = $(".mpick-list"); if (l) l.scrollTop = top; $("#cmp-msearch")?.focus({ preventScroll: true }); }); };
    const refresh = () => {
      const terms = measureQuery.toLowerCase().split(/\s+/).filter(Boolean);
      const hits = keys.filter(k => (!st.cat || catOf(k) === st.cat) && terms.every(t => searchIndex.get(k).includes(t)));
      if (!st.cat) hits.sort((a, b) => catNames.indexOf(catOf(a)) - catNames.indexOf(catOf(b)));
      shown = hits.slice(0, MAX); active = Math.min(active, Math.max(0, shown.length - 1));
      count.textContent = `${hits.length === keys.length ? hits.length : `${hits.length} of ${keys.length}`} measures with data for ${$("#cmp-title")?.textContent || shownWhere()}${hits.length > MAX ? `, showing the first ${MAX}` : ""}`;
      const rows = [];
      shown.forEach((k, i) => {
        if (!st.cat && (i === 0 || catOf(shown[i - 1]) !== catOf(k))) rows.push(h("div", { class: "mpick-cat", role: "presentation" }, catOf(k)));
        rows.push(h("button", { type: "button", role: "option", tabindex: "-1", class: "mpick-opt" + (i === active ? " active" : ""), "aria-selected": String(k === st.m), "data-k": k,
          title: `${nameOf(k)}${plainName(k) ? ` (${plainName(k)})` : ""} · ${unitOf(k)} · ${one ? `sexes: ${badge(k)}` : `${badge(k)} country/role groups`}`, onclick: () => pick(k) },
          h("span", { class: "mpick-name" }, nameOf(k), plainName(k) ? h("small", { class: "mpick-plain" }, plainName(k)) : null), h("span", { class: "mpick-n" }, badge(k))));
      });
      list.replaceChildren(...(rows.length ? rows : [h("div", { class: "empty small", style: { padding: "10px" } }, keys.length ? "No measure matches. Try one word, or choose All categories." : `No measures with data for ${shownWhere()} with the current filters.`)]));
    };
    const move = d => {
      if (!shown.length) return;
      active = (active + d + shown.length) % shown.length;
      list.querySelectorAll(".mpick-opt").forEach((b, i) => b.classList.toggle("active", i === active));
      list.querySelectorAll(".mpick-opt")[active]?.scrollIntoView({ block: "nearest" });
    };
    input.addEventListener("input", () => { measureQuery = input.value; active = 0; refresh(); });
    input.addEventListener("keydown", e => {
      if (e.key === "ArrowDown") { e.preventDefault(); move(1); }
      else if (e.key === "ArrowUp") { e.preventDefault(); move(-1); }
      else if (e.key === "Enter" && shown[active]) { e.preventDefault(); pick(shown[active]); }
    });
    catSel.addEventListener("change", () => { st.cat = catSel.value; active = 0; save(); refresh(); });
    refresh();
    return h("div", { class: "field mpick" }, h("label", {}, "3. Measure"),
      h("div", { class: "mpick-sel" }, h("b", {}, nameOf(st.m)), h("span", { class: "small muted" }, ` ${catOf(st.m)} · ${unitOf(st.m)}${M[st.m] ? "" : " · as published"}`),
        aboutOf(st.m).length ? h("div", { class: "mpick-about" }, aboutOf(st.m).join(" · ")) : null,
        avail.has(st.m) ? null : h("div", { class: "small", style: { color: "var(--warn)" } }, `No data for ${shownWhere()}${measureHere(st.m) ? " with the current filters" : ""}. Pick another measure.`)),
      catSel, input, count, list,
      h("span", { class: "small muted" }, `Type any words of the name or everyday words (shoulder height, armpit, seat depth). ${one ? "The letters show which sexes have data." : "The number is how many country/role groups have the measure."}`));
  }

  let moreOpen = false, typeTimer = 0, keyed = false;
  // Country and role are selects: typing letters (or pressing arrows) fires change on every key, and rebuilding the sidebar at
  // once would restart the browser's type-ahead (a one-second window). After a key, wait that long after the last one; a mouse pick renders at once.
  const typeAhead = () => { clearTimeout(typeTimer); typeTimer = 0; if (!keyed) { render(); return; } typeTimer = setTimeout(() => { typeTimer = 0; render(); }, 1000); };
  const typeKeys = { onkeydown: () => { keyed = true; if (typeTimer) { clearTimeout(typeTimer); typeTimer = setTimeout(() => { typeTimer = 0; render(); }, 1000); } }, onpointerdown: () => { keyed = false; } };
  const seg = (labelText, items, value, onPick, wrap = true) => h("div", { class: "field" }, h("span", { class: "field-label" }, labelText),
    h("div", { class: "seg" + (wrap ? " wrap" : ""), role: "group", "aria-label": labelText.replace(/^\d+\. /, "") },
      items.map(([v, t]) => h("button", { type: "button", "aria-pressed": String(value === v), onclick: () => onPick(v) }, t))));

  function surveyField() {
    const list = surveysOf(st.country, st.role);
    if (list.length < 2) return list.length ? h("p", { class: "small muted", style: { margin: "-4px 0 10px" } }, `Survey: ${surveyName(list[0])}`) : "";
    return h("div", { class: "field" }, h("label", { for: "cmp-survey" }, "Survey"),
      h("select", { class: "input", id: "cmp-survey", onchange: e => { st.survey = e.target.value; render(); } },
        h("option", { value: "" }, (n => n === 1 ? "The 1 survey in the combined values" : `All ${n} surveys combined`)(list.filter(inCombined).length)),
        list.map(x => h("option", { value: x.survey_group, selected: x.survey_group === st.survey },
          `${x.year ?? "year not given"} · ${x.population}${surveyN(x) ? ` (n ${surveyN(x)})` : ""}${inCombined(x) ? "" : " · not in the combined values"}`))),
      st.survey ? null : h("span", { class: "small muted" }, "Combined values pool surveys from different years. Pick one survey to use it on its own."));
  }

  function renderFilters() {
    const f = $("#cmp-filters");
    const roleMap = st.country ? rolesOf.get(st.country) || new Map() : allRoles;
    const okMeasures = role => new Set(roll.filter(r => (!st.country || r.country === st.country) && r.service_role === role && relOK(r) && (st.sub === "design" || r.n_total >= st.minN)).map(r => r.measure_key)).size;
    const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
    const design = st.sub === "design";
    f.replaceChildren(...[
      h("div", { class: "field" }, h("label", { for: "cmp-country" }, "1. Country"),
        h("select", { class: "input", id: "cmp-country", ...typeKeys, onchange: e => { st.country = e.target.value; st.survey = ""; if (st.role && !(st.country ? rolesOf.get(st.country) : allRoles).has(st.role)) st.role = ""; if (!design) st.only = !!(st.country || st.role); typeAhead(); } },
          h("option", { value: "" }, `All countries (${countries.length})`),
          countries.map(c => h("option", { value: c, selected: c === st.country }, `${c} (${plural(rolesOf.get(c).size, "role")})`)))),
      h("div", { class: "field" }, h("label", { for: "cmp-role" }, "2. Role"),
        h("select", { class: "input", id: "cmp-role", ...typeKeys, onchange: e => { st.role = e.target.value; st.survey = ""; if (!design) st.only = !!(st.country || st.role); typeAhead(); } },
          h("option", { value: "" }, design && st.country ? "Choose a role…" : "All roles"),
          [...roleMap].map(([r]) => [r, okMeasures(r)]).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
            .map(([r, n]) => h("option", { value: r, selected: r === st.role }, `${r} (${plural(n, "measure")}${n ? "" : " with the current filters"})`)))),
      design && st.country && st.role ? surveyField() : null,
      measurePicker(),
      design ? seg("4. Percentile", PCTS, st.pct, v => { st.pct = v; render(); }, false) : null,
      seg(design ? "5. Sex" : "4. Sex", [["M", "Men"], ["F", "Women"], ["both", "Mixed / not stated"], ["MF", "Men and women"]], st.sex, v => { st.sex = v; render(); }),
      h("div", { class: "field" }, h("label", { for: "cmp-rel" }, "Reliability"),
        h("select", { class: "input", id: "cmp-rel", onchange: e => { st.rel = e.target.value; render(); } },
          [["high", "High only"], ["medium", "High and medium"], ["all", "All, including low"]].map(([v, t]) => h("option", { value: v, selected: v === st.rel }, t))),
        h("details", { class: "small muted" }, h("summary", {}, "What the levels mean"),
          h("p", { style: { margin: "4px 0" } }, h("b", {}, "High: "), "every source is raw data, a checked digital table or an official defence document; the percentiles are reported by the source; 100 people or more."),
          h("p", { style: { margin: "4px 0" } }, h("b", {}, "Medium: "), "OCR of a published paper, percentiles estimated from the mean and SD (marked ≈), or 30 to 99 people."),
          h("p", { style: { margin: "4px 0" } }, h("b", {}, "Low: "), "values read from a web article without the consistency checks, fewer than 30 people, or no percentiles and no SD. Check the source before using them."))),
      design ? null : h("details", { class: "facet", open: moreOpen, ontoggle: e => { moreOpen = e.target.open; } }, h("summary", {}, "More filters"),
        h("div", { class: "facet-body" },
          h("div", { class: "field" }, h("label", { for: "cmp-minn" }, "Minimum people per group"),
            h("input", { class: "input", id: "cmp-minn", type: "number", min: 0, step: 50, value: st.minN, oninput: e => { st.minN = +e.target.value || 0; clearTimeout(typeTimer); typeTimer = setTimeout(() => { typeTimer = 0; render(); }, 700); } })),
          h("label", { class: "check" }, h("input", { type: "checkbox", checked: st.civilians, onchange: e => { st.civilians = e.target.checked; render(); } }),
            h("span", { class: "lbl" }, "Include civilian reference samples"), h("span", { class: "n" }, "every population only")))),
      h("p", { class: "small muted" }, "Values for one country and role combine its surveys, weighted by sample size. Surveys span the 1940s to the 2020s; use ", h("i", {}, "Every population"), " to see each survey on its own."),
    ].filter(Boolean));
  }

  const passRoll = r => inScope(r) && r.n_total >= st.minN && relOK(r);
  const sexes = () => (st.sex === "MF" ? ["M", "F"] : [st.sex]);

  // Mannequin card: the selected measure on a male / female body, with the n-weighted mean of the groups currently shown.
  function bodyCard(rows) {
    const figures = sexes().map(sx => {
      const rs = rows.filter(r => r.sex === sx && r.mean != null), w = r => r.n_total ?? r.n ?? 0, people = rs.reduce((a, r) => a + w(r), 0);
      const mean = !rs.length ? null : people ? rs.reduce((a, r) => a + r.mean * w(r), 0) / people : rs.reduce((a, r) => a + r.mean, 0) / rs.length;
      return { sex: sx, label: SEX_LABEL[sx], color: SEX_COLOR[sx], mean, people, groups: rs.length, pct: mixPercentiles(rs) };
    });
    if (!st.body) return null;
    return h("div", { class: "cmp-top-card" }, bodyMap({ key: st.m, label: label(st.m), unit: unitOf(st.m), figures, zoom: st.zoom, onZoom: () => { st.zoom = !st.zoom; render(false); } }));
  }
  const topClass = () => "cmp-top" + (!st.body ? " solo" : sexes().length > 1 ? " two" : "");

  function sortRows(rows) {
    const [k, d] = st.sort.split("-"), dir = d === "asc" ? 1 : -1;
    const get = { mean: r => r.mean, n: r => r.n_total, name: r => r.label, sd: r => r.sd, year: r => r.year_max }[k];
    return [...rows].sort((a, b) => (typeof get(a) === "string" ? get(a).localeCompare(get(b)) * dir : (get(a) - get(b)) * dir) || a.label.localeCompare(b.label));
  }

  const sortSelect = () => h("select", { class: "input", style: { width: "auto" }, "aria-label": "Sort", onchange: e => { st.sort = e.target.value; render(false); } },
    [["mean-desc", "Sort: highest mean first"], ["mean-asc", "Lowest mean first"], ["n-desc", "Largest sample first"], ["year-desc", "Newest survey first"], ["name-asc", "Name A–Z"]]
      .map(([v, t]) => h("option", { value: v, selected: v === st.sort }, t)));

  const rangeSelect = () => h("select", { class: "input", style: { width: "auto" }, "aria-label": "Range shown", onchange: e => { st.range = e.target.value; render(false); } },
    [["pct", "Range: 5th–95th percentile"], ["sd", "Range: ± 1 SD"]].map(([v, t]) => h("option", { value: v, selected: v === st.range }, t)));

  // Reliability tag: "High" / "Medium" / "Low" with the reasons in the tooltip.
  const relTag = (grade, note) => {
    const k = Object.keys(REL).find(x => REL[x] === grade || x === grade);
    const text = `${REL[k]} reliability${note ? `: ${note}` : ""}`;
    return k ? h("span", { class: `tag ${REL_TAG[k]}`, title: text, "aria-label": text }, REL[k]) : "—";
  };
  const clearScope = () => !st.country && !st.role ? null : h("button", { class: "btn small", id: "cmp-only", type: "button", "aria-pressed": String(st.only), onclick: () => { st.only = !st.only; render(); } },
    st.only ? `Showing ${where()} only · show all` : `Show only ${where()}`);
  // How many rows the reliability filter took out of a view, for the count line.
  const relNote = (n, what = "") => n ? h("small", { title: "Change the Reliability filter in the sidebar to see them" }, ` · ${n}${what ? ` ${what}` : ""} hidden by the reliability filter`) : "";

  const yearsText = r => r.year_min == null ? "—" : r.year_min === r.year_max ? String(r.year_min) : `${r.year_min}–${r.year_max}`;

  function rankingView() {
    const base = roll.filter(r => r.measure_key === st.m && sexes().includes(r.sex) && inScope(r) && r.n_total >= st.minN);
    const rows = sortRows(base.filter(relOK).map(r => ({
      ...r, label: `${r.country} · ${r.service_role}${st.sex === "MF" ? ` (${r.sex})` : ""}`, color: SEX_COLOR[r.sex], n: r.n_total,
      extra: [["surveys", r.n_surveys], ["years", yearsText(r)]],
    })));
    const dec = unitOf(st.m) === "ratio" ? 2 : 1;
    const groupOf = new Map(rows.map(r => [`${r.country}|${r.service_role}|${SEX_LABEL[r.sex]}`, r]));
    lastExport = () => toCSV(["country", "role", "sex", "measure", "unit", "people", "mean", "sd", "p5", "p50", "p95", "percentile_basis", "reliability", "reliability_note", "official_documents", "official_share", "surveys", "mean_range_low", "mean_range_high", "first_year_min", "first_year_max", "sources"],
      rows.map(r => [r.country, r.service_role, r.sex, label(st.m), unitOf(st.m), r.n_total, r.mean, r.sd, r.p5, r.p50, r.p95, r.pct_basis, r.reliability, r.reliability_note, r.official_docs, r.official_share, r.n_surveys, r.mean_min, r.mean_max, r.year_min, r.year_max, r.sources]));
    $("#cmp-count").replaceChildren(`${rows.length} group${rows.length === 1 ? "" : "s"} `, h("small", {}, `${label(st.m)} · ${sexes().map(s => SEX_LABEL[s]).join(" & ")}`), relNote(base.length - rows.length));
    const shown = st.all ? rows : rows.slice(0, 40);
    const legend = st.sex === "MF" ? h("div", { class: "legend" }, ["M", "F"].map(s => h("span", { class: "key" }, h("span", { class: "swatch-dot", style: { background: `var(${SEX_COLOR[s]})` } }), SEX_LABEL[s]))) : "";
    const table = dataTable({
      columns: ["Country", "Role", "Sex", "People", "Mean", "SD", "P5", "P50", "P95", "Reliability", "Official documents", "Surveys", "First year", "Sources"], numeric: new Set(["People", "Mean", "SD", "P5", "P50", "P95", "Surveys"]), pageSize: 50,
      rows: rows.map(r => [r.country, r.service_role, SEX_LABEL[r.sex], r.n_total, r.mean, r.sd || null, r.p5, r.p50, r.p95, `${REL_RANK[r.reliability]}|${r.reliability}|${r.reliability_note ?? ""}`, r.official_docs ? r.official_docs + (r.official_share < 1 ? ` (${Math.round(r.official_share * 100)}%)` : "") : null, r.n_surveys, yearsText(r), r.sources]),
      wrap: new Set(["Sources"]),
      cellRender: (c, v, row) => {
        if (c === "People" || c === "Surveys") return fmtInt(v);
        if (c === "Mean" || c === "SD") return fmtFixed(v, dec);
        if (c === "P5" || c === "P50" || c === "P95") {
          if (v == null) return "—";
          const est = isApprox(groupOf.get(`${row[0]}|${row[1]}|${row[2]}`), c.toLowerCase());
          return est ? h("span", { title: "Estimated: not reported by every source, so taken from mean and SD (normal approximation) where missing" }, `≈\u00a0${fmtFixed(v, dec)}`) : fmtFixed(v, dec);
        }
        if (c === "Official documents") return v ? h("span", { title: "Official defence or standards document(s) the survey data come from. A percentage means only that share of the people comes from them; the rest comes from other sources." }, v) : "—";
        if (c === "Reliability") { const [, g, n] = v.split("|"); return h("span", {}, relTag(g, n), n ? h("div", { class: "small muted" }, n) : null); }
        return c === "Sources" ? sourceLinks(String(v)) : (v ?? "—");
      } });
    return h("div", {},
      h("div", { class: "toolbar" }, sortSelect(), rangeSelect(), clearScope(),
        h("span", { class: "muted small" }, `${st.range === "sd" ? "Dot = mean, line = ± 1 SD." : "Dot = mean, tick = median (P50), line = 5th to 95th percentile."} ${rows.length > 40 && !st.all ? "Showing the first 40." : ""}`),
        rows.length > 40 ? h("button", { class: "btn small", type: "button", onclick: () => { st.all = !st.all; render(false); } }, st.all ? "Show top 40" : `Show all ${rows.length}`) : null),
      h("div", { class: topClass() }, bodyCard(rows), h("div", { style: { minWidth: 0 } }, legend, dotplot(shown, { unit: unitOf(st.m), measure: label(st.m), range: st.range, dec: unitOf(st.m) === "ratio" ? 2 : 1 }))),
      h("h3", { style: { fontSize: ".95rem", margin: "16px 0 6px" } }, "Table"),
      h("p", { class: "small muted", style: { margin: "0 0 6px" } }, "P5, P50 and P95 are the 5th, 50th (median) and 95th percentiles. A group made of several surveys combines them as a mixture weighted by sample size. ≈ marks values that are not reported by every source and were estimated from the mean and SD (normal approximation)."),
      table);
  }

  function sourceLinks(text) {
    const box = h("span", {});
    text.split("; ").forEach((sid, i) => {
      const p = papers.find(x => x.survey_id === sid && x.open_copy_url) || paperBySource[sid];
      if (i) box.append("; ");
      box.append(p ? h("a", { href: p.open_copy_url, target: "_blank", rel: "noopener", title: p.title }, sid) : sid);
    });
    return box;
  }

  function matrixView() {
    const sex = st.sex === "MF" ? "M" : st.sex;
    const keys = MATRIX_MEASURES.filter(k => cover[k]);
    const data = new Map();
    for (const r of roll) {
      if (r.sex !== sex || !keys.includes(r.measure_key) || !passRoll(r)) continue;
      const id = `${r.country}|${r.service_role}`;
      if (!data.has(id)) data.set(id, { country: r.country, role: r.service_role, n: 0, vals: {} });
      const d = data.get(id); d.vals[r.measure_key] = r; d.n = Math.max(d.n, r.n_total);
    }
    const rows = [...data.values()].filter(d => Object.keys(d.vals).length >= 2).sort((a, b) => a.country.localeCompare(b.country) || a.role.localeCompare(b.role));
    const col = {};
    for (const k of keys) { const v = rows.map(r => r.vals[k]?.mean).filter(x => x != null).sort((a, b) => a - b); col[k] = v; }
    const rank = (k, v) => { const a = col[k]; if (a.length < 2) return .5; let i = 0; while (i < a.length && a[i] < v) i++; return i / (a.length - 1); };
    lastExport = () => toCSV(["country", "role", "sex", ...keys.map(k => `${label(k)} (${unitOf(k)})`)], rows.map(r => [r.country, r.role, sex, ...keys.map(k => r.vals[k]?.mean ?? "")]));
    $("#cmp-count").replaceChildren(`${rows.length} group${rows.length === 1 ? "" : "s"} `, h("small", {}, `${SEX_LABEL[sex]} · ${keys.length} measures`),
      relNote(roll.filter(r => r.sex === sex && keys.includes(r.measure_key) && inScope(r) && r.n_total >= st.minN && !relOK(r)).length, "values"));
    const shade = t => `color-mix(in srgb, var(--accent) ${Math.round(8 + t * 42)}%, var(--surface))`;
    return h("div", {},
      h("div", { class: "toolbar" }, clearScope(), h("span", { class: "muted small" }, "Mean of each group. Shading is each column's rank from lowest (light) to highest (dark). Women: use the sex switch on the left.")),
      rows.length ? h("div", { class: "table-wrap" }, h("table", { class: "data" },
        h("thead", {}, h("tr", {}, h("th", {}, "Country"), h("th", {}, "Role"), h("th", { class: "num" }, "People"), keys.map(k => h("th", { class: "num" }, label(k), h("div", { class: "small muted", style: { fontWeight: 400 } }, unitOf(k)))))),
        h("tbody", {}, rows.map(r => h("tr", {}, h("td", {}, r.country), h("td", {}, r.role), h("td", { class: "num" }, fmtInt(r.n)),
          keys.map(k => { const v = r.vals[k]; return h("td", { class: "num", style: v ? { background: shade(rank(k, v.mean)) } : {}, title: v ? `${v.n_surveys} survey(s), n=${fmtInt(v.n_total)}${v.p5 != null ? `; P5 ${fmtNum(v.p5, 1)}, P50 ${fmtNum(v.p50, 1)}, P95 ${fmtNum(v.p95, 1)}` : ""}` : "not available" }, v ? fmtNum(v.mean, 1) : "—"); }))))))
        : h("div", { class: "empty" }, "No groups with two or more of these measures for this selection."));
  }

  async function detailView() {
    const civ = st.civilians ? "" : "AND population_type != 'civilian'";
    const sexClause = st.sex === "MF" ? "AND sex IN ('M','F')" : `AND sex = '${st.sex}'`;
    const data = await objects(`SELECT * FROM aggregates WHERE measure_key = ? AND is_primary = 1 ${sexClause} ${civ} ORDER BY country, service_role, year_start`, [st.m]);
    const base = data.filter(r => inScope(r) && (r.n || 0) >= st.minN), rows = base.filter(relOK);
    const dec = unitOf(st.m) === "ratio" ? 2 : 1;
    const officialInfo = new Map(rows.filter(r => r.official_doc).map(r => [r.official_doc, { body: r.official_body, basis: r.official_basis }]));
    const cols = ["Country", "Role", "Population", "Sex", "Year", "People", "Mean", "SD", "P5", "P50", "P95", "Source", "Official document", "Quality", "Reliability"];
    const qual = { computed: "Computed from raw data", A: "A: tables parsed and checked", B: "B: OCR, passed consistency checks", C: "C: read from a web article" };
    lastExport = () => toCSV(["country", "role", "population", "sex", "year", "people", "mean", "sd", "p5", "p50", "p95", "source_id", "source_file", "page", "official_document", "official_body", "official_basis", "quality", "reliability", "reliability_note", "notes"],
      rows.map(r => [r.country, r.service_role, r.population, r.sex, r.year_start, r.n, r.mean, r.sd, r.p5, r.p50, r.p95, r.source_id, r.source_file, r.page, r.official_doc, r.official_body, r.official_basis, r.origin, r.reliability, r.reliability_note, r.notes]));
    $("#cmp-count").replaceChildren(`${fmtInt(rows.length)} population${rows.length === 1 ? "" : "s"} `, h("small", {}, `${label(st.m)} · ${sexes().map(s => SEX_LABEL[s]).join(" & ")}`), relNote(base.length - rows.length));
    return h("div", {},
      h("div", { class: "toolbar" }, clearScope()),
      h("div", { class: topClass() }, bodyCard(rows),
        h("p", { class: "small muted", style: { marginTop: 0 } }, "One row per population in each source. Where a survey appears in several sources, the best one is shown (computed from raw data, then checked tables, then OCR). Source links open the paper; the page number is where the table is. The body map shows the n-weighted mean of the populations listed.")),
      dataTable({ columns: cols, numeric: new Set(["Year", "People", "Mean", "SD", "P5", "P50", "P95"]), pageSize: 50, wrap: new Set(["Population"]),
        rows: rows.map(r => [r.country, r.service_role, r.population, SEX_LABEL[r.sex], r.year_start, r.n, r.mean, r.sd, r.p5, r.p50, r.p95, [r.source_id, r.source_file, r.page], r.official_doc || null, r.origin, `${REL_RANK[r.reliability]}|${r.reliability}|${r.reliability_note ?? ""}`]),
        cellRender: (c, v) => {
          if (c === "Year") return v ?? "—";
          if (c === "People") return v == null ? "—" : fmtInt(v);
          if (["Mean", "SD", "P5", "P50", "P95"].includes(c)) return fmtFixed(v, dec);
          if (c === "Source") {
            const [sid, file, page] = v, p = paperByFile[file];
            const href = p ? `${p.open_copy_url}${page ? `#page=${page}` : ""}` : /^https?:/.test(file) ? file : file.startsWith("data/") ? file : null;
            return href ? h("a", { href, target: file.startsWith("data/") ? null : "_blank", rel: "noopener" }, page ? `${sid}, p. ${page}` : sid) : sid;
          }
          if (c === "Official document") { const o = officialInfo.get(v); return v ? h("span", { title: o ? `${o.body}. ${o.basis === "survey microdata" ? "Computed from this survey's public individual-level data" : "Values read from the document's tables"}.` : "" }, v) : "—"; }
          if (c === "Reliability") { const [, g, n] = v.split("|"); return h("span", {}, relTag(g, n), n ? h("div", { class: "small muted" }, n) : null); }
          if (c === "Quality") return h("span", { class: "tag " + (v === "computed" || v === "A" ? "good" : v === "B" ? "warn" : ""), title: qual[v] }, v === "computed" ? "raw data" : v);
          return v ?? "—";
        } }));
  }

  // Design values: P5 / P50 / P95 of one country and role (one survey or all combined). Two body charts (one percentile for
  // men and women; the three percentiles of one sex) and a table with only the percentiles, ready to paste into slides.
  const fmtD = (v, unit) => v == null ? "—" : unit === "mm" ? fmtInt(Math.round(v)) : fmtFixed(v, unit === "ratio" ? 2 : 1);
  // Half-width of a confidence interval: never rounded down to zero.
  const fmtHW = (v, unit) => unit === "mm" && v >= 1 ? fmtInt(Math.round(v)) : v >= 0.1 ? fmtFixed(v, 1) : v >= 0.01 ? fmtFixed(v, 2) : "< 0.01";
  const slug = t => String(t).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  let lastExportName = "country-role-aggregates.csv";

  function chooser(text, items, onPick, note) {
    return h("div", { class: "cmp-choose" }, h("p", {}, text),
      h("div", { class: "cmp-choose-list" }, items.map(([v, sub]) => h("button", { class: "btn", type: "button", onclick: () => onPick(v) },
        h("b", {}, v), h("span", { class: "small muted" }, sub)))),
      note ? h("p", { class: "small muted" }, note) : null);
  }

  function designView() {
    lastExport = null;
    $("#cmp-count").replaceChildren();
    const okRow = relOK;
    if (!st.country) {
      const rank = countries.map(c => [c, roll.filter(r => r.country === c && okRow(r)).length]).filter(([, n]) => n).sort((a, b) => b[1] - a[1]);
      return chooser("Choose a country in the sidebar, or here:", rank.map(([c, n]) => [c, `${fmtInt(n)} values`]), c => { st.country = c; st.role = ""; render(); });
    }
    if (!st.role) {
      const rs = [...(rolesOf.get(st.country) || [])].map(([role]) => {
        const g = roll.filter(r => r.country === st.country && r.service_role === role);
        return [role, g.filter(okRow).length, g.length ? Math.round(100 * g.filter(r => r.reliability === "high").length / g.length) : 0];
      }).sort((a, b) => b[1] - a[1]);
      const ok = rs.filter(([, n]) => n), off = rs.length - ok.length, offNames = rs.filter(([, n]) => !n).map(([r]) => r).join(", ");
      if (!ok.length) return h("div", { class: "notice" }, `No role in ${st.country} has data at this reliability level (${offNames}). Choose a wider level under Reliability.`);
      return chooser(`Choose the role (survey population) for ${st.country}:`, ok.map(([role, n, hi]) => [role, `${fmtInt(n)} values · ${hi}% high reliability`]),
        role => { st.role = role; render(); },
        off ? `${off} more role${off === 1 ? " has" : "s have"} only data below the reliability filter (${offNames}).` : null);
    }
    // One row per measure and sex. When a survey prints a measure twice (or the roll-up has more than one row), keep the row
    // that passes the filters, then the better grade, then printed percentiles, then the larger sample.
    const better = (a, b) => (okRow(a) - okRow(b)) || (REL_RANK[b.reliability] - REL_RANK[a.reliability])
      || ((a.pct_basis === "reported") - (b.pct_basis === "reported")) || ((a.n_total ?? 0) - (b.n_total ?? 0));
    const grp = new Map();
    for (const r of surveyData || roll.filter(r => r.country === st.country && r.service_role === st.role)) {
      const k = `${r.measure_key}|${r.sex}`, o = grp.get(k);
      if (!o || better(r, o) > 0) grp.set(k, r);
    }
    const get = (k, sx) => { const r = grp.get(`${k}|${sx}`); return r && okRow(r) ? r : null; };
    const dLabel = label;
    // Copied tables are read by people who may not know the landmark names: "Acromion height (shoulder height, standing)".
    const copyName = k => { const p = plainName(k); return dLabel(k) + (p ? ` (${p.charAt(0).toLowerCase()}${p.slice(1)})` : ""); };
    const published = k => ["M", "F", "both"].map(sx => grp.get(`${k}|${sx}`)?.measure_label).find(Boolean) || "";
    const unit = unitOf(st.m), name = dLabel(st.m), title = $("#cmp-title").textContent;
    const comb = surveysOf(st.country, st.role).filter(inCombined);
    const tSexes = st.sex === "MF" ? ["M", "F"] : [st.sex];
    const sexesHere = ["M", "F", "both"].filter(sx => [...grp.keys()].some(k => k.endsWith(`|${sx}`)));
    const sexPick = list => list.length ? h("span", { class: "cmp-sexpick" }, list.map(sx => h("button", { class: "btn small", type: "button", onclick: () => { st.sex = sx; render(); } }, `Show ${SEX_LABEL[sx].toLowerCase()}`))) : "";

    // What the selected measure rests on: people, reliability (with the reason in words), how precise P5 and P95 are, sources.
    const selRows = ["M", "F", "both"].map(sx => grp.get(`${st.m}|${sx}`)).filter(Boolean);
    const years = selRows.flatMap(r => [r.year_min, r.year_max]).filter(Boolean);
    const nSurveys = Math.max(0, ...selRows.map(r => r.n_surveys || 1));
    const precision = r => {
      if (!r.sd || !r.n_total || (!st.survey && (r.n_surveys || 1) > 1)) return null;
      const est = isApprox(r, "p95") || isApprox(r, "p5");
      return h("span", { class: "small", title: `95% confidence half-width of P5 and P95 from the sample size alone (normal approximation${est ? ", percentiles estimated from mean and SD" : ""}). Measurement error and differences between surveys are not included.` },
        `P5/P95 ±${fmtHW((est ? CI_ESTIMATED : CI_REPORTED) * r.sd / Math.sqrt(r.n_total), unit)} ${unit} (95% confidence)`);
    };
    const info = selRows.length ? h("div", { class: "cmp-design-info" },
      h("div", { class: "cmp-info-head" }, h("b", {}, name), ` · ${unit}`, plainName(st.m) ? h("span", { class: "cmp-plain" }, ` · ${plainName(st.m)}`) : null),
      whereOf(st.m) ? h("div", { class: "small" }, whereOf(st.m)) : null,
      ...selRows.map(r => h("div", { class: "cmp-relitem" }, h("span", {}, `${SEX_LABEL[r.sex]}: n ${r.n_total ? fmtInt(r.n_total) : "not given"}`), relTag(r.reliability, r.reliability_note),
        okRow(r) ? null : h("span", { class: "small muted" }, "(hidden by the filters)"),
        r.reliability_note ? h("span", { class: "small muted" }, r.reliability_note) : null, precision(r))),
      h("div", { class: "small muted" }, `Sources: ${[...new Set(selRows.flatMap(r => r.sources.split("; ")))].join("; ")}${years.length ? ` · measured ${Math.min(...years)}${Math.max(...years) !== Math.min(...years) ? `–${Math.max(...years)}` : ""}` : ""}`,
        !st.survey && (nSurveys > 1 || comb.length > nSurveys) ? ` · ${nSurveys > 1 ? `combines ${nSurveys}` : "rests on 1"} of the ${comb.length} surveys; choose one under Survey to use it on its own` : ""),
      h("details", { class: "small muted" }, h("summary", {}, "What High, Medium and Low mean"),
        h("p", { style: { margin: "4px 0" } }, h("b", {}, "High: "), "every source is raw data, a checked digital table or an official defence document; the percentiles are printed by the source; 100 people or more."),
        h("p", { style: { margin: "4px 0" } }, h("b", {}, "Medium: "), "OCR of a published paper, percentiles estimated from the mean and SD (marked ≈), or 30 to 99 people."),
        h("p", { style: { margin: "4px 0" } }, h("b", {}, "Low: "), "values read from a web article without the consistency checks, fewer than 30 people, or no percentiles and no SD. Not used for design values unless you choose All under Reliability.")))
      : h("div", { class: "notice" }, `No data for ${label(st.m)} in ${title}. Pick another measure in the sidebar.`);

    // Body charts: one scale for every figure on the page, and only for whole-body or limb lengths.
    const fig = (id, sx, head, r, p) => ({ id, sex: sx, head, color: SEX_COLOR[sx], value: r ? r[p] : null, approx: r ? isApprox(r, p) : false,
      sub: r ? (r[p] == null ? "Mean only, no SD or percentiles" : `${PCT_LABEL[p]}${r.n_total ? ` · n ${fmtInt(r.n_total)}` : ""}`) : grp.get(`${st.m}|${sx}`) ? "Hidden by the reliability filter" : "No data" });
    const aSexes = ["M", "F"].some(sx => get(st.m, sx)) || !get(st.m, "both") && ["M", "F"].some(sx => grp.get(`${st.m}|${sx}`)) ? ["M", "F"] : ["both"];
    const cardSexes = st.sex === "MF" ? ["M", "F"] : [st.sex];
    const figsA = aSexes.map(sx => fig(`a${sx}`, sx, SEX_LABEL[sx], get(st.m, sx), st.pct));
    const figsB = cardSexes.map(sx => PCTS.map(([p, l]) => fig(`b${sx}${p}`, sx, `${l} ${SEX_LABEL[sx].toLowerCase()}`, get(st.m, sx), p)));
    const allVals = [...figsA, ...figsB.flat()].map(f => f.value).filter(v => v != null && v > 0);
    const scale = SCALE_CATS.includes(catOf(st.m)) && !NOT_LENGTH.test(st.m.replace(/^other:/, "")) && unit === "mm" && allVals.length > 1 ? { max: Math.max(...allVals), min: Math.min(...allVals) } : null;
    const onZoom = () => { st.dzoom = !st.dzoom; render(false); };
    const card = (title2, figures, flex) => h("div", { style: { flex, minWidth: 0 } }, valueCard({ key: st.m, label: name, unit, zoom: st.dzoom, onZoom, title: title2, figures, scale }));
    const cards = !st.body || !selRows.length ? null : h("div", { class: "cmp-design-cards" },
      card(`${PCT_LABEL[st.pct]} · ${aSexes.map(sx => SEX_LABEL[sx].toLowerCase()).join(" and ").replace(/^./, c => c.toUpperCase())}`, figsA, `${aSexes.length} 1 ${aSexes.length * 150}px`),
      ...cardSexes.map((sx, i) => grp.get(`${st.m}|${sx}`)
        ? card(`${SEX_LABEL[sx]} · P5, P50 and P95`, figsB[i], "3 1 420px")
        : h("div", { class: "mq-card cmp-nodata", style: { flex: "3 1 420px" } }, h("b", {}, `${SEX_LABEL[sx]} · P5, P50 and P95`),
          h("p", { class: "small muted" }, `No ${SEX_LABEL[sx].toLowerCase()} data for ${name} in ${title}.`),
          sexPick(["M", "F", "both"].filter(x => grp.has(`${st.m}|${x}`) && !tSexes.includes(x))))));

    // Table: measure, unit and the percentiles only.
    const cat = catOf(st.m);
    const scopeKeys = st.scope === "measure" ? [st.m] : st.scope === "category" ? measureKeys.filter(k => catOf(k) === cat)
      : [...measureKeys].sort((a, b) => catNames.indexOf(catOf(a)) - catNames.indexOf(catOf(b)));
    const has = k => tSexes.some(sx => grp.has(`${k}|${sx}`));
    const rows = scopeKeys.filter(k => tSexes.some(sx => get(k, sx)));
    const hidden = scopeKeys.filter(k => has(k) && !rows.includes(k)).length;
    const hiddenCells = rows.flatMap(k => tSexes.filter(sx => grp.has(`${k}|${sx}`) && !get(k, sx)));
    const catTotal = measureKeys.filter(k => catOf(k) === cat && has(k)).length, allTotal = measureKeys.filter(has).length;
    const cellText = (r, p, k) => r && r[p] != null ? `${isApprox(r, p) ? "≈ " : ""}${fmtD(r[p], unitOf(k))}` : "—";
    const anyApprox = rows.some(k => tSexes.some(sx => { const r = get(k, sx); return r && PCTS.some(([p]) => r[p] != null && isApprox(r, p)); }));
    // † / ‡ after the name when a row is medium / low reliability in either sex shown.
    const gradeOf = k => { const g = tSexes.map(sx => get(k, sx)?.reliability).filter(Boolean); return g.includes("low") ? "low" : g.includes("medium") ? "medium" : "high"; };
    const gradeMark = k => ({ high: "", medium: " †", low: " ‡" }[gradeOf(k)]);
    const anyMed = rows.some(k => gradeOf(k) === "medium"), anyLow = rows.some(k => gradeOf(k) === "low");
    const copyCell = (k, sx, p) => !get(k, sx) && grp.has(`${k}|${sx}`) ? "hidden" : cellText(get(k, sx), p, k);
    const head2 = tSexes.flatMap(sx => PCTS.map(([p, l]) => [sx, p, l]));
    const groupRows = st.scope === "all";
    const table = h("table", { class: "data dtable" },
      h("thead", {},
        h("tr", {}, h("th", { rowspan: 2 }, "Measure"), h("th", { rowspan: 2 }, "Unit"), tSexes.map(sx => h("th", { colspan: 3, class: "num grp" }, SEX_LABEL[sx]))),
        h("tr", {}, head2.map(([, p, l]) => h("th", { class: "num" + (p === st.pct ? " sel" : "") }, l)))),
      h("tbody", {}, rows.flatMap((k, i) => [
        groupRows && (i === 0 || catOf(rows[i - 1]) !== catOf(k)) ? h("tr", { class: "cat" }, h("td", { colspan: 2 + head2.length }, catOf(k))) : null,
        h("tr", { class: k === st.m ? "cur" : "" },
          h("td", {}, h("button", { type: "button", class: "linklike", title: published(k) && published(k) !== dLabel(k) ? `Show on the body charts. Printed in the source as: ${published(k)}` : "Show this measure on the body charts", onclick: () => { st.m = k; render(); } }, dLabel(k)),
            gradeMark(k) ? h("span", { class: "muted", title: gradeOf(k) === "low" ? "Low reliability" : "Medium reliability" }, gradeMark(k)) : null,
            plainName(k) ? h("small", { class: "cmp-plain-row" }, plainName(k)) : null),
          h("td", {}, unitOf(k)),
          head2.map(([sx, p]) => {
            const r = get(k, sx);
            return h("td", { class: "num" + (p === st.pct ? " sel" : "") }, r || !grp.has(`${k}|${sx}`) ? cellText(r, p, k)
              : h("span", { class: "muted", title: `${SEX_LABEL[sx]}: ${REL[grp.get(`${k}|${sx}`).reliability]} reliability, hidden by the filter` }, "hidden"));
          }))]).filter(Boolean)));

    // Clipboard copy: a plain table with the population as a title row and the ≈ note when needed (HTML for slides and
    // documents, tab-separated text for spreadsheets).
    const esc = t => String(t).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
    const css = "border:1px solid #808080;padding:3pt 6pt;font-family:Arial,sans-serif;font-size:11pt";
    const th = (t, extra = "", align = "left") => `<th style="${css};text-align:${align}"${extra}>${esc(t)}</th>`;
    const td = (t, right) => `<td style="${css};text-align:${right ? "right" : "left"}">${esc(t)}</td>`;
    const capText = `${title} · ${tSexes.map(sx => SEX_LABEL[sx].toLowerCase()).join(" and ")}`;
    const foots = [anyApprox && "≈ estimated from the mean and SD (normal approximation)",
      anyMed && "† medium reliability: OCR of a published paper, estimated percentiles or 30 to 99 people",
      anyLow && "‡ low reliability: check the source before using", hiddenCells.length && "hidden: below the reliability filter"].filter(Boolean);
    const width = 2 + head2.length;
    const copyHTML = () => `<table style="border-collapse:collapse"><thead><tr>${th(capText, ` colspan="${width}"`)}</tr>`
      + `<tr>${th("Measure", ' rowspan="2"')}${th("Unit", ' rowspan="2"')}${tSexes.map(sx => th(SEX_LABEL[sx], ' colspan="3"', "center")).join("")}</tr>`
      + `<tr>${head2.map(([, , l]) => th(l, "", "right")).join("")}</tr></thead><tbody>`
      + rows.map(k => `<tr>${td(copyName(k) + gradeMark(k))}${td(unitOf(k))}${head2.map(([sx, p]) => td(copyCell(k, sx, p), true)).join("")}</tr>`).join("")
      + foots.map(f => `<tr><td colspan="${width}" style="${css};font-size:9pt">${esc(f)}</td></tr>`).join("") + "</tbody></table>";
    const copyText = () => [[capText], ["Measure", "Unit", ...head2.map(([sx, , l]) => `${SEX_LABEL[sx]} ${l}`)],
      ...rows.map(k => [copyName(k) + gradeMark(k), unitOf(k), ...head2.map(([sx, p]) => copyCell(k, sx, p))]), ...foots.map(f => [f])].map(r => r.join("\t")).join("\n");
    const copy = async () => {
      try {
        await navigator.clipboard.write([new ClipboardItem({ "text/html": new Blob([copyHTML()], { type: "text/html" }), "text/plain": new Blob([copyText()], { type: "text/plain" }) })]);
        toast("Table copied. Paste it into PowerPoint, Word or Excel.");
      } catch {
        try { await navigator.clipboard.writeText(copyText()); toast("Table copied as text"); } catch { toast("Select the table and copy it"); }
      }
    };
    const csvNum = (v, u) => v == null ? "" : u === "mm" ? Math.round(v) : +fmtFixed(v, u === "ratio" ? 2 : 1).replace(/,/g, "");
    lastExportName = `${slug(title)}-design-values.csv`;
    lastExport = !rows.length ? null : () => toCSV(["country", "role", "survey", "measure", "in_plain_words", "unit",
      ...tSexes.flatMap(sx => [...PCTS.map(([, l]) => `${SEX_LABEL[sx]} ${l}`), `${SEX_LABEL[sx]} estimated`, `${SEX_LABEL[sx]} reliability`, `${SEX_LABEL[sx]} reliability note`]), "sources"],
      rows.map(k => [st.country, st.role, title.split(" · ").slice(2).join(" · ") || "all surveys combined", dLabel(k), plainName(k), unitOf(k),
        ...tSexes.flatMap(sx => {
          const r = get(k, sx), raw = grp.get(`${k}|${sx}`);
          return [...PCTS.map(([p]) => csvNum(r?.[p], unitOf(k))), r ? r.pct_estimated ?? "" : "", raw ? `${REL[raw.reliability]}${r ? "" : " (hidden)"}` : "", raw?.reliability_note ?? ""];
        }),
        [...new Set(tSexes.map(sx => get(k, sx)).filter(Boolean).flatMap(r => r.sources.split("; ")))].join("; ")]));
    const sources = [...new Set(rows.flatMap(k => tSexes.map(sx => get(k, sx)).filter(Boolean).flatMap(r => r.sources.split("; "))))];
    $("#cmp-count").replaceChildren(`${rows.length} measure${rows.length === 1 ? "" : "s"} `, h("small", {}, tSexes.map(sx => SEX_LABEL[sx]).join(" & ")));

    // Why the table is empty: the sex has no data in this group, or the reliability filter hid everything.
    const sexWord = tSexes.map(sx => SEX_LABEL[sx].toLowerCase()).join(" or ");
    const others = ["M", "F", "both"].filter(sx => !tSexes.includes(sx) && scopeKeys.some(k => get(k, sx)));
    const othersHidden = ["M", "F", "both"].filter(sx => !tSexes.includes(sx) && scopeKeys.some(k => grp.has(`${k}|${sx}`)));
    const elsewhere = tSexes.some(sx => measureKeys.some(k => get(k, sx)));
    const scopeWord = st.scope === "measure" ? name : st.scope === "category" ? cat : "any measure";
    const empty = h("div", { class: "empty" }, !allTotal
      ? [`No ${sexWord} data in ${title}. `, sexPick(sexesHere.filter(sx => !tSexes.includes(sx) && measureKeys.some(k => get(k, sx))))]
      : hidden ? `${hidden === 1 ? "The only measure" : `All ${hidden} measures`} here ${hidden === 1 ? "is" : "are"} below the reliability filter. Choose a wider level under Reliability.`
      : others.length ? [`No ${sexWord} data for ${scopeWord} in ${title}; ${others.map(sx => SEX_LABEL[sx].toLowerCase()).join(" and ")} data exist. `, sexPick(others)]
      : `No ${sexWord} data for ${scopeWord} in ${title}${othersHidden.length ? `; ${othersHidden.map(sx => SEX_LABEL[sx].toLowerCase()).join(" and ")} data exist but are below the reliability filter` : ""}${elsewhere && st.scope !== "all" ? `; ${sexWord} data exist for other measures, choose All measures above` : ""}.`);
    const relWord = { high: "Only high-reliability data are listed", medium: "Only high- and medium-reliability data are listed", all: "All reliability levels are listed, including low" }[st.rel];
    const quick = h("div", { class: "toolbar cmp-quick" },
      seg("Percentile", PCTS, st.pct, v => { st.pct = v; render(); }, false),
      seg("Sex", [["M", "Men"], ["F", "Women"], ["both", "Mixed / not stated"], ["MF", "Men and women"]], st.sex, v => { st.sex = v; render(); }, false));
    return h("div", {},
      info, quick, cards,
      h("div", { class: "toolbar", style: { margin: "16px 0 8px" } },
        h("h3", { style: { fontSize: ".95rem", margin: 0 } }, "Design table"),
        h("div", { class: "seg", role: "group", "aria-label": "Rows" },
          [["measure", "This measure"], ["category", `${cat} (${catTotal})`], ["all", `All measures (${allTotal})`]].map(([v, t]) =>
            h("button", { type: "button", "aria-pressed": String(st.scope === v), onclick: () => { st.scope = v; render(false); } }, t))),
        h("div", { class: "grow" }),
        h("button", { class: "btn primary", type: "button", disabled: !rows.length, onclick: copy, title: "Copy the table to paste into slides or a document" }, "Copy table")),
      rows.length ? h("div", { class: "table-wrap" }, table) : empty,
      h("p", { class: "small muted", style: { margin: "8px 0 0" } },
        `P5, P50 and P95 are the 5th, 50th (median) and 95th percentiles. ≈ marks values estimated from the mean and SD (normal approximation). ${relWord}`,
        hidden ? `; ${hidden} measure${hidden === 1 ? " is" : "s are"} hidden` : "",
        hiddenCells.length ? `; in ${hiddenCells.length} listed row${hiddenCells.length === 1 ? "" : "s"} one sex is hidden ("hidden")` : "", ". ",
        anyMed ? "† medium reliability. " : "", anyLow ? "‡ low reliability. " : "",
        sources.length ? `Sources: ${sources.join("; ")}.` : ""));
  }

  async function render(withFilters = true) {
    if (st.survey && !surveysOf(st.country, st.role).some(x => x.survey_group === st.survey)) st.survey = "";
    surveyData = st.sub === "design" && st.country && st.role && st.survey ? await loadSurvey() : null;
    const list = st.sub === "design" && st.country && st.role ? surveysOf(st.country, st.role) : [], comb = list.filter(inCombined);
    const sv = surveyData ? list.find(x => x.survey_group === st.survey) : comb.length === 1 ? comb[0] : null;
    const yrs = comb.map(x => x.year).filter(Boolean);
    $("#cmp-title").textContent = shownWhere() + (sv ? ` · ${surveyName(sv)}` : comb.length > 1
      ? ` · all ${comb.length} surveys combined${yrs.length ? ` (${Math.min(...yrs)}${Math.max(...yrs) > Math.min(...yrs) ? `–${Math.max(...yrs)}` : ""})` : ""}` : "");
    // Rebuilding the page must not move it or lose the keyboard focus.
    const winY = window.scrollY, sb = $("#compare-sidebar"), sbY = sb.scrollTop, a = document.activeElement;
    const host = a?.closest?.("#cmp-filters, #cmp-body")?.id, fid = a?.id, grp = a?.closest?.("[role=group]")?.getAttribute("aria-label"), txt = a?.textContent;
    const CTRL = h => `#${h} button, #${h} select, #${h} summary`;
    const ctrl = a && host && a !== document.body ? [a.tagName, a.getAttribute("aria-label"), (a.textContent || "").trim().slice(0, 40), [...$$(CTRL(host))].indexOf(a)] : null;
    if (withFilters) {
      renderFilters();
      sb.scrollTop = sbY;
    }
    const bt = $("#cmp-body-toggle");
    bt.setAttribute("aria-pressed", String(st.body)); bt.textContent = st.body ? "Body map: on" : "Body map: off";
    $$("#cmp-subtabs .subtab").forEach(b => b.setAttribute("aria-selected", b.dataset.sub === st.sub));
    save();
    const body = $("#cmp-body");
    body.replaceChildren(st.sub === "design" ? designView() : st.sub === "ranking" ? rankingView() : st.sub === "matrix" ? matrixView() : await detailView());
    $("#cmp-export").disabled = !lastExport;
    const t = fid ? document.getElementById(fid) : grp && host ? [...$$(`#${host} [role=group][aria-label="${grp}"] button`)].find(b => b.textContent === txt)
      : ctrl ? (list => list.find(b => b.tagName === ctrl[0] && b.getAttribute("aria-label") === ctrl[1] && (b.textContent || "").trim().slice(0, 40) === ctrl[2])
        || (list[ctrl[3]]?.tagName === ctrl[0] && list[ctrl[3]].getAttribute("aria-label") === ctrl[1] ? list[ctrl[3]] : null))([...$$(CTRL(host))]) : null;
    t?.focus({ preventScroll: true });
    window.scrollTo(window.scrollX, winY);
  }

  $("#cmp-body-toggle").addEventListener("click", () => { st.body = !st.body; render(false); });
  $("#cmp-reset").addEventListener("click", () => { st = fresh(); measureQuery = ""; render(); });
  $("#cmp-share").addEventListener("click", async () => { try { await navigator.clipboard.writeText(location.href); toast("Link copied"); } catch { toast("Copy the address bar to share"); } });
  $("#cmp-export").addEventListener("click", () => lastExport && download(st.sub === "design" ? lastExportName : "country-role-aggregates.csv", lastExport()));
  await render();
  return { onShow() { const { view, params } = readHash(); if (view === "compare" && params.get("s")) { try { st = parseState(params.get("s")); render(); } catch { /* ignore */ } } } };
}
