// FitLog Voice — Local-first tracker
// Data schema in localStorage:
// fitlog.workouts = [{id, date, exercise, sets:[{reps, weight}], distance, durationMin, notes}]
// fitlog.nutrition = [{date, calories, protein, carbs, fat}]
// fitlog.catalog = { exercises: [{name, aliases:[...], unit:"lbs"|"kg"|"bodyweight", targetReps:5, defaultSets:3, increment:5}], cardio:[{name, aliases:[...], unit:"miles"}] }

const $ = sel => document.querySelector(sel);
const $$ = sel => Array.from(document.querySelectorAll(sel));

// ---------- Storage ----------
const store = {
  get key(){ return 'fitlog' },
  get all(){
    const raw = localStorage.getItem(this.key);
    if(!raw) return {workouts:[], nutrition:[], catalog: defaultCatalog()};
    try{ return JSON.parse(raw); }catch{ return {workouts:[], nutrition:[], catalog: defaultCatalog()}; }
  },
  set all(v){
    localStorage.setItem(this.key, JSON.stringify(v));
  },
  save(){
    localStorage.setItem(this.key, JSON.stringify(state));
  }
};

let state = store.all;

// ---------- Defaults ----------
function defaultCatalog(){
  return {
    exercises: [
      {name:"Squat", aliases:["squat","back squat"], unit:"lbs", targetReps:5, defaultSets:3, increment:5},
      {name:"Bench Press", aliases:["bench","bench press"], unit:"lbs", targetReps:5, defaultSets:3, increment:5},
      {name:"Deadlift", aliases:["deadlift","dead lifts"], unit:"lbs", targetReps:5, defaultSets:1, increment:10},
      {name:"Overhead Press", aliases:["ohp","overhead press","shoulder press"], unit:"lbs", targetReps:5, defaultSets:3, increment:2.5},
      {name:"Barbell Row", aliases:["row","barbell row"], unit:"lbs", targetReps:8, defaultSets:3, increment:5},
      {name:"Pull-Up", aliases:["pull up","pull-ups","pullups"], unit:"bodyweight", targetReps:8, defaultSets:3, increment:1},
      {name:"Dumbbell Bench", aliases:["db bench","dumbbell bench"], unit:"lbs", targetReps:8, defaultSets:3, increment:5}
    ],
    cardio: [
      {name:"Run", aliases:["run","ran","jog"], unit:"miles"},
      {name:"Cycle", aliases:["bike","cycle","biked"], unit:"miles"},
      {name:"Row", aliases:["rowed","erg"], unit:"meters"}
    ]
  };
}

// ---------- Utils ----------
const todayISO = () => new Date().toISOString().slice(0,10);
const uid = () => Math.random().toString(36).slice(2,9);

function toTitle(s){ return s.replace(/\b\w/g, c => c.toUpperCase()); }

function findExerciseByAlias(name){
  const all = state.catalog.exercises;
  const q = name.trim().toLowerCase();
  return all.find(ex => ex.name.toLowerCase()===q || ex.aliases.some(a => a.toLowerCase()===q));
}
function findCardioByAlias(name){
  const all = state.catalog.cardio;
  const q = name.trim().toLowerCase();
  return all.find(ex => ex.name.toLowerCase()===q || ex.aliases.some(a => a.toLowerCase()===q));
}

function epley1RM(reps, weight){
  if(!weight || !reps) return 0;
  return weight * (1 + reps/30);
}

function weekKey(dISO){
  const d = new Date(dISO+"T12:00:00");
  const onejan = new Date(d.getFullYear(), 0, 1);
  const week = Math.ceil((((d - onejan) / 86400000) + onejan.getDay()+1) / 7);
  return `${d.getFullYear()}-W${String(week).padStart(2,'0')}`;
}

// ---------- Rendering Tabs ----------
function setActiveTab(id){
  $$(".tab").forEach(el=>el.classList.remove("active"));
  $$(".tab-btn").forEach(el=>el.classList.remove("active"));
  $("#"+id).classList.add("active");
  $(`.tab-btn[data-tab="${id}"]`).classList.add("active");
  if(id==="progress"){ drawVolumeChart(); }
  if(id==="nutrition"){ drawCalorieChart(); drawMacroChart(); }
}
$$(".tab-btn").forEach(b=> b.addEventListener("click", ()=> setActiveTab(b.dataset.tab)));

// ---------- Workouts UI ----------
$("#wo-date").value = todayISO();

$("#add-wo").addEventListener("click", ()=>{
  const date = $("#wo-date").value || todayISO();
  const exName = $("#wo-exercise").value.trim();
  const srw = $("#wo-srw").value.trim();
  const notes = $("#wo-notes").value.trim();

  if(!exName || !srw){
    alert("Please provide an exercise and sets×reps×weight (e.g., 3x5x135).");
    return;
  }

  const parsed = parseSetsRepsWeight(srw);
  if(!parsed.ok){
    alert("Couldn't parse sets×reps×weight. Try formats like 3x5x135 or 5x5@225.");
    return;
  }

  addWorkout({
    id: uid(),
    date, exercise: toTitle(exName),
    sets: parsed.sets,
    notes
  });

  $("#wo-exercise").value = "";
  $("#wo-srw").value = "";
  $("#wo-notes").value = "";
});

function addWorkout(entry){
  state.workouts.push(entry);
  store.save();
  renderRecentWorkouts();
  renderSuggestions();
  if(current1RMChart) update1RMChartIfVisible();
  if(volumeChart) drawVolumeChart();
}

function renderRecentWorkouts(){
  const box = $("#wo-list");
  if(state.workouts.length===0){ box.innerHTML = `<div class="muted">No workouts yet.</div>`; return; }
  const rows = [...state.workouts].slice(-15).reverse().map(w=>{
    const setsStr = (w.sets||[]).map(s=> `${s.reps}×${s.weight ?? (s.bodyweight? "BW": "?")}`).join(", ");
    let sub = setsStr || (w.distance? `${w.distance} in ${w.durationMin||'?'} min`: "");
    return `<div class="card">
      <h3>${w.date} — ${w.exercise}</h3>
      <div>${sub}</div>
      ${w.notes? `<div class="muted">${w.notes}</div>`:""}
    </div>`;
  }).join("");
  box.innerHTML = rows;
}

// ---------- Suggestions / Progressive Overload ----------
function lastSessions(exName, n=3){
  return state.workouts.filter(w=> w.exercise.toLowerCase()===exName.toLowerCase()).slice(-n);
}

function suggestNextFor(exName){
  const ex = findExerciseByAlias(exName) || {targetReps:5, defaultSets:3, increment:5, unit:"lbs"};
  const recent = lastSessions(exName, 3);
  // Find most common reps scheme among recent sets
  const targetReps = ex.targetReps;
  const defaultSets = ex.defaultSets;

  // Gather last top working set weight and whether target reps achieved across sets
  let lastWeight = null, hitTarget = false;
  if(recent.length){
    const last = recent[recent.length-1];
    const sets = last.sets || [];
    if(sets.length){
      lastWeight = sets[sets.length-1].weight ?? null;
      hitTarget = sets.every(s => s.reps >= targetReps);
    }
  }
  let nextWeight;
  if(lastWeight==null){
    nextWeight = ex.unit==="bodyweight" ? null : (ex.start ?? 45);
  } else if(hitTarget){
    nextWeight = ex.unit==="bodyweight" ? null : roundPlate(lastWeight + ex.increment);
  } else {
    nextWeight = lastWeight; // stay and own it
  }
  return {
    exercise: exName,
    prescription: ex.unit==="bodyweight"
      ? `${defaultSets}×${targetReps} @ BW${lastWeight?` + ${lastWeight}`:""}`
      : `${defaultSets}×${targetReps} @ ${nextWeight} ${ex.unit}`,
    details: {targetReps, defaultSets, nextWeight, unit:ex.unit, increment:ex.increment}
  };
}

function roundPlate(w){
  // round to nearest 2.5
  return Math.round(w/2.5)*2.5;
}

function renderSuggestions(){
  const container = $("#suggestions");
  if(state.workouts.length===0){
    container.innerHTML = `<div class="muted">Log a session to unlock smart suggestions.</div>`; return;
  }
  // Show suggestions for last 5 unique exercises
  const seen = new Set();
  const recent = [...state.workouts].reverse();
  const uniq = [];
  for(const w of recent){
    if(!seen.has(w.exercise)){
      uniq.push(w.exercise); seen.add(w.exercise);
      if(uniq.length>=5) break;
    }
  }
  const suggestions = uniq.map(name => suggestNextFor(name));
  container.innerHTML = suggestions.map(s => `
    <div class="card">
      <h3>${s.exercise}</h3>
      <div class="badge">Next: ${s.prescription}</div>
      <div class="muted">Target reps: ${s.details.targetReps} • Sets: ${s.details.defaultSets} ${s.details.unit!=="bodyweight"?`• Increments: ${s.details.increment} ${s.details.unit}`:""}</div>
    </div>
  `).join("");
}

// ---------- Parsing ----------
function parseSetsRepsWeight(s){
  // Accept patterns like:
  // "3x5x135", "3x5 @ 135", "5x5 225", "3 sets of 8 at 50 kg", "bodyweight 3x8"
  const txt = s.toLowerCase().replace(/at\s+/g,'').replace(/lbs?|pounds?/g,'').replace(/kgs?|kilograms?/g,'kg');
  const m1 = txt.match(/(\d+)\s*[x×]\s*(\d+)\s*[@x]?\s*(\d+(\.\d+)?)\s*(kg)?/);
  if(m1){
    const sets = Number(m1[1]), reps = Number(m1[2]), weight = Number(m1[3]);
    return { ok:true, sets: Array.from({length:sets}, _=>({reps, weight})) };
  }
  const mBW = txt.match(/(\d+)\s*[x×]\s*(\d+)\s*(bw|bodyweight)/);
  if(mBW){
    const sets = Number(mBW[1]), reps = Number(mBW[2]);
    return { ok:true, sets: Array.from({length:sets}, _=>({reps, bodyweight:true})) };
  }
  return { ok:false };
}

// Voice parsing full command like "bench press 3x5 135" or "ran 2 miles in 18 minutes"
function parseVoiceCommand(text){
  const t = text.trim().toLowerCase();
  // Cardio: "ran 2 miles in 18 minutes"
  let m = t.match(/\b(run|ran|jog|bike|biked|cycle|row|rowed|erg)\b.*?(\d+(\.\d+)?)\s*(miles?|kilometers?|km|meters|m)\b(?:.*?\b(in|for)\b\s*(\d+)\s*(minutes?|mins?|min))?/);
  if(m){
    const name = m[1];
    const dist = parseFloat(m[2]);
    const unit = m[4] || m[3];
    const mins = m[5]? Number(m[5]) : null;
    const cardio = findCardioByAlias(name) || {name: toTitle(name)};
    return {
      type:'cardio',
      entry:{
        id: uid(),
        date: todayISO(),
        exercise: cardio.name,
        distance: `${dist} ${unit}`,
        durationMin: mins
      }
    };
  }

  // Strength: "<exercise> 3x5 135" or "... 3 sets of 8 at 50"
  const exNames = state.catalog.exercises.flatMap(e=> [e.name, ...e.aliases]).sort((a,b)=> b.length-a.length);
  for(const ex of exNames){
    const exLC = ex.toLowerCase();
    if(t.includes(exLC)){
      // extract set-rep-weight substring after the name
      const after = t.slice(t.indexOf(exLC) + exLC.length);
      const parsed = parseSetsRepsWeight(after);
      if(parsed.ok){
        return {
          type:'strength',
          entry:{
            id: uid(),
            date: todayISO(),
            exercise: toTitle(state.catalog.exercises.find(e=> e.name.toLowerCase()===exLC || e.aliases.map(a=>a.toLowerCase()).includes(exLC))?.name || ex),
            sets: parsed.sets,
            notes: "via voice"
          }
        };
      }
      // fallback: try simple pattern like "5x5 225"
      const m2 = after.match(/(\d+)\s*[x×]\s*(\d+)\s*(\d+(\.\d+)?)/);
      if(m2){
        const sets = Number(m2[1]), reps = Number(m2[2]), weight = Number(m2[3]);
        return {
          type:'strength',
          entry:{ id: uid(), date: todayISO(), exercise: toTitle(ex), sets: Array.from({length:sets}, _=>({reps, weight})), notes:"via voice" }
        };
      }
    }
  }

  return {type:'unknown', raw:text};
}

// ---------- Voice ----------
let recog, recognizing=false;
(function initVoice(){
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if(!SR){
    $("#voice-status").innerHTML = 'Voice not supported in this browser. Try Chrome on desktop or Android.';
    return;
  }
  recog = new SR();
  recog.lang = "en-US";
  recog.interimResults = false;
  recog.maxAlternatives = 1;

  recog.onstart = ()=> { recognizing=true; $("#voice-status").textContent = "Listening…"; $("#voice-btn").disabled=true; };
  recog.onerror = (e)=> { recognizing=false; $("#voice-status").textContent = "Error: "+e.error; $("#voice-btn").disabled=false; };
  recog.onend = ()=> { recognizing=false; $("#voice-btn").disabled=false; if($("#voice-status").textContent==="Listening…") $("#voice-status").textContent=""; };
  recog.onresult = (e)=> {
    const transcript = e.results[0][0].transcript;
    $("#voice-status").textContent = `Heard: "${transcript}"`;
    const parsed = parseVoiceCommand(transcript);
    if(parsed.type==='strength' || parsed.type==='cardio'){
      addWorkout(parsed.entry);
      $("#voice-status").textContent += " → logged ✅";
    }else{
      $("#voice-status").textContent += " → couldn't parse. Try: 'bench press 3x5 at 135'.";
    }
  };

  $("#voice-btn").addEventListener("click", ()=> {
    if(!recognizing) recog.start();
  });
})();

// ---------- Charts: Progress ----------
let current1RMChart = null;
let volumeChart = null;

$("#plot-1rm").addEventListener("click", ()=>{
  const ex = $("#prog-ex").value.trim();
  if(!ex) return;
  draw1RMChart(ex);
});

function draw1RMChart(exName){
  const ctx = $("#chart-1rm").getContext("2d");
  const data = state.workouts
    .filter(w=> w.exercise.toLowerCase()===exName.toLowerCase() && w.sets && w.sets.length)
    .map(w=>{
      const top = w.sets.reduce((a,b)=> (b.weight??0)>(a.weight??0)? b : a, {reps:0,weight:0});
      return {date:w.date, est1RM: Math.round(epley1RM(top.reps, top.weight||0))};
    });

  if(current1RMChart){ current1RMChart.destroy(); current1RMChart=null; }
  current1RMChart = new Chart(ctx, {
    type:'line',
    data:{
      labels: data.map(d=>d.date),
      datasets:[{label:`${toTitle(exName)} — est. 1RM`, data: data.map(d=>d.est1RM)}]
    },
    options:{
      responsive:true,
      scales:{ y:{ beginAtZero:true } }
    }
  });
}

function update1RMChartIfVisible(){
  const ex = $("#prog-ex").value.trim();
  if(!ex || !current1RMChart) return;
  draw1RMChart(ex);
}

function drawVolumeChart(){
  const ctx = $("#chart-volume").getContext("2d");
  const vol = {};
  for(const w of state.workouts){
    const wk = weekKey(w.date);
    let v=0;
    if(w.sets && w.sets.length){
      v = w.sets.reduce((sum,s)=> sum + (s.weight||0)*(s.reps||0), 0);
    }
    vol[wk] = (vol[wk]||0)+v;
  }
  const labels = Object.keys(vol).sort();
  const data = labels.map(k=> vol[k]);

  if(volumeChart){ volumeChart.destroy(); volumeChart=null; }
  volumeChart = new Chart(ctx, {
    type:'bar',
    data:{ labels, datasets:[{label:"Weekly Volume (lbs × reps)", data}]},
    options:{ responsive:true, scales:{ y:{ beginAtZero:true } } }
  });
}

// ---------- Nutrition ----------
$("#nu-date").value = todayISO();
$("#add-nu").addEventListener("click", ()=>{
  const date = $("#nu-date").value || todayISO();
  const calories = Number($("#nu-calories").value||0);
  const protein = Number($("#nu-protein").value||0);
  const carbs = Number($("#nu-carbs").value||0);
  const fat = Number($("#nu-fat").value||0);
  state.nutrition = state.nutrition.filter(n=> n.date!==date); // one per day
  state.nutrition.push({date, calories, protein, carbs, fat});
  state.nutrition.sort((a,b)=> a.date.localeCompare(b.date));
  store.save();
  drawCalorieChart();
  drawMacroChart();
  $("#nu-calories").value = $("#nu-protein").value = $("#nu-carbs").value = $("#nu-fat").value = "";
});

let calChart=null, macroChart=null;
function drawCalorieChart(){
  const ctx = $("#chart-calories").getContext("2d");
  const labels = state.nutrition.map(n=>n.date);
  const data = state.nutrition.map(n=>n.calories);
  if(calChart){ calChart.destroy(); calChart=null; }
  calChart = new Chart(ctx, { type:'line', data:{ labels, datasets:[{label:"Calories", data}] }, options:{scales:{y:{beginAtZero:true}}} });
}
function drawMacroChart(){
  const ctx = $("#chart-macros").getContext("2d");
  const labels = state.nutrition.map(n=>n.date);
  const P = state.nutrition.map(n=>n.protein);
  const C = state.nutrition.map(n=>n.carbs);
  const F = state.nutrition.map(n=>n.fat);
  if(macroChart){ macroChart.destroy(); macroChart=null; }
  macroChart = new Chart(ctx, {
    type:'bar',
    data:{ labels, datasets:[
      {label:"Protein (g)", data:P, stack:'m'},
      {label:"Carbs (g)", data:C, stack:'m'},
      {label:"Fat (g)", data:F, stack:'m'}
    ]},
    options:{ responsive:true, scales:{ y:{ beginAtZero:true }, x:{ stacked:true }, yAxes:{ stacked:true } } }
  });
}

// ---------- Settings ----------
function renderCatalogEditor(){
  $("#catalog").value = JSON.stringify(state.catalog, null, 2);
}
renderCatalogEditor();

$("#save-catalog").addEventListener("click", ()=>{
  try{
    const val = JSON.parse($("#catalog").value);
    state.catalog = val;
    store.save();
    alert("Catalog saved.");
  }catch(err){
    alert("Invalid JSON. Changes not saved.");
  }
});

$("#reset-catalog").addEventListener("click", ()=>{
  if(confirm("Reset catalog to defaults?")){ state.catalog = defaultCatalog(); renderCatalogEditor(); store.save(); }
});

// Export / Import / Wipe
$("#export-data").addEventListener("click", ()=>{
  const blob = new Blob([JSON.stringify(state, null, 2)], {type:"application/json"});
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = "fitlog-data.json"; a.click();
  URL.revokeObjectURL(url);
});
$("#import-data").addEventListener("click", ()=>{
  const f = $("#import-file").files[0];
  if(!f) return alert("Choose a file first.");
  const reader = new FileReader();
  reader.onload = e => {
    try{
      const obj = JSON.parse(e.target.result);
      state = obj; store.save();
      renderRecentWorkouts(); renderSuggestions(); drawVolumeChart(); drawCalorieChart(); drawMacroChart(); renderCatalogEditor();
      alert("Imported.");
    }catch{ alert("Invalid file."); }
  };
  reader.readAsText(f);
});
$("#wipe-all").addEventListener("click", ()=>{
  if(confirm("This will erase all local data. Continue?")){
    localStorage.removeItem(store.key);
    state = store.all;
    renderRecentWorkouts(); renderSuggestions(); drawVolumeChart(); drawCalorieChart(); drawMacroChart(); renderCatalogEditor();
  }
});

// Init
renderRecentWorkouts();
renderSuggestions();

