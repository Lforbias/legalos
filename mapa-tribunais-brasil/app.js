const CNJ_LIST = "https://www.cnj.jus.br/poder-judiciario/tribunais/";
const CNJ_REPORT = "https://bibliotecadigital.cnj.jus.br/jspui/bitstream/123456789/1092/1/Diagnostico_da_Resolucao_CNJ_324_2020_V4_2026_01_28.pdf";
const UF_NAMES = { AC:"Acre", AL:"Alagoas", AP:"Amapá", AM:"Amazonas", BA:"Bahia", CE:"Ceará", DF:"Distrito Federal", ES:"Espírito Santo", GO:"Goiás", MA:"Maranhão", MT:"Mato Grosso", MS:"Mato Grosso do Sul", MG:"Minas Gerais", PA:"Pará", PB:"Paraíba", PR:"Paraná", PE:"Pernambuco", PI:"Piauí", RJ:"Rio de Janeiro", RN:"Rio Grande do Norte", RS:"Rio Grande do Sul", RO:"Rondônia", RR:"Roraima", SC:"Santa Catarina", SP:"São Paulo", SE:"Sergipe", TO:"Tocantins" };
const BRANCH = { ESTADUAL:"Justiça Estadual", FEDERAL:"Justiça Federal", TRABALHO:"Justiça do Trabalho", ELEITORAL:"Justiça Eleitoral", MILITAR_ESTADUAL:"Justiça Militar Estadual", SUPERIOR:"Tribunais Superiores", REFERENCIA:"Tribunais Superiores" };
const COLORS = { "PJe":"#6686a2", "eproc":"#8975a7", "e-SAJ":"#679173", "PROJUDI":"#b88a45", "SPCv":"#b67c61", "Sistema Justiça":"#77837f", "Sistema próprio":"#7b837c", "Não individualizado":"#a9b0aa" };
const SYSTEMS = {
  TJAC:{name:"e-SAJ", caveat:"O relatório do CNJ cita o e-SAJ para este tribunal. O próprio texto apresenta divergência na contagem e citações; confirme no portal antes de usar.", direct:false},
  TJAL:{name:"e-SAJ", caveat:"O relatório do CNJ cita o e-SAJ para este tribunal. O próprio texto apresenta divergência na contagem e citações; confirme no portal antes de usar.", direct:false},
  TJAM:{name:"e-SAJ", caveat:"O relatório do CNJ cita o e-SAJ para este tribunal. O próprio texto apresenta divergência na contagem e citações; confirme no portal antes de usar.", direct:false},
  TJMS:{name:"e-SAJ", caveat:"O relatório do CNJ cita o e-SAJ para este tribunal. O próprio texto apresenta divergência na contagem e citações; confirme no portal antes de usar.", direct:false},
  TJSP:{name:"e-SAJ", caveat:"O relatório do CNJ cita o e-SAJ para este tribunal. O próprio texto apresenta divergência na contagem e citações; confirme no portal antes de usar.", direct:false},
  TJGO:{name:"PROJUDI", direct:true}, TJPR:{name:"PROJUDI", direct:true}, TJRR:{name:"PROJUDI", direct:true},
  TJSC:{name:"eproc", direct:true}, TJRS:{name:"eproc", direct:true}, TJTO:{name:"eproc", direct:true},
  TJSE:{name:"SPCv", direct:true}, TRF2:{name:"eproc", direct:true}, TRF4:{name:"eproc", direct:true},
  TRF6:{name:"PJe + eproc", direct:true, caveat:"O CNJ registra uso conjunto de PJe e eproc; a cobertura pode variar por grau, classe ou unidade."},
  STM:{name:"eproc", direct:true}, STJ:{name:"Sistema Justiça", direct:true}
};
const $ = (id) => document.getElementById(id);
const escapeHtml = (value="") => String(value).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
let courts = [];
let activeUf = "";
let stateGeometry = [];

function systemFor(court) { return SYSTEMS[court.code] ?? null; }
function branchFor(court) { return court.branch === "REFERENCIA" ? "SUPERIOR" : court.branch; }
function labelForSystem(court) { const entry = systemFor(court); return entry?.name ?? "Não individualizado"; }
function isSystemIndividuallyNamed(court) { return Boolean(systemFor(court)); }
function systemColor(label) { return COLORS[label] ?? COLORS["Não individualizado"]; }
function courtName(c) {
  if (c.code.startsWith("TRE-")) { const uf = c.code.slice(4); return `Tribunal Regional Eleitoral ${UF_PREPOSITIONS[uf]} ${UF_NAMES[uf]}`; }
  return c.name;
}
const UF_PREPOSITIONS = { AC:"do", AL:"de", AP:"do", AM:"do", BA:"da", CE:"do", DF:"do", ES:"do", GO:"de", MA:"do", MT:"de", MS:"de", MG:"de", PA:"do", PB:"da", PR:"do", PE:"de", PI:"do", RJ:"do", RN:"do", RS:"do", RO:"de", RR:"de", SC:"de", SP:"de", SE:"de", TO:"do" };
function degrees(c) { return c.degrees.map(d => d === "1" ? "1ª instância" : d === "2" ? "2ª instância" : d === "TR" ? "Turma Recursal" : "Competência originária"); }
function ufsLabel(c) { return c.ufs.length ? c.ufs.map(uf => `${uf} · ${UF_NAMES[uf]}`).join(", ") : "Nacional"; }

function coordsToPath(rings) {
  return rings.map(ring => ring.map((point,index) => {
    const x = 20 + (point[0] + 74) * 10.35;
    const y = 20 + (5.5 - point[1]) * 10.35;
    return `${index ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(" ") + " Z").join(" ");
}
function geometryPath(geometry) {
  if (geometry.type === "Polygon") return coordsToPath(geometry.coordinates);
  return geometry.coordinates.map(polygon => coordsToPath(polygon)).join(" ");
}
function featureCenter(geometry) {
  const points = [];
  const collect = (node) => {
    if (Array.isArray(node) && typeof node[0] === "number") points.push(node);
    else if (Array.isArray(node)) node.forEach(collect);
  };
  collect(geometry.coordinates);
  const bounds = points.reduce((b,p)=>({minX:Math.min(b.minX,p[0]),maxX:Math.max(b.maxX,p[0]),minY:Math.min(b.minY,p[1]),maxY:Math.max(b.maxY,p[1])}),{minX:Infinity,maxX:-Infinity,minY:Infinity,maxY:-Infinity});
  return [20 + ((bounds.minX+bounds.maxX)/2 + 74)*10.35, 20 + (5.5-(bounds.minY+bounds.maxY)/2)*10.35];
}
function renderMap() {
  const svg = $("brazil-map");
  const shapes = stateGeometry.map(feature => {
    const uf = feature.properties.sigla;
    const stateCourt = courts.find(c => c.code === (uf === "DF" ? "TJDFT" : `TJ${uf}`));
    const system = stateCourt ? systemFor(stateCourt) : null;
    const fill = system ? systemColor(system.name.split(" + ")[0]) : "#e8eee8";
    const selected = activeUf === uf;
    const title = `${UF_NAMES[uf]} (${uf}) · ${stateCourt ? labelForSystem(stateCourt) : "Tribunal Estadual"}`;
    const [cx,cy] = featureCenter(feature.geometry);
    const label = uf === "DF" ? `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="3.2" fill="${fill}" stroke="#fff" stroke-width="1.1"/>` : "";
    return `<g class="uf-shape ${selected ? "selected" : ""}" data-uf="${uf}" tabindex="0" role="button" aria-label="${escapeHtml(title)}" aria-pressed="${selected}"><title>${escapeHtml(title)}</title><path d="${geometryPath(feature.geometry)}" fill="${fill}"/><text class="uf-label" x="${cx.toFixed(1)}" y="${cy.toFixed(1)}">${uf}</text>${label}</g>`;
  }).join("");
  svg.innerHTML = shapes;
  svg.querySelectorAll(".uf-shape").forEach(tile => {
    const choose = () => setUf(tile.dataset.uf);
    tile.addEventListener("click", choose);
    tile.addEventListener("keydown", event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); choose(); } });
  });
  const legends = Object.entries(COLORS).map(([name,color]) => `<span class="legend-item"><i class="legend-swatch" style="background:${color}"></i>${escapeHtml(name)}</span>`).join("");
  $("map-legend").innerHTML = legends;
  $("map-caption-text").textContent = activeUf ? `${UF_NAMES[activeUf]} · ${courts.filter(c => c.ufs.includes(activeUf)).length} tribunais com jurisdição nesta UF` : "Selecione uma UF para filtrar os tribunais";
}

function setUf(uf) {
  activeUf = activeUf === uf ? "" : uf;
  $("uf-filter").value = activeUf;
  renderMap();
  renderList();
}

function populateFilters() {
  const ufSelect = $("uf-filter");
  Object.entries(UF_NAMES).sort((a,b)=>a[1].localeCompare(b[1],"pt-BR")).forEach(([uf,name]) => ufSelect.add(new Option(`${uf} · ${name}`,uf)));
  const branchSelect = $("branch-filter");
  const branches = [...new Set(courts.map(branchFor))].sort((a,b)=>(BRANCH[a]??a).localeCompare(BRANCH[b]??b,"pt-BR"));
  branches.forEach(branch => branchSelect.add(new Option(BRANCH[branch] ?? branch,branch)));
  const courtSelect = $("court-filter");
  [...courts].sort((a,b)=>a.code.localeCompare(b.code,"pt-BR")).forEach(c=>courtSelect.add(new Option(`${c.code} · ${courtName(c)}`,c.code)));
  const systemSelect = $("system-filter");
  [...new Set(courts.filter(isSystemIndividuallyNamed).map(labelForSystem))].sort((a,b)=>a.localeCompare(b,"pt-BR")).forEach(s=>systemSelect.add(new Option(s,s)));
  systemSelect.add(new Option("Não individualizado na fonte", "__unknown__"));
}

function filteredCourts() {
  const q = $("search").value.trim().toLocaleLowerCase("pt-BR");
  const uf = $("uf-filter").value;
  const branch = $("branch-filter").value;
  const code = $("court-filter").value;
  const system = $("system-filter").value;
  return courts.filter(c => {
    if (uf && !c.ufs.includes(uf)) return false;
    if (branch && branchFor(c) !== branch) return false;
    if (code && c.code !== code) return false;
    if (system === "__unknown__" && isSystemIndividuallyNamed(c)) return false;
    if (system && system !== "__unknown__" && labelForSystem(c) !== system) return false;
    if (q && ![c.code,c.name,courtName(c),c.ufs.join(" "),c.ufs.map(uf=>UF_NAMES[uf]).join(" "),labelForSystem(c)].join(" ").toLocaleLowerCase("pt-BR").includes(q)) return false;
    return true;
  }).sort((a,b)=>a.code.localeCompare(b.code,"pt-BR"));
}

function pillMarkup(court) {
  const label = labelForSystem(court);
  return `<span class="system-pill" data-system="${escapeHtml(label)}"><i class="pill-dot"></i>${escapeHtml(label)}</span>`;
}

function renderList() {
  const matches = filteredCourts();
  $("result-count").textContent = `${matches.length} ${matches.length === 1 ? "registro" : "registros"}`;
  $("court-list").innerHTML = matches.length ? matches.map(c => `<article class="court-row" tabindex="0" role="button" data-code="${escapeHtml(c.code)}" aria-label="Abrir ficha de ${escapeHtml(c.code)}"><div class="court-code">${escapeHtml(c.code)}</div><div class="court-main"><div class="court-name">${escapeHtml(courtName(c))}</div><div class="court-meta">${escapeHtml(BRANCH[branchFor(c)] ?? branchFor(c))} · ${escapeHtml(ufsLabel(c))}</div></div>${pillMarkup(c)}<span class="row-arrow" aria-hidden="true">›</span></article>`).join("") : `<div class="no-results"><strong>Nenhum tribunal encontrado</strong>Ajuste a busca ou limpe os filtros.</div>`;
  $("court-list").querySelectorAll(".court-row").forEach(row => {
    const open = () => showCourt(row.dataset.code);
    row.addEventListener("click", open);
    row.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); } });
  });
}

function showCourt(code) {
  const court = courts.find(c=>c.code === code);
  if (!court) return;
  const entry = systemFor(court);
  const system = entry?.name ?? "Não individualizado na fonte consultada";
  const sourceStatus = entry?.caveat ? "Registro citado no CNJ; a publicação contém ressalva/inconsistência." : entry ? (entry.direct ? "Nominalmente citado no levantamento do CNJ." : "Atribuição inferida a partir de dados agregados do CNJ.") : "O relatório consultado não informa o sistema deste tribunal de forma individualizada.";
  const byGrade = degrees(court).join(" · ") || "Não discriminado";
  $("dialog-content").innerHTML = `<p class="dialog-code">${escapeHtml(court.code)} <span>·</span> ${escapeHtml((BRANCH[court.branch] ?? court.branch).toLocaleUpperCase("pt-BR"))}</p><h2 class="dialog-title">${escapeHtml(courtName(court))}</h2><p class="dialog-branch">${escapeHtml(ufsLabel(court))}</p><div class="dialog-divider"></div><p class="dialog-label">Sistema processual eletrônico</p><div class="dialog-system"><i class="pill-dot" style="background:${systemColor(entry?.name?.split(" + ")[0] ?? "Não individualizado")}"></i>${escapeHtml(system)}</div><p class="dialog-status">${escapeHtml(sourceStatus)}</p><div class="detail-grid"><div><p class="dialog-label">Instâncias / competência</p><p>${escapeHtml(byGrade)}</p></div><div><p class="dialog-label">Atualização da fonte</p><p>CNJ · 28 jan. 2026</p></div></div><div class="dialog-warning">${entry?.caveat ? escapeHtml(entry.caveat) : "O CNJ não separa o sistema por instância neste levantamento. A ficha informa o que está individualizado na fonte; confirme a situação atual e a instância no portal oficial do tribunal."}</div><div class="dialog-links"><a href="${escapeHtml(court.portalUrl ?? CNJ_LIST)}" target="_blank" rel="noreferrer">Portal oficial do tribunal ↗</a><a href="${CNJ_REPORT}" target="_blank" rel="noreferrer">Fonte CNJ ↗</a></div>`;
  $("court-dialog").showModal();
}

function syncUf() {
  activeUf = $("uf-filter").value;
  renderMap();
  renderList();
}

async function init() {
  const [courtResponse, mapResponse] = await Promise.all([fetch("./tribunais.json"), fetch("./estados.geojson")]);
  courts = (await courtResponse.json()).filter(c=>c.code !== "CNJ" && c.code !== "CJF" && c.code !== "CSJT");
  stateGeometry = (await mapResponse.json()).features;
  $("stat-courts").textContent = courts.length;
  $("stat-confirmed").textContent = courts.filter(isSystemIndividuallyNamed).length;
  populateFilters();
  renderMap();
  renderList();
  $("search").addEventListener("input",renderList);
  $("uf-filter").addEventListener("change",syncUf);
  $("branch-filter").addEventListener("change",renderList);
  $("court-filter").addEventListener("change",renderList);
  $("system-filter").addEventListener("change",renderList);
  $("clear-uf").addEventListener("click",()=>{activeUf="";$("uf-filter").value="";renderMap();renderList();});
  $("close-dialog").addEventListener("click",()=>$("court-dialog").close());
  $("court-dialog").addEventListener("click",e=>{if(e.target === $("court-dialog")) $("court-dialog").close();});
  document.addEventListener("keydown",e=>{if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==="k"){e.preventDefault();$("search").focus();}});
}
init().catch(error=>{console.error(error);$("court-list").innerHTML="<div class=\"no-results\"><strong>Não foi possível carregar o catálogo</strong>Atualize a página para tentar novamente.</div>";});
