const state = {
  projects: [],
  dictionary: [],
  warnings: [],
  ranked: []
};

const missingTokens = new Set(["", "na", "n/a", "nan", "undefined", "null"]);
const riskScore = { low: 100, medium: 60, high: 25 };
const partnerScore = { low: 30, medium: 65, high: 100 };

const elements = {
  loadStatus: document.getElementById("loadStatus"),
  datasetSummary: document.getElementById("datasetSummary"),
  warnings: document.getElementById("warnings"),
  topProjects: document.getElementById("topProjects"),
  briefOutput: document.getElementById("briefOutput"),
  generateBrief: document.getElementById("generateBrief"),
  sliders: {
    climate: document.getElementById("climateWeight"),
    readiness: document.getElementById("readinessWeight"),
    partner: document.getElementById("partnerWeight")
  },
  outputs: {
    climate: document.getElementById("climateWeightValue"),
    readiness: document.getElementById("readinessWeightValue"),
    partner: document.getElementById("partnerWeightValue")
  }
};

document.addEventListener("DOMContentLoaded", init);

async function init() {
  bindControls();

  try {
    const [projectCsv, dictionaryCsv] = await Promise.all([
      fetchText("data.csv"),
      fetchText("dictionary.csv")
    ]);

    state.dictionary = parseCsv(dictionaryCsv);
    const rawProjects = parseCsv(projectCsv);
    state.projects = prepareProjects(rawProjects);
    state.warnings = buildWarnings(state.projects);

    elements.loadStatus.textContent = "Project data loaded";
    elements.datasetSummary.textContent = `${rawProjects.length} rows reviewed from data.csv; dictionary loaded for column explanations.`;

    renderWarnings();
    updateRanking();
  } catch (error) {
    elements.loadStatus.textContent = "Data could not be loaded";
    elements.datasetSummary.textContent = "Run this folder through a local web server so the CSV files can be fetched.";
    elements.warnings.innerHTML = `<div class="warning-item risk"><div><strong>CSV load failed</strong><span>${escapeHtml(error.message)}</span></div></div>`;
    elements.topProjects.innerHTML = `<div class="error project-card">Unable to rank projects until data.csv is available.</div>`;
  }
}

function bindControls() {
  Object.entries(elements.sliders).forEach(([key, slider]) => {
    slider.addEventListener("input", () => {
      elements.outputs[key].textContent = slider.value;
      updateRanking();
      elements.briefOutput.className = "brief-output empty-state";
      elements.briefOutput.textContent = "Priority settings changed. Click Generate Brief to refresh the leadership summary.";
    });
  });

  elements.generateBrief.addEventListener("click", () => {
    elements.briefOutput.className = "brief-output";
    elements.briefOutput.innerHTML = generateBrief();
  });
}

async function fetchText(path) {
  const response = await fetch(path, { cache: "no-store" });
  if (!response.ok) {
    throw new Error(`${path} returned ${response.status}`);
  }
  return response.text();
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    const next = text[index + 1];

    if (char === '"' && inQuotes && next === '"') {
      field += '"';
      index += 1;
    } else if (char === '"') {
      inQuotes = !inQuotes;
    } else if (char === "," && !inQuotes) {
      row.push(field);
      field = "";
    } else if ((char === "\n" || char === "\r") && !inQuotes) {
      if (char === "\r" && next === "\n") {
        index += 1;
      }
      row.push(field);
      if (row.some((cell) => cell.trim() !== "")) {
        rows.push(row);
      }
      row = [];
      field = "";
    } else {
      field += char;
    }
  }

  row.push(field);
  if (row.some((cell) => cell.trim() !== "")) {
    rows.push(row);
  }

  const headers = rows.shift().map((header) => header.trim());
  return rows.map((values) => Object.fromEntries(headers.map((header, index) => [header, (values[index] || "").trim()])));
}

function prepareProjects(rawProjects) {
  const idCounts = countBy(rawProjects.map((project) => cleanText(project.project_id)));
  const seenIds = new Set();

  return rawProjects.map((project, index) => {
    const projectId = cleanText(project.project_id);
    const duplicateId = projectId && idCounts.get(projectId) > 1;
    const duplicateLaterRow = duplicateId && seenIds.has(projectId);
    seenIds.add(projectId);

    const prepared = {
      ...project,
      rowNumber: index + 2,
      project_id: projectId,
      location_normalized: normalizeLocation(project.province_region),
      capex: parseClearNumber(project.estimated_capex_usd_m),
      co2e: parseClearNumber(project.expected_co2e_reduction_tpy),
      readiness: parseClearNumber(project.readiness_score_100),
      dataQuality: parseClearNumber(project.data_quality_score_100),
      riskLevel: cleanText(project.implementation_risk),
      partnerLevel: cleanText(project.singapore_partner_relevance),
      duplicateId,
      duplicateLaterRow
    };

    prepared.missingFields = Object.entries(project)
      .filter(([, value]) => isMissing(value))
      .map(([key]) => key);
    prepared.textFormattedNumbers = [
      ["estimated_capex_usd_m", project.estimated_capex_usd_m, prepared.capex],
      ["expected_co2e_reduction_tpy", project.expected_co2e_reduction_tpy, prepared.co2e],
      ["readiness_score_100", project.readiness_score_100, prepared.readiness],
      ["data_quality_score_100", project.data_quality_score_100, prepared.dataQuality]
    ].filter(([, raw, parsed]) => !isMissing(raw) && parsed.textFormatted);

    return prepared;
  });
}

function parseClearNumber(value) {
  if (isMissing(value)) {
    return { value: null, textFormatted: false };
  }

  const raw = String(value).trim();
  const plainNumber = raw.replace(/,/g, "");
  if (/^-?\d+(\.\d+)?$/.test(plainNumber)) {
    return { value: Number(plainNumber), textFormatted: raw !== plainNumber };
  }

  const matches = raw.match(/-?\d+(?:,\d{3})*(?:\.\d+)?|-?\d+(?:\.\d+)?/g);
  if (matches && matches.length === 1) {
    return { value: Number(matches[0].replace(/,/g, "")), textFormatted: true };
  }

  return { value: null, textFormatted: false };
}

function normalizeLocation(value) {
  const text = cleanText(value).toLowerCase().replace(/\s+/g, " ");
  const compact = text.replace(/[.\s-]/g, "");
  if (["hcmc", "tphcm", "hochiminhcity", "hochiminh"].includes(compact)) {
    return "Ho Chi Minh City";
  }
  return cleanText(value) || "Unknown";
}

function buildWarnings(projects) {
  const warnings = [];
  const missing = projects.filter((project) => project.missingFields.length);
  const duplicateIds = [...new Set(projects.filter((project) => project.duplicateId).map((project) => project.project_id))];
  const hcmcVariants = [...new Set(projects
    .filter((project) => project.location_normalized === "Ho Chi Minh City")
    .map((project) => cleanText(project.province_region)))];
  const textNumbers = projects.flatMap((project) => project.textFormattedNumbers.map(([field, raw]) => ({ project, field, raw })));
  const lowQuality = projects.filter((project) => numeric(project.dataQuality) < 60);
  const highRisk = projects.filter((project) => project.riskLevel.toLowerCase() === "high");

  if (missing.length) {
    warnings.push({
      title: "Missing values found",
      detail: `${missing.length} project row(s) have missing fields, including ${formatProjectIds(missing)}. Missing values are not invented during scoring.`,
      severity: "warning"
    });
  }

  if (duplicateIds.length) {
    warnings.push({
      title: "Duplicate project IDs found",
      detail: `${duplicateIds.join(", ")} appears more than once. Later duplicate rows are flagged and excluded from the ranking to avoid double-counting.`,
      severity: "risk"
    });
  }

  if (hcmcVariants.length > 1) {
    warnings.push({
      title: "Inconsistent HCMC location labels",
      detail: `${hcmcVariants.join(", ")} are treated as Ho Chi Minh City for grouping and display.`,
      severity: "warning"
    });
  }

  if (textNumbers.length) {
    warnings.push({
      title: "Text-formatted numbers converted",
      detail: `${textNumbers.length} clear numeric value(s) were converted, including ${textNumbers.slice(0, 3).map((item) => `${item.project.project_id} ${item.field}: "${item.raw}"`).join("; ")}.`,
      severity: "warning"
    });
  }

  if (lowQuality.length) {
    warnings.push({
      title: "Projects with low data quality",
      detail: `${formatProjectIds(lowQuality)} have data quality below 60 and should be treated with caution.`,
      severity: "risk"
    });
  }

  if (highRisk.length) {
    warnings.push({
      title: "Projects with high implementation risk",
      detail: `${formatProjectIds(highRisk)} are marked High risk and require delivery mitigation before pilot support.`,
      severity: "risk"
    });
  }

  return warnings;
}

function updateRanking() {
  if (!state.projects.length) {
    return;
  }

  const rankable = state.projects.filter((project) => !project.duplicateLaterRow);
  const maxCo2e = Math.max(...rankable.map((project) => numeric(project.co2e)));
  const weights = getWeights();

  state.ranked = rankable
    .map((project) => {
      const climate = maxCo2e ? numeric(project.co2e) / maxCo2e * 100 : 0;
      const readiness = clampScore(project.readiness);
      const dataQuality = clampScore(project.dataQuality);
      const risk = riskScore[project.riskLevel.toLowerCase()] ?? 45;
      const partner = partnerScore[project.partnerLevel.toLowerCase()] ?? 45;
      const policyScore = (
        climate * weights.climate +
        readiness * weights.readiness +
        partner * weights.partner
      ) / weights.total;
      const score = policyScore * 0.7 + dataQuality * 0.15 + risk * 0.15;

      return {
        ...project,
        score,
        scoreParts: { climate, readiness, dataQuality, risk, partner }
      };
    })
    .sort((a, b) => b.score - a.score);

  renderTopProjects();
}

function getWeights() {
  const climate = Number(elements.sliders.climate.value);
  const readiness = Number(elements.sliders.readiness.value);
  const partner = Number(elements.sliders.partner.value);
  const total = climate + readiness + partner || 1;
  return { climate, readiness, partner, total };
}

function renderWarnings() {
  elements.warnings.innerHTML = state.warnings.map((warning) => `
    <div class="warning-item ${warning.severity === "risk" ? "risk" : ""}">
      <div>
        <strong>${escapeHtml(warning.title)}</strong>
        <span>${escapeHtml(warning.detail)}</span>
      </div>
    </div>
  `).join("");
}

function renderTopProjects() {
  elements.topProjects.innerHTML = state.ranked.slice(0, 3).map((project, index) => `
    <article class="project-card">
      <div class="project-rank">
        <span>#${index + 1}</span>
        <span class="score-pill">${project.score.toFixed(1)} score</span>
      </div>
      <h3>${escapeHtml(project.project_name)}</h3>
      <div class="meta-row">
        <span>${escapeHtml(project.location_normalized)}</span>
        <span>${escapeHtml(project.sector)}</span>
      </div>
      <p><strong>Reason:</strong> ${escapeHtml(reasonFor(project))}</p>
      <p class="caution"><strong>Caution:</strong> ${escapeHtml(cautionFor(project))}</p>
    </article>
  `).join("");
}

function generateBrief() {
  const top = state.ranked.slice(0, 3);
  const hcmcCount = state.projects.filter((project) => project.location_normalized === "Ho Chi Minh City").length;
  const sectorCounts = countBy(state.projects.map((project) => project.sector));
  const leadingSector = [...sectorCounts.entries()].sort((a, b) => b[1] - a[1])[0];
  const duplicateRows = state.projects.filter((project) => project.duplicateLaterRow).length;
  const highRisk = state.projects.filter((project) => project.riskLevel.toLowerCase() === "high");
  const missingRows = state.projects.filter((project) => project.missingFields.length);

  return `
    <h3>Headline conclusion</h3>
    <p>The strongest 2026-2027 pilot shortlist is ${top.map((project) => escapeHtml(project.project_id)).join(", ")}, combining material climate benefit, practical readiness and clear Vietnam-Singapore cooperation relevance.</p>

    <h4>Top 3 recommended projects</h4>
    <ol>
      ${top.map((project) => `<li><strong>${escapeHtml(project.project_name)}</strong> in ${escapeHtml(project.location_normalized)}: ${escapeHtml(reasonFor(project))}</li>`).join("")}
    </ol>

    <h4>Two insights from the data</h4>
    <ul>
      <li>${escapeHtml(leadingSector[0])} is the largest sector group with ${leadingSector[1]} project rows, making it a practical starting point for portfolio learning.</li>
      <li>Ho Chi Minh City appears in ${hcmcCount} row(s) after normalising HCMC, TP.HCM and Ho Chi Minh City labels.</li>
    </ul>

    <h4>Two risks or red flags</h4>
    <ul>
      <li>${highRisk.length} project row(s) are marked High implementation risk and need mitigation before public endorsement.</li>
      <li>${duplicateRows} later duplicate ID row(s) and ${missingRows.length} row(s) with missing values should be resolved before final financing decisions.</li>
    </ul>

    <h4>Two actions for leaders</h4>
    <ul>
      <li>Authorize light-touch due diligence on the top 3 projects, focused on emissions baseline, delivery owner and pilot budget.</li>
      <li>Use the shortlist to open targeted Singapore partner conversations around technology, finance and implementation support.</li>
    </ul>

    <h4>Follow-up data request</h4>
    <p>Request a verified emissions baseline, implementation owner, funding gap and milestone plan for each shortlisted project.</p>

    <h4>Suggested leadership slide chart</h4>
    <p>Bubble chart: expected CO2e reduction on the horizontal axis, readiness on the vertical axis, bubble size by capex and colour by implementation risk.</p>
  `;
}

function reasonFor(project) {
  const strengths = [];
  if (numeric(project.co2e) >= 20000) strengths.push(`${formatNumber(numeric(project.co2e))} tCO2e/year expected reduction`);
  if (numeric(project.readiness) >= 80) strengths.push(`readiness score ${numeric(project.readiness)}/100`);
  if (project.partnerLevel.toLowerCase() === "high") strengths.push("high Singapore partner relevance");
  if (numeric(project.dataQuality) >= 80) strengths.push(`data quality score ${numeric(project.dataQuality)}/100`);

  if (!strengths.length) {
    strengths.push("balanced performance across the weighted criteria");
  }

  return `${strengths.slice(0, 3).join(", ")}.`;
}

function cautionFor(project) {
  if (project.riskLevel.toLowerCase() === "high") {
    return "High implementation risk requires a mitigation plan before pilot approval.";
  }
  if (numeric(project.dataQuality) < 60) {
    return "Low data quality means the business case should be checked before leadership endorsement.";
  }
  if (!numeric(project.co2e)) {
    return "Expected CO2e reduction is missing or unclear, so climate impact confidence is limited.";
  }
  if (project.duplicateId) {
    return "Project ID appears more than once in the dataset and should be corrected.";
  }
  return `${project.riskLevel || "Unknown"} implementation risk; confirm owner, timeline and budget before launch.`;
}

function isMissing(value) {
  return missingTokens.has(String(value ?? "").trim().toLowerCase());
}

function cleanText(value) {
  return String(value ?? "").trim();
}

function numeric(parsed) {
  if (parsed && typeof parsed === "object" && "value" in parsed) {
    return Number.isFinite(parsed.value) ? parsed.value : 0;
  }
  return Number.isFinite(Number(parsed)) ? Number(parsed) : 0;
}

function clampScore(parsed) {
  return Math.max(0, Math.min(100, numeric(parsed)));
}

function countBy(values) {
  return values.reduce((map, value) => {
    const key = cleanText(value) || "Unknown";
    map.set(key, (map.get(key) || 0) + 1);
    return map;
  }, new Map());
}

function formatProjectIds(projects) {
  const ids = [...new Set(projects.map((project) => project.project_id || `row ${project.rowNumber}`))];
  const preview = ids.slice(0, 8).join(", ");
  return ids.length > 8 ? `${preview} and ${ids.length - 8} more` : preview;
}

function formatNumber(value) {
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }).format(value);
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}
