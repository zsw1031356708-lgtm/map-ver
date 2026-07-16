import { useState, useEffect, useRef, Component } from "react";
import * as Exifr from "exifr";

// ─── Location helpers ─────────────────────────────────────────────────────────
async function getExifData(file) {
  try {
    const exif = await Exifr.parse(file, { gps: true, pick: ["DateTimeOriginal", "CreateDate"] });
    const gps = exif?.latitude ? { latitude: exif.latitude, longitude: exif.longitude } : await Exifr.gps(file);
    const takenAt = exif?.DateTimeOriginal || exif?.CreateDate || null;

    let location = null;
    if (gps?.latitude) {
      try {
        const res = await fetch(`https://nominatim.openstreetmap.org/reverse?lat=${gps.latitude}&lon=${gps.longitude}&format=json&zoom=17&addressdetails=1&namedetails=1`, {
          headers: { "Accept-Language": "zh-CN,en" }
        });
        const data = await res.json();
        const a = data.address || {};
        // prioritise actual museum/gallery, not cafes or shops
        const museum = (data.type === "museum" || data.type === "art_gallery" || a.historic === "museum")
          ? (data.namedetails?.name || data.display_name?.split(",")[0] || "")
          : "";
        const city = a.city || a.town || a.village || a.county || "";
        // deduplicate country (nominatim sometimes returns zh+traditional)
        const country = (a.country || "").split(";")[0].trim();
        const place = museum || city;
        location = { lat: gps.latitude, lng: gps.longitude, label: [place, country].filter(Boolean).join(", "), museum: museum || null };
      } catch { /* no geocoding */ }
    }
    return { location, takenAt: takenAt ? new Date(takenAt).getTime() : null };
  } catch { return { location: null, takenAt: null }; }
}

// keep old name for compat
async function getExifLocation(file) {
  const { location } = await getExifData(file);
  return location;
}

async function getCurrentLocation() {
  return new Promise((resolve) => {
    if (!navigator.geolocation) { resolve(null); return; }
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        try {
          const { latitude: lat, longitude: lng } = pos.coords;
          const res = await fetch(`https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lng}&format=json&zoom=17&addressdetails=1&namedetails=1`, {
            headers: { "Accept-Language": "zh-CN,en" }
          });
          const data = await res.json();
          const a = data.address || {};
          const museum = (data.type === "museum" || data.type === "art_gallery")
            ? (data.display_name?.split(",")[0] || "") : "";
          const city = a.city || a.town || a.village || a.county || "";
          const country = (a.country || "").split(";")[0].trim();
          const place = museum || city;
          resolve({ lat, lng, label: [place, country].filter(Boolean).join(", "), museum: museum || null });
        } catch { resolve(null); }
      },
      () => resolve(null),
      { timeout: 5000 }
    );
  });
}

class ErrorBoundary extends Component {
  constructor(props) { super(props); this.state = { error: null }; }
  static getDerivedStateFromError(e) { return { error: e }; }
  render() {
    if (this.state.error) return (
      <div style={{ padding:40, fontFamily:"Georgia, serif", color:"#C17B4E", maxWidth:430, margin:"0 auto" }}>
        <h2 style={{ marginBottom:12 }}>Something went wrong</h2>
        <p style={{ fontSize:13, color:"#666", marginBottom:20 }}>{this.state.error.message}</p>
        <button onClick={()=>{ localStorage.removeItem("artlog_v3"); window.location.reload(); }}
          style={{ background:"#1A1714", color:"#FAF8F5", border:"none", borderRadius:10, padding:"10px 20px", cursor:"pointer", fontFamily:"Georgia, serif" }}>
          Reset & reload
        </button>
      </div>
    );
    return this.props.children;
  }
}

// ─── Storage ──────────────────────────────────────────────────────────────────
const LS_KEY = "artlog_v3";
const LS_LANG = "artlog_lang";
const LS_CODE = "artlog_sync_code";
const loadEntries = () => { try { return JSON.parse(localStorage.getItem(LS_KEY)) || []; } catch { return []; } };
const saveEntries = (e) => {
  try { localStorage.setItem(LS_KEY, JSON.stringify(e)); }
  catch(err) {
    // quota exceeded — drop photos from oldest entries and retry
    if (err.name === "QuotaExceededError") {
      try {
        const trimmed = e.map((entry, i) => i < e.length - 3 ? {...entry, photo: null} : entry);
        localStorage.setItem(LS_KEY, JSON.stringify(trimmed));
      } catch { /* give up silently */ }
    }
  }
};
const loadLang = () => localStorage.getItem(LS_LANG) || "zh";
const saveLang = (l) => localStorage.setItem(LS_LANG, l);
const loadCode = () => localStorage.getItem(LS_CODE) || "";
const saveCode = (code) => localStorage.setItem(LS_CODE, code);

const API = "/api/sync";

async function kvLoad(code) {
  try {
    const res = await fetch(`${API}?code=${encodeURIComponent(code)}`);
    const entries = await res.json();
    if (!Array.isArray(entries)) return null;
    // fetch photos in parallel
    const withPhotos = await Promise.all(entries.map(async (entry) => {
      if (entry.photo) return entry; // already has photo (legacy)
      try {
        const pRes = await fetch(`${API}?code=${encodeURIComponent(code)}&photo=${entry.id}`);
        const photo = await pRes.json();
        return { ...entry, photo: photo || null };
      } catch { return entry; }
    }));
    return withPhotos;
  } catch { return null; }
}

async function kvSave(code, entries) {
  try {
    await fetch(`${API}?code=${encodeURIComponent(code)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(entries),
    });
  } catch { /* silent */ }
}

// ─── Design tokens ────────────────────────────────────────────────────────────
const c = {
  bg: "#FAF8F5", border: "#EDE9E3",
  ink: "#1A1714", muted: "#9A9590", faint: "#F0EDE8",
};

const TYPE_META = {
  emotional:    { icon:"🫀", color:"#C17B4E", bg:"#FDF3EC", border:"#E8C9AF" },
  experiential: { icon:"🔗", color:"#5B7FA6", bg:"#EDF3FA", border:"#B3CDED" },
  knowledge:    { icon:"🔍", color:"#6D9E7A", bg:"#EDF7F0", border:"#B3D9BE" },
};

// ─── i18n ─────────────────────────────────────────────────────────────────────
const I18N = {
  zh: {
    appSubtitle: "个人艺术记录",
    encounters: (n) => `${n} 次相遇`,
    noEntries: "还没有记录。\n开始添加你的第一次相遇。",
    toggleRecent: "最近", toggleType: "按类型", toggleTag: "按标签",
    stepOf: (s,t) => `第 ${s} 步 / 共 ${t} 步`,
    step1Title: "添加照片", step2Title: "这幅作品让你感受到什么？", step3Title: "预览与保存",
    tapToAdd: "点击添加照片", fromRoll: "从相册选取", changePhoto: "更换",
    continue: "继续 →", preview: "预览 →", saveBtn: "保存到记录库 ✦", editBtn: "编辑",
    layer1Label: "它让你感受到什么？",
    suggestedLabel: "推荐延伸 →", otherWay: "或者换个方向 →", whatNext: "接下来？",
    changeFeelingBtn: "← 更换感受词",
    changeDirectionBtn: "← 更换方向",
    editUnitBtn: "编辑", removeUnitBtn: "删除",
    addAnotherBtn: "+ 再加一句关于这幅作品的感受",
    orTypeOwn: "或者自己输入…",
    typeMore: "具体说说…",
    similarFeeling: "相似感受", similarTheme: "相似主题",
    deleteEntry: "删除记录",
    typeLabels: { emotional:"情感", experiential:"联想", knowledge:"探索" },
    feelingWords: [
      { word:"好奇",     branch:"knowledge" },
      { word:"困惑",     branch:"knowledge" },
      { word:"想了解",   branch:"knowledge" },
      { word:"熟悉",     branch:"experiential" },
      { word:"想念",     branch:"experiential" },
      { word:"似曾相识", branch:"experiential" },
      { word:"震撼",     branch:"formal" },
      { word:"宁静",     branch:"formal" },
      { word:"压迫感",   branch:"formal" },
      { word:"细腻",     branch:"formal" },
      { word:"温暖",     branch:"formal" },
      { word:"说不清楚", branch:"open" },
    ],
    branches: {
      knowledge:    { label:"我想了解", sentence:(b)=>`我想了解${b||"___"}`, words:["背后的故事","光影与技法","艺术家","风格与流派","为什么在这里展出","文化背景"], inferredType:"knowledge" },
      experiential: { label:"它让我想到", sentence:(b)=>`它让我想到${b||"___"}`, words:["去过的某个地方","认识的某个人","过去的某种感觉","某部电影的场景","另一幅作品","当时在做的事"], inferredType:"experiential" },
      formal:       { label:"也许是因为它的", sentence:(b)=>`也许是因为它的${b||"___"}`, words:["光影","构图","笔触","颜色","氛围","规模·尺寸"], inferredType:"emotional" },
      open:         { label:"也许是因为它的", sentence:(b)=>`也许是因为它的${b||"___"}`, words:["光影","构图","笔触","颜色","氛围","规模·尺寸"], inferredType:"emotional" },
    },
    allBranches: [
      { key:"formal",       icon:"✦", label:"也许是因为它的 ___" },
      { key:"experiential", icon:"🔗", label:"它让我想到 ___" },
      { key:"knowledge",    icon:"🔍", label:"我想了解 ___" },
    ],
    sentencePrefix: "这幅作品让我感到",
  },
  en: {
    appSubtitle: "personal art library",
    encounters: (n) => `${n} encounter${n!==1?"s":""}`,
    noEntries: "No encounters yet.\nStart by adding your first.",
    toggleRecent: "Recent", toggleType: "By type", toggleTag: "By tag",
    stepOf: (s,t) => `Step ${s} of ${t}`,
    step1Title: "Add a photo", step2Title: "What did this work do to you?", step3Title: "Review & save",
    tapToAdd: "Tap to add a photo", fromRoll: "from your camera roll", changePhoto: "Change",
    continue: "Continue →", preview: "Preview →", saveBtn: "Save to library ✦", editBtn: "Edit",
    layer1Label: "How did it make you feel?",
    suggestedLabel: "Suggested →", otherWay: "Or go another way →", whatNext: "What comes next?",
    changeFeelingBtn: "← Change feeling",
    changeDirectionBtn: "← Change direction",
    editUnitBtn: "Edit", removeUnitBtn: "Remove",
    addAnotherBtn: "+ Add another sentence about this work",
    orTypeOwn: "or type your own…",
    typeMore: "Tell me more…",
    similarFeeling: "similar feeling", similarTheme: "similar theme",
    deleteEntry: "Delete entry",
    typeLabels: { emotional:"Emotional", experiential:"Experiential", knowledge:"Knowledge" },
    feelingWords: [
      { word:"curious",       branch:"knowledge" },
      { word:"puzzled",       branch:"knowledge" },
      { word:"intrigued",     branch:"knowledge" },
      { word:"familiar",      branch:"experiential" },
      { word:"nostalgic",     branch:"experiential" },
      { word:"reminded",      branch:"experiential" },
      { word:"overwhelmed",   branch:"formal" },
      { word:"calm",          branch:"formal" },
      { word:"unsettled",     branch:"formal" },
      { word:"moved",         branch:"formal" },
      { word:"warm",          branch:"formal" },
      { word:"hard to say",   branch:"open" },
    ],
    branches: {
      knowledge:    { label:"I want to know more about", sentence:(b)=>`I want to know more about ${b||"___"}`, words:["the story behind it","light & technique","the artist","this style & movement","why it's here","the cultural context"], inferredType:"knowledge" },
      experiential: { label:"It reminded me of",         sentence:(b)=>`It reminded me of ${b||"___"}`,         words:["a place I've been","a person I know","a feeling from the past","a scene from a film","another artwork","something I was working on"], inferredType:"experiential" },
      formal:       { label:"Maybe because of its",      sentence:(b)=>`Maybe because of its ${b||"___"}`,      words:["lighting","composition","brushwork","colour","atmosphere","scale"], inferredType:"emotional" },
      open:         { label:"Maybe because of its",      sentence:(b)=>`Maybe because of its ${b||"___"}`,      words:["lighting","composition","brushwork","colour","atmosphere","scale"], inferredType:"emotional" },
    },
    allBranches: [
      { key:"formal",       icon:"✦", label:"Maybe because of its ___" },
      { key:"experiential", icon:"🔗", label:"It reminded me of ___" },
      { key:"knowledge",    icon:"🔍", label:"I want to know more about ___" },
    ],
    sentencePrefix: "This work made me feel",
  },
  nl: {
    appSubtitle: "persoonlijke kunstbibliotheek",
    encounters: (n) => `${n} ontmoeting${n!==1?"en":""}`,
    noEntries: "Nog geen ontmoetingen.\nVoeg je eerste toe.",
    toggleRecent: "Recent", toggleType: "Op type", toggleTag: "Op label",
    stepOf: (s,t) => `Stap ${s} van ${t}`,
    step1Title: "Voeg een foto toe", step2Title: "Wat deed dit werk met je?", step3Title: "Bekijk & sla op",
    tapToAdd: "Tik om een foto toe te voegen", fromRoll: "uit je fotobibliotheek", changePhoto: "Wijzig",
    continue: "Doorgaan →", preview: "Voorbeeldweergave →", saveBtn: "Opslaan in bibliotheek ✦", editBtn: "Bewerken",
    layer1Label: "Welk gevoel gaf het je?",
    suggestedLabel: "Aanbevolen →", otherWay: "Of een andere richting →", whatNext: "Wat komt daarna?",
    changeFeelingBtn: "← Ander gevoel",
    changeDirectionBtn: "← Andere richting",
    editUnitBtn: "Bewerken", removeUnitBtn: "Verwijderen",
    addAnotherBtn: "+ Voeg nog een zin toe over dit werk",
    orTypeOwn: "of typ zelf…",
    typeMore: "Vertel meer…",
    similarFeeling: "vergelijkbaar gevoel", similarTheme: "vergelijkbaar thema",
    deleteEntry: "Verwijder opname",
    typeLabels: { emotional:"Emotioneel", experiential:"Ervarend", knowledge:"Kennisgedreven" },
    feelingWords: [
      { word:"nieuwsgierig",   branch:"knowledge" },
      { word:"verward",        branch:"knowledge" },
      { word:"gefascineerd",   branch:"knowledge" },
      { word:"vertrouwd",      branch:"experiential" },
      { word:"nostalgisch",    branch:"experiential" },
      { word:"herinnerd",      branch:"experiential" },
      { word:"overweldigd",    branch:"formal" },
      { word:"rustig",         branch:"formal" },
      { word:"onrustig",       branch:"formal" },
      { word:"ontroerd",       branch:"formal" },
      { word:"warm",           branch:"formal" },
      { word:"moeilijk te zeggen", branch:"open" },
    ],
    branches: {
      knowledge:    { label:"Ik wil meer weten over", sentence:(b)=>`Ik wil meer weten over ${b||"___"}`, words:["het verhaal erachter","licht & techniek","de kunstenaar","deze stijl & stroming","waarom het hier hangt","de culturele context"], inferredType:"knowledge" },
      experiential: { label:"Het deed me denken aan", sentence:(b)=>`Het deed me denken aan ${b||"___"}`, words:["een plek die ik ken","iemand die ik ken","een gevoel uit het verleden","een scène uit een film","een ander kunstwerk","iets waar ik mee bezig was"], inferredType:"experiential" },
      formal:       { label:"Misschien vanwege het",  sentence:(b)=>`Misschien vanwege het ${b||"___"}`,  words:["lichtval","compositie","penseelwerk","kleur","sfeer","schaal"], inferredType:"emotional" },
      open:         { label:"Misschien vanwege het",  sentence:(b)=>`Misschien vanwege het ${b||"___"}`,  words:["lichtval","compositie","penseelwerk","kleur","sfeer","schaal"], inferredType:"emotional" },
    },
    allBranches: [
      { key:"formal",       icon:"✦", label:"Misschien vanwege het ___" },
      { key:"experiential", icon:"🔗", label:"Het deed me denken aan ___" },
      { key:"knowledge",    icon:"🔍", label:"Ik wil meer weten over ___" },
    ],
    sentencePrefix: "Dit werk gaf me het gevoel",
  },
};

const LANGS = [
  { code:"zh", label:"中文" },
  { code:"en", label:"EN" },
  { code:"nl", label:"NL" },
];

const fmt = (ts) => new Date(ts).toLocaleDateString("en-GB", { day:"numeric", month:"short", year:"numeric" });

function inferType(sentences, t) {
  const branches = sentences.map(s => {
    const b = s.branch || t.feelingWords.find(f=>f.word===s.feelingWord)?.branch || (s.feelingFree ? "open" : null);
    return t.branches[b]?.inferredType || "emotional";
  });
  const counts = branches.reduce((acc,tp)=>{ acc[tp]=(acc[tp]||0)+1; return acc; }, {});
  return Object.entries(counts).sort((a,b)=>b[1]-a[1])[0]?.[0] || "emotional";
}

function buildNoteText(sentences, t) {
  if (!sentences || !t) return "";
  return sentences.map(u => {
    try {
      const fw = u.feelingWord || u.feelingFree || "";
      const activeBranch = u.branch || t.feelingWords?.find(f=>f.word===fw)?.branch || (u.feelingFree ? "open" : null);
      const branchDef = activeBranch ? t.branches?.[activeBranch] : null;
      const chipPart = (u.branchWords || []).join(" · ");
      const freePart = u.branchFree?.trim() || "";
      const fill = chipPart && freePart ? chipPart + " · " + freePart : chipPart || freePart;
      const line1 = `${(t.sentencePrefix || "").trimEnd()} ${fw || "___"}`;
      const line2 = branchDef && fill ? branchDef.sentence(fill) : "";
      return [line1, line2].filter(Boolean).join("\n");
    } catch(e) { return ""; }
  }).filter(Boolean).join("\n\n");
}

// ─── Museum identification via AI ────────────────────────────────────────────
async function identifyMuseum(imageBase64) {
  try {
    const res = await fetch("https://oldver.zsw1031356708.workers.dev", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "claude-sonnet-4-6",
        max_tokens: 200,
        messages: [{ role: "user", content: [
          { type: "image", source: { type: "base64", media_type: "image/jpeg", data: imageBase64.replace(/^data:image\/\w+;base64,/, "") } },
          { type: "text", text: `Look at this artwork photo. If you can identify which museum or gallery this artwork belongs to, return ONLY a JSON object. If you cannot identify the museum with confidence, return {"museum": null}.

Return format:
{"museum": "Musée d'Orsay", "city": "Paris", "country": "France"}

No markdown, no explanation, just JSON.` }
        ]}]
      })
    });
    const data = await res.json();
    const text = data.content?.find(b => b.type === "text")?.text || "{}";
    const parsed = JSON.parse(text.replace(/```json|```/g, "").trim());
    if (!parsed.museum) return null;
    const label = [parsed.museum, parsed.country].filter(Boolean).join(", ");
    return { label, museum: parsed.museum, city: parsed.city || "", country: parsed.country || "", lat: null, lng: null };
  } catch { return null; }
}

// ─── Artwork identification ───────────────────────────────────────────────────
async function identifyArtwork(imageBase64) {
  try {
    const res = await fetch("https://oldver.zsw1031356708.workers.dev", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "claude-sonnet-4-6",
        max_tokens: 200,
        messages: [{ role: "user", content: [
          { type: "image", source: { type: "base64", media_type: "image/jpeg", data: imageBase64.replace(/^data:image\/\w+;base64,/, "") } },
          { type: "text", text: `Look at this image. If you can identify a specific artwork in a museum, return ONLY this JSON (no markdown):
{"artwork":"artwork title","artist":"artist name","museum":"museum name","city":"city","country":"country"}
If you cannot confidently identify a specific museum artwork, return ONLY: {"artwork":null}` }
        ]}]
      })
    });
    const data = await res.json();
    const text = data.content?.find(b => b.type === "text")?.text || "{}";
    const result = JSON.parse(text.replace(/```json|```/g, "").trim());
    if (!result.artwork || !result.museum) return null;
    return result;
  } catch { return null; }
}

// ─── Silent AI analysis ───────────────────────────────────────────────────────
async function analyzeImage(imageBase64, lang) {
  const langExamples = {
    zh: `中文回答。模仿这种口语化、简短的风格——就像真人说出来的：
feelingWords示例：好奇、温暖、有点压抑、说不清楚、莫名感动、轻松
formalWords示例：那个光、颜色对比、笔触很重、画面很满、很空旷
experientialWords示例：小时候、奶奶家、某部电影、某个傍晚`,
    nl: `Antwoord in het Nederlands. Gebruik korte, informele stijl — zoals iemand het zou zeggen:
feelingWords voorbeelden: nieuwsgierig, warm, onrustig, moeilijk te zeggen, ontroerd
formalWords voorbeelden: dat licht, de kleuren, heel vol, heel leeg, die textuur
experientialWords voorbeelden: vroeger, oma thuis, een film, een bepaalde avond`,
    en: `Reply in English. Casual, short style — like someone actually talking:
feelingWords examples: curious, warm, kind of heavy, hard to explain, weirdly moved
formalWords examples: that light, the colours, very dense, very empty, rough texture
experientialWords examples: childhood, a film I saw, a specific evening, someone I know`,
  };
  const hint = langExamples[lang] || langExamples.en;
  const prompt = "You are helping a museum visitor jot down how an artwork made them feel.\nLook at this artwork. Suggest a few words a regular person — not an art critic — would naturally use.\n" + hint + "\n\nReturn ONLY valid JSON, no markdown:\n{\"feelingWords\":[\"w1\",\"w2\",\"w3\"],\"formalWords\":[\"w1\",\"w2\",\"w3\"],\"experientialWords\":[\"w1\",\"w2\"]}\n\nRules: sound like a person talking not a museum label. Specific to what you see in THIS image.";

  try {
    const res = await fetch("https://oldver.zsw1031356708.workers.dev", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "claude-sonnet-4-6",
        max_tokens: 300,
        messages: [{ role:"user", content:[
          { type:"image", source:{ type:"base64", media_type:"image/jpeg", data: imageBase64.replace(/^data:image\/\w+;base64,/,"") } },
          { type:"text", text: prompt }
        ]}]
      })
    });
    const data = await res.json();
    const text = data.content?.find(b=>b.type==="text")?.text || "{}";
    return JSON.parse(text.replace(/```json|```/g,"").trim());
  } catch { return null; }
}

// ─── Language switcher ────────────────────────────────────────────────────────
function LangToggle({ lang, setLang }) {
  return (
    <div style={{ display:"flex", gap:2, background:c.faint, borderRadius:8, padding:2 }}>
      {LANGS.map(l => (
        <button key={l.code} onClick={()=>{ setLang(l.code); saveLang(l.code); }} style={{
          padding:"4px 8px", borderRadius:6, border:"none",
          background: lang===l.code ? "#FFF" : "transparent",
          color: lang===l.code ? c.ink : c.muted,
          fontSize:11, fontFamily:"'EB Garamond', Georgia, serif",
          fontWeight: lang===l.code ? 700 : 400,
          cursor:"pointer", transition:"all 0.15s",
          boxShadow: lang===l.code ? "0 1px 3px rgba(0,0,0,0.08)" : "none",
        }}>{l.label}</button>
      ))}
    </div>
  );
}

// ─── Chip ─────────────────────────────────────────────────────────────────────
function Chip({ label, selected, onToggle, color="#C17B4E", subtle }) {
  return (
    <button onClick={onToggle} style={{
      padding: subtle ? "5px 11px" : "7px 14px", borderRadius:20,
      fontSize: subtle ? 12 : 14, fontFamily:"'EB Garamond', Georgia, serif",
      border:`1.5px solid ${selected ? color : "#DDD8D0"}`,
      background: selected ? color+"18" : "#FFF",
      color: selected ? color : "#4A4540",
      cursor:"pointer", transition:"all 0.15s", fontWeight: selected ? 600 : 400,
    }}>{label}</button>
  );
}

// ─── IME-safe free input ──────────────────────────────────────────────────────
function FreeInput({ value, onChange, placeholder }) {
  const composing = useRef(false);
  const [local, setLocal] = useState(value);
  useEffect(() => { setLocal(value); }, [value]);
  return (
    <input
      value={local}
      onChange={e => { setLocal(e.target.value); if (!composing.current) onChange(e.target.value); }}
      onCompositionStart={() => { composing.current = true; }}
      onCompositionEnd={e => { composing.current = false; onChange(e.target.value); }}
      placeholder={placeholder}
      style={{ width:"100%", border:"none", borderBottom:`1px solid #EDE9E3`, background:"transparent", fontSize:13, fontFamily:"'EB Garamond', Georgia, serif", fontStyle:"italic", color:"#1A1714", padding:"6px 2px", outline:"none" }}
    />
  );
}

// ─── Sentence Unit ────────────────────────────────────────────────────────────
function SentenceUnit({ unit, onChange, onRemove, isOnly, t, aiWords }) {
  const { feelingWord, branch, branchWords=[], branchFree="", feelingFree="" } = unit;
  const suggestedBranch = feelingWord ? (t.feelingWords.find(f=>f.word===feelingWord)?.branch || (feelingFree ? "open" : null)) : null;
  const activeBranch = branch || suggestedBranch;
  const branchDef = activeBranch ? t.branches[activeBranch] : null;
  const branchFill = branchWords.length > 0 ? (branchFree?.trim() ? branchWords.join(" · ") + " · " + branchFree.trim() : branchWords.join(" · ")) : (branchFree?.trim() || "");
  const displayFeeling = feelingWord || feelingFree;
  const toggleBranchWord = (w) => {
    const next = branchWords.includes(w) ? branchWords.filter(x=>x!==w) : [...branchWords, w];
    onChange({...unit, branch:activeBranch, branchWords:next});
  };

  // merge AI feeling words into preset list (deduplicated, AI words first)
  const aiFeeling = (aiWords?.feelingWords || []).filter(w => !t.feelingWords.find(f=>f.word===w));
  const allFeelingWords = [
    ...aiFeeling.map(w=>({ word:w, branch:"open" })),
    ...t.feelingWords,
  ];

  // merge AI words into branch fill words
  const getExtraWords = (bKey) => {
    if (bKey === "formal") return aiWords?.formalWords || [];
    if (bKey === "experiential") return aiWords?.experientialWords || [];
    return [];
  };

  return (
    <div style={{ background:"#FFF", borderRadius:14, border:`1.5px solid ${c.border}`, overflow:"hidden", marginBottom:12, boxShadow:"0 1px 6px rgba(26,23,20,0.05)" }}>
      {/* Sentence preview */}
      <div style={{ padding:"14px 16px 10px", borderBottom:`1px solid ${c.border}` }}>
        <p style={{ fontSize:16, fontStyle:"italic", fontFamily:"'EB Garamond', Georgia, serif", color:c.ink, lineHeight:1.8, margin:0, whiteSpace:"pre-line" }}>
          <span>{t.sentencePrefix} </span>
          <span style={{ borderBottom:`2px solid #C17B4E`, color:displayFeeling?"#C17B4E":c.muted, paddingBottom:1, fontWeight:displayFeeling?600:400 }}>
            {displayFeeling||"___"}
          </span>
          {branchDef && branchFill && (
            <span style={{ color:c.muted, fontSize:14 }}>
              {"\n"}{branchDef.sentence(branchFill)}
            </span>
          )}
        </p>
      </div>

      {/* Layer 1: pick feeling word */}
      {!displayFeeling && (
        <div style={{ padding:"12px 16px" }}>
          <p style={{ fontSize:11, color:c.muted, letterSpacing:"0.07em", textTransform:"uppercase", marginBottom:10, fontFamily:"'EB Garamond', Georgia, serif" }}>{t.layer1Label}</p>
          <div style={{ display:"flex", flexWrap:"wrap", gap:7, marginBottom:10 }}>
            {allFeelingWords.map(f=>(
              <Chip key={f.word} label={f.word} selected={false} onToggle={()=>onChange({...unit, feelingWord:f.word, feelingFree:""})} color="#C17B4E" />
            ))}
          </div>
          <FreeInput
            value={feelingFree}
            onChange={val => onChange({...unit, feelingFree: val, feelingWord: null})}
            placeholder={t.orTypeOwn}
          />
        </div>
      )}

      {/* Layer 2: pick branch */}
      {displayFeeling && !branch && (
        <div style={{ padding:"12px 16px" }}>
          {suggestedBranch && (
            <div style={{ marginBottom:10 }}>
              <p style={{ fontSize:11, color:c.muted, letterSpacing:"0.07em", textTransform:"uppercase", marginBottom:8, fontFamily:"'EB Garamond', Georgia, serif" }}>{t.suggestedLabel}</p>
              <button onClick={()=>onChange({...unit,branch:suggestedBranch})} style={{ width:"100%", padding:"11px 14px", borderRadius:10, border:`2px solid #C17B4E`, background:"#FDF3EC", color:"#C17B4E", fontSize:14, fontFamily:"'EB Garamond', Georgia, serif", fontStyle:"italic", cursor:"pointer", textAlign:"left", fontWeight:600 }}>
                ✦ {t.allBranches.find(b=>b.key===suggestedBranch)?.label}
              </button>
            </div>
          )}
          <p style={{ fontSize:11, color:c.muted, letterSpacing:"0.07em", textTransform:"uppercase", marginBottom:8, fontFamily:"'EB Garamond', Georgia, serif" }}>
            {suggestedBranch ? t.otherWay : t.whatNext}
          </p>
          <div style={{ display:"flex", flexDirection:"column", gap:7 }}>
            {t.allBranches.filter(b=>b.key!==suggestedBranch).map(b=>(
              <button key={b.key} onClick={()=>onChange({...unit,branch:b.key})} style={{ padding:"10px 14px", borderRadius:10, border:`1.5px solid ${c.border}`, background:"#FFF", color:c.ink, fontSize:13, fontFamily:"'EB Garamond', Georgia, serif", fontStyle:"italic", cursor:"pointer", textAlign:"left" }}>
                {b.icon} {b.label}
              </button>
            ))}
          </div>
          <button onClick={()=>onChange({...unit,feelingWord:null,feelingFree:"",branch:null})} style={{ background:"none", border:"none", color:c.muted, fontSize:12, fontFamily:"'EB Garamond', Georgia, serif", cursor:"pointer", marginTop:10, textDecoration:"underline", fontStyle:"italic" }}>{t.changeFeelingBtn}</button>
        </div>
      )}

      {/* Layer 3: pick branch fill */}
      {displayFeeling && (branch||suggestedBranch) && (
        <div style={{ padding:"12px 16px" }}>
          <p style={{ fontSize:11, color:c.muted, letterSpacing:"0.07em", textTransform:"uppercase", marginBottom:10, fontFamily:"'EB Garamond', Georgia, serif" }}>{branchDef?.label}</p>
          <div style={{ display:"flex", flexWrap:"wrap", gap:7, marginBottom:10 }}>
            {[...getExtraWords(activeBranch), ...(branchDef?.words||[])].filter((w,i,arr)=>arr.indexOf(w)===i).slice(0,7).map(w=>(
              <Chip key={w} label={w} selected={branchWords.includes(w)}
                onToggle={()=>toggleBranchWord(w)}
                color={activeBranch==="knowledge"?"#6D9E7A":activeBranch==="experiential"?"#5B7FA6":"#C17B4E"}
                subtle />
            ))}
          </div>
          <input value={branchFree} onChange={e=>onChange({...unit,branch:activeBranch,branchFree:e.target.value})}
            placeholder={t.orTypeOwn}
            style={{ width:"100%", border:"none", borderBottom:`1px solid ${c.border}`, background:"transparent", fontSize:13, fontFamily:"'EB Garamond', Georgia, serif", fontStyle:"italic", color:c.ink, padding:"5px 2px", outline:"none" }} />
          <button onClick={()=>onChange({...unit,branch:null})} style={{ background:"none", border:"none", color:c.muted, fontSize:12, fontFamily:"'EB Garamond', Georgia, serif", cursor:"pointer", marginTop:8, textDecoration:"underline", fontStyle:"italic" }}>{t.changeDirectionBtn}</button>
        </div>
      )}

      {/* Complete bar — only when something filled */}
      {displayFeeling && branchFill && (
        <div style={{ padding:"8px 16px 10px", display:"flex", justifyContent:"space-between", borderTop:`1px solid ${c.border}`, marginTop:4 }}>
          <button onClick={()=>onChange({...unit,branchWords:[],branchFree:"",branch:null,feelingWord:null,feelingFree:""})} style={{ background:"none", border:"none", color:c.muted, fontSize:12, fontFamily:"'EB Garamond', Georgia, serif", cursor:"pointer", textDecoration:"underline", fontStyle:"italic" }}>{t.editUnitBtn}</button>
          {!isOnly && <button onClick={onRemove} style={{ background:"none", border:"none", color:"#C17B4E", fontSize:12, fontFamily:"'EB Garamond', Georgia, serif", cursor:"pointer", opacity:0.7 }}>{t.removeUnitBtn}</button>}
        </div>
      )}
    </div>
  );
}

// ─── Fill Step ────────────────────────────────────────────────────────────────
function FillStep({ sentences, setSentences, t, aiWords }) {
  const allComplete = sentences.length>0 && sentences.every(u=>(u.feelingWord||u.feelingFree)&&(u.branchWords?.length>0||u.branchFree?.trim()));
  return (
    <div style={{ padding:"16px 20px 0" }}>
      {sentences.map(unit=>(
        <SentenceUnit key={unit.id} unit={unit} t={t} aiWords={aiWords}
          onChange={next=>setSentences(prev=>prev.map(u=>u.id===unit.id?next:u))}
          onRemove={()=>setSentences(prev=>prev.filter(u=>u.id!==unit.id))}
          isOnly={sentences.length===1} />
      ))}
      {allComplete && (
        <button onClick={()=>setSentences(prev=>[...prev,{id:Date.now(),feelingWord:null,branch:null,branchWords:[],branchFree:"",feelingFree:""}])} style={{ width:"100%", padding:"11px", borderRadius:12, border:`1.5px dashed ${c.border}`, background:"transparent", color:c.muted, fontSize:13, fontFamily:"'EB Garamond', Georgia, serif", cursor:"pointer", fontStyle:"italic", marginBottom:4 }}>
          {t.addAnotherBtn}
        </button>
      )}
    </div>
  );
}

// ─── Compress image ───────────────────────────────────────────────────────────
function compressImage(file) {
  return new Promise((resolve) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const MAX = 800;
      const scale = Math.min(1, MAX / Math.max(img.width, img.height));
      const canvas = document.createElement("canvas");
      canvas.width = img.width * scale; canvas.height = img.height * scale;
      canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
      resolve(canvas.toDataURL("image/jpeg", 0.7));
      URL.revokeObjectURL(url);
    };
    img.src = url;
  });
}

// ─── Photo Picker ─────────────────────────────────────────────────────────────
function PhotoPicker({ photo, onPhoto, onLocation, onTakenAt, t }) {
  const galleryRef = useRef();
  const cameraRef = useRef();

  const onGalleryChange = async e => {
    const f = e.target.files?.[0]; if (!f) return;
    const [compressed, exif] = await Promise.all([compressImage(f), getExifData(f)]);
    onPhoto(compressed);
    if (exif.location && onLocation) onLocation(exif.location);
    if (exif.takenAt && onTakenAt) onTakenAt(exif.takenAt);
  };

  const onCameraChange = async e => {
    const f = e.target.files?.[0]; if (!f) return;
    const [compressed, loc] = await Promise.all([compressImage(f), getCurrentLocation()]);
    onPhoto(compressed);
    if (loc && onLocation) onLocation(loc);
    // camera = now, takenAt = current time
    if (onTakenAt) onTakenAt(Date.now());
  };

  return (
    <div style={{ padding:"16px 20px 0" }}>
      <input ref={galleryRef} type="file" accept="image/*" style={{ display:"none" }} onChange={onGalleryChange} />
      <input ref={cameraRef} type="file" accept="image/*" capture="environment" style={{ display:"none" }} onChange={onCameraChange} />
      {photo ? (
        <div style={{ position:"relative", borderRadius:14, overflow:"hidden" }}>
          <img src={photo} alt="" style={{ width:"100%", height:240, objectFit:"cover", display:"block" }} />
          <div style={{ position:"absolute", bottom:12, right:12, display:"flex", gap:8 }}>
            <button onClick={()=>galleryRef.current.click()} style={{ background:"rgba(0,0,0,0.6)", color:"#fff", border:"none", borderRadius:8, padding:"6px 12px", fontSize:12, cursor:"pointer", fontFamily:"'EB Garamond', Georgia, serif" }}>📁 {t.changePhoto}</button>
            <button onClick={()=>cameraRef.current.click()} style={{ background:"rgba(0,0,0,0.6)", color:"#fff", border:"none", borderRadius:8, padding:"6px 12px", fontSize:12, cursor:"pointer", fontFamily:"'EB Garamond', Georgia, serif" }}>📷</button>
          </div>
        </div>
      ) : (
        <div style={{ display:"flex", gap:10 }}>
          <button onClick={()=>galleryRef.current.click()} style={{ flex:1, height:180, borderRadius:14, border:"2px dashed #D8D3CB", background:"#F5F2EE", display:"flex", flexDirection:"column", alignItems:"center", justifyContent:"center", gap:8, cursor:"pointer", color:c.muted, fontFamily:"'EB Garamond', Georgia, serif" }}>
            <span style={{ fontSize:32 }}>🖼️</span>
            <span style={{ fontSize:13 }}>{t.fromRoll || "相册"}</span>
          </button>
          <button onClick={()=>cameraRef.current.click()} style={{ flex:1, height:180, borderRadius:14, border:"2px dashed #D8D3CB", background:"#F5F2EE", display:"flex", flexDirection:"column", alignItems:"center", justifyContent:"center", gap:8, cursor:"pointer", color:c.muted, fontFamily:"'EB Garamond', Georgia, serif" }}>
            <span style={{ fontSize:32 }}>📷</span>
            <span style={{ fontSize:13 }}>{t.tapToAdd || "拍照"}</span>
          </button>
        </div>
      )}
    </div>
  );
}

// ─── Batch Upload Sheet ────────────────────────────────────────────────────────
function BatchUploadSheet({ onClose, onSave, t }) {
  const ref = useRef();
  const [photos, setPhotos] = useState([]);
  const [loading, setLoading] = useState(false);

  const onChange = async e => {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;
    setLoading(true);
    const results = await Promise.all(files.map(async f => {
      const [photo, exif] = await Promise.all([compressImage(f), getExifData(f)]);
      return { photo, location: exif.location, takenAt: exif.takenAt };
    }));
    setPhotos(prev => [...prev, ...results]);
    setLoading(false);
  };

  const removePhoto = (i) => setPhotos(prev => prev.filter((_, idx) => idx !== i));
  const getPhoto = (p) => typeof p === "string" ? p : p.photo;

  const handleSave = () => {
    photos.forEach(item => {
      const photo = typeof item === "string" ? item : item.photo;
      const location = typeof item === "string" ? null : item.location;
      const takenAt = typeof item === "string" ? null : item.takenAt;
      onSave({
        id: Date.now().toString() + Math.random().toString(36).slice(2),
        photo,
        connectionType: null,
        noteText: "",
        sentences: [],
        chipsSelected: [],
        firstChip: null,
        date: takenAt || Date.now(),
        draft: true,
        location,
      });
    });
    onClose();
  };

  return (
    <div style={{ position:"fixed", inset:0, background:"rgba(26,23,20,0.5)", zIndex:50, display:"flex", alignItems:"flex-end", justifyContent:"center" }} onClick={e=>{ if(e.target===e.currentTarget) onClose(); }}>
      <div style={{ background:c.bg, width:"100%", maxWidth:430, borderRadius:"20px 20px 0 0", maxHeight:"92vh", overflowY:"auto", boxShadow:"0 -8px 40px rgba(0,0,0,0.18)", animation:"slideUp 0.25s ease" }}>
        <div style={{ width:36, height:4, background:"#D8D3CB", borderRadius:2, margin:"12px auto 0" }} />
        <div style={{ padding:"14px 20px 0", display:"flex", alignItems:"center", justifyContent:"space-between" }}>
          <div>
            <h2 style={{ fontFamily:"'Playfair Display', Georgia, serif", fontSize:20, fontWeight:700, color:c.ink, margin:0 }}>
              {t.batchUploadTitle || "批量上传 / Batch upload"}
            </h2>
            <p style={{ fontSize:12, color:c.muted, fontStyle:"italic", margin:"4px 0 0", fontFamily:"'EB Garamond', Georgia, serif" }}>
              {t.batchUploadDesc || "先上传图片，反思内容之后再填 / Upload now, add notes later"}
            </p>
          </div>
        </div>

        <div style={{ padding:"16px 20px 0" }}>
          <input ref={ref} type="file" accept="image/*" multiple style={{ display:"none" }} onChange={onChange} />

          {/* Photo grid */}
          {photos.length > 0 && (
            <div style={{ display:"grid", gridTemplateColumns:"repeat(3,1fr)", gap:8, marginBottom:12 }}>
              {photos.map((item, i) => (
                <div key={i} style={{ position:"relative", aspectRatio:"1", borderRadius:10, overflow:"hidden" }}>
                  <img src={typeof item==="string"?item:item.photo} alt="" style={{ width:"100%", height:"100%", objectFit:"cover", display:"block" }} />
                  <button onClick={()=>removePhoto(i)} style={{ position:"absolute", top:4, right:4, width:20, height:20, borderRadius:"50%", background:"rgba(26,23,20,0.7)", color:"#fff", border:"none", fontSize:12, cursor:"pointer", display:"flex", alignItems:"center", justifyContent:"center", lineHeight:1 }}>×</button>
                </div>
              ))}
              <button onClick={()=>ref.current.click()} style={{ aspectRatio:"1", borderRadius:10, border:"2px dashed #D8D3CB", background:"#F5F2EE", display:"flex", alignItems:"center", justifyContent:"center", cursor:"pointer", fontSize:24, color:c.muted }}>+</button>
            </div>
          )}

          {photos.length === 0 && (
            <button onClick={()=>ref.current.click()} style={{ width:"100%", height:180, borderRadius:14, border:"2px dashed #D8D3CB", background:"#F5F2EE", display:"flex", flexDirection:"column", alignItems:"center", justifyContent:"center", gap:10, cursor:"pointer", color:c.muted, fontFamily:"'EB Garamond', Georgia, serif", marginBottom:12 }}>
              <span style={{ fontSize:36 }}>📷</span>
              <span style={{ fontSize:14 }}>{t.tapToAdd || "选择图片"}</span>
              <span style={{ fontSize:12, opacity:0.7 }}>{t.batchHint || "可以多选 / Select multiple"}</span>
            </button>
          )}

          {loading && <p style={{ textAlign:"center", color:c.muted, fontSize:13, fontStyle:"italic", fontFamily:"'EB Garamond', Georgia, serif", marginBottom:12 }}>压缩中… / Compressing…</p>}

          <p style={{ fontSize:12, color:c.muted, fontStyle:"italic", fontFamily:"'EB Garamond', Georgia, serif", marginBottom:16, lineHeight:1.6 }}>
            {photos.length > 0 ? `已选 ${photos.length} 张 / ${photos.length} selected` : ""}
          </p>
        </div>

        <button onClick={handleSave} disabled={photos.length===0} style={{ display:"block", width:"calc(100% - 40px)", margin:"0 20px 0", padding:"14px", borderRadius:14, border:"none", background:photos.length>0?c.ink:"#D8D3CB", color:"#FAF8F5", fontSize:15, fontFamily:"'EB Garamond', Georgia, serif", fontWeight:600, cursor:photos.length>0?"pointer":"default" }}>
          {photos.length > 0 ? `保存 ${photos.length} 张到记录库 / Save ${photos.length} to library` : "请先选择图片 / Select images first"}
        </button>
        <button onClick={onClose} style={{ display:"block", width:"calc(100% - 40px)", margin:"10px 20px 20px", padding:"12px", borderRadius:14, border:"none", background:c.faint, color:"#5A5550", fontSize:14, fontFamily:"'EB Garamond', Georgia, serif", cursor:"pointer" }}>
          取消 / Cancel
        </button>
      </div>
    </div>
  );
}

// ─── Add Sheet ────────────────────────────────────────────────────────────────
function AddSheet({ onClose, onSave, t, lang, initialPhoto, initialSentences, editId }) {
  const [step, setStep] = useState(initialPhoto ? 2 : 1);
  const [photo, setPhoto] = useState(initialPhoto || null);
  const [sentences, setSentences] = useState(initialSentences || [{id:1,feelingWord:null,branch:null,branchWords:[],branchFree:"",feelingFree:""}]);
  const [aiWords, setAiWords] = useState(null);
  const [location, setLocation] = useState(null);
  const [takenAt, setTakenAt] = useState(null);
  const [artworkInfo, setArtworkInfo] = useState(null);
  const allComplete = sentences.length>0 && sentences.every(u=>(u.feelingWord||u.feelingFree)&&(u.branchWords?.length>0||u.branchFree?.trim()));

  // silent AI analysis when photo confirmed and moving to step 2
  // if starting at step 2 (draft edit), trigger AI analysis immediately
  useEffect(() => {
    if (initialPhoto && !aiWords) {
      analyzeImage(initialPhoto, lang).then(result => {
        if (result) setAiWords(result);
      });
      identifyArtwork(initialPhoto).then(info => {
        if (info?.museum) {
          const label = [info.museum, info.country].filter(Boolean).join(", ");
          setLocation(prev => prev || { label, museum: info.museum, artwork: info.artwork, artist: info.artist });
          setArtworkInfo(info);
        }
      });
    }
  }, []); // eslint-disable-line

  const goToStep2 = async () => {
    setStep(2);
    if (photo && !aiWords) {
      const [words, info] = await Promise.all([
        analyzeImage(photo, lang),
        identifyArtwork(photo),
      ]);
      if (words) setAiWords(words);
      if (info?.museum) {
        const label = [info.museum, info.country].filter(Boolean).join(", ");
        setLocation(prev => prev || { label, museum: info.museum, artwork: info.artwork, artist: info.artist });
        setArtworkInfo(info);
      }
    }
  };

  const handleSave = () => {
    const finalDate = editId ? undefined : (takenAt || Date.now());
    onSave({ id:Date.now().toString(), photo, connectionType:inferType(sentences,t), noteText:buildNoteText(sentences,t), sentences, chipsSelected:sentences.map(s=>s.feelingWord||s.feelingFree).filter(Boolean), firstChip:sentences[0]?.feelingWord||sentences[0]?.feelingFree||null, ...(finalDate !== undefined ? {date: finalDate} : {}), location, artworkInfo });
    onClose();
  };

  const Btn = ({onClick,disabled,children,secondary}) => (
    <button onClick={onClick} disabled={disabled} style={{ display:"block", width:"calc(100% - 40px)", margin:secondary?"10px 20px":"16px 20px 0", padding:"14px", borderRadius:14, border:"none", background:disabled?"#D8D3CB":secondary?c.faint:c.ink, color:disabled?"#FAF8F5":secondary?"#5A5550":"#FAF8F5", fontSize:15, fontFamily:"'EB Garamond', Georgia, serif", fontWeight:600, cursor:disabled?"default":"pointer" }}>
      {children}
    </button>
  );

  return (
    <div style={{ position:"fixed", inset:0, background:"rgba(26,23,20,0.5)", zIndex:50, display:"flex", alignItems:"flex-end", justifyContent:"center" }} onClick={e=>{ if(e.target===e.currentTarget)onClose(); }}>
      <div style={{ background:c.bg, width:"100%", maxWidth:430, borderRadius:"20px 20px 0 0", maxHeight:"92vh", overflowY:"auto", boxShadow:"0 -8px 40px rgba(0,0,0,0.18)", animation:"slideUp 0.25s ease" }}>
        <div style={{ width:36, height:4, background:"#D8D3CB", borderRadius:2, margin:"12px auto 0" }} />
        <div style={{ display:"flex", alignItems:"center", justifyContent:"space-between", padding:"14px 20px 0" }}>
          <div>
            <p style={{ fontSize:11, color:c.muted, letterSpacing:"0.08em", textTransform:"uppercase", fontFamily:"'EB Garamond', Georgia, serif", margin:0 }}>{t.stepOf(step,3)}</p>
            <h2 style={{ fontFamily:"'Playfair Display', Georgia, serif", fontSize:20, fontWeight:700, color:c.ink, margin:"2px 0 0" }}>
              {step===1&&t.step1Title}{step===2&&t.step2Title}{step===3&&t.step3Title}
            </h2>
          </div>
          {step>1 && <button onClick={()=>setStep(s=>s-1)} style={{ background:"none", border:"none", fontSize:22, color:c.muted, cursor:"pointer" }}>←</button>}
        </div>

        {step===1 && <>
          <PhotoPicker photo={photo} onPhoto={setPhoto} onLocation={setLocation} onTakenAt={setTakenAt} t={t} />
          <Btn onClick={goToStep2} disabled={!photo}>{t.continue}</Btn>
          {photo && (
            <>
              {(location || artworkInfo) && (
                <div style={{ margin:"8px 20px 0", padding:"10px 14px", background:c.faint, borderRadius:10 }}>
                  {artworkInfo?.artwork && (
                    <p style={{ fontSize:13, color:c.ink, fontFamily:"'EB Garamond', Georgia, serif", fontStyle:"italic", margin:"0 0 2px" }}>
                      ✦ {artworkInfo.artwork}{artworkInfo.artist ? ` — ${artworkInfo.artist}` : ""}
                    </p>
                  )}
                  {location?.label && (
                    <p style={{ fontSize:12, color:c.muted, fontFamily:"'EB Garamond', Georgia, serif", margin:0 }}>
                      📍 {location.label}
                    </p>
                  )}
                </div>
              )}
              <button onClick={()=>{
                onSave({ id:Date.now().toString(), photo, connectionType:null, noteText:"", sentences:[], chipsSelected:[], firstChip:null, date:takenAt||Date.now(), draft:true, location, artworkInfo });
                onClose();
              }} style={{ display:"block", width:"calc(100% - 40px)", margin:"8px 20px 0", padding:"12px", borderRadius:14, border:"none", background:c.faint, color:c.muted, fontSize:13, fontFamily:"'EB Garamond', Georgia, serif", cursor:"pointer", fontStyle:"italic" }}>
                {t.skipNotes||"跳过，先存图片 / Skip notes for now"}
              </button>
            </>
          )}
          <div style={{height:16}}/>
        </>}

        {step===2 && <>
          {photo && (
            <div style={{ margin:"12px 20px 0", borderRadius:12, overflow:"hidden", maxHeight:160, flexShrink:0, position:"relative" }}>
              <img src={photo} alt="" style={{ width:"100%", height:160, objectFit:"cover", display:"block" }} />
              <button onClick={()=>setStep(1)} style={{ position:"absolute", bottom:8, right:8, background:"rgba(26,23,20,0.65)", color:"#FAF8F5", border:"none", borderRadius:8, padding:"5px 12px", fontSize:11, cursor:"pointer", fontFamily:"'EB Garamond', Georgia, serif" }}>
                🔄 换图片
              </button>
            </div>
          )}
          <FillStep sentences={sentences} setSentences={setSentences} t={t} aiWords={aiWords} />
          <Btn onClick={()=>setStep(3)} disabled={!allComplete}>{t.preview}</Btn>
          <div style={{height:24}}/>
        </>}

        {step===3 && <>
          <div style={{ margin:"16px 20px 0", borderRadius:14, overflow:"hidden", border:`1px solid ${c.border}` }}>
            {photo && <img src={photo} alt="" style={{ width:"100%", height:200, objectFit:"cover", display:"block" }} />}
            <div style={{ padding:"14px 16px" }}>
              <p style={{ fontSize:12, color:c.muted, fontStyle:"italic", fontFamily:"'EB Garamond', Georgia, serif", marginBottom:12 }}>{fmt(Date.now())}</p>
              <p style={{ fontSize:15, lineHeight:1.9, color:c.ink, fontStyle:"italic", fontFamily:"'EB Garamond', Georgia, serif", whiteSpace:"pre-line", margin:0 }}>{buildNoteText(sentences,t)}</p>
            </div>
          </div>
          <Btn onClick={handleSave}>{t.saveBtn}</Btn>
          <Btn onClick={()=>setStep(2)} secondary>{t.editBtn}</Btn>
          <div style={{height:16}}/>
        </>}
      </div>
    </div>
  );
}

// ─── Entry Card ───────────────────────────────────────────────────────────────
function EntryCard({ entry, onTap, onLongPress, revealed, t }) {
  const T = TYPE_META[entry.connectionType]||TYPE_META.emotional;
  const TL = t.typeLabels;
  const pressRef = useRef();
  const [pressing,setPressing] = useState(false);
  const start=()=>{ setPressing(true); pressRef.current=setTimeout(()=>{ onLongPress(); setPressing(false); },600); };
  const end=()=>{ clearTimeout(pressRef.current); setPressing(false); };
  const firstLine=(entry.noteText||"").split("\n")[0]||"";
  const typeLabel = TL[entry.connectionType]||TL.emotional;

  return (
    <div onMouseDown={start} onMouseUp={end} onMouseLeave={end} onTouchStart={start} onTouchEnd={end} onTouchCancel={end} onClick={onTap}
      style={{ display:"flex", gap:14, padding:"14px 20px", borderBottom:`1px solid ${c.border}`, background:pressing?c.faint:revealed?T.bg:c.bg, cursor:"pointer", transition:"background 0.12s", position:"relative", boxShadow:revealed?`inset 0 0 0 2px ${T.color}`:"none", borderRadius:revealed?12:0, margin:revealed?"4px 8px":0 }}>
      {entry.photo
        ? <img src={entry.photo} alt="" style={{ width:72, height:72, borderRadius:10, objectFit:"cover", flexShrink:0 }} />
        : <div style={{ width:72, height:72, borderRadius:10, background:c.faint, flexShrink:0, display:"flex", alignItems:"center", justifyContent:"center", fontSize:28 }}>🖼️</div>
      }
      <div style={{ flex:1, minWidth:0, display:"flex", flexDirection:"column", justifyContent:"space-between" }}>
        <p style={{ fontSize:14, color:c.ink, lineHeight:1.5, overflow:"hidden", display:"-webkit-box", WebkitLineClamp:2, WebkitBoxOrient:"vertical", margin:"0 0 6px", fontFamily:"'EB Garamond', Georgia, serif", fontStyle:entry.draft?"normal":"italic", opacity:entry.draft?0.55:1 }}>
          {entry.draft ? (t.draftLabel||"未填写 · No notes yet") : firstLine}
        </p>
        <div style={{ display:"flex", alignItems:"center", gap:8 }}>
          {entry.draft ? (
            <span style={{ fontSize:10, fontWeight:700, letterSpacing:"0.05em", textTransform:"uppercase", padding:"2px 8px", borderRadius:20, background:"#F0EDE8", color:c.muted, border:"1px solid #D8D3CB", fontFamily:"'EB Garamond', Georgia, serif" }}>✏️ {t.draftBadge||"待填写"}</span>
          ) : (
            <span style={{ fontSize:10, fontWeight:700, letterSpacing:"0.05em", textTransform:"uppercase", padding:"2px 8px", borderRadius:20, background:T.bg, color:T.color, border:`1px solid ${T.border}`, fontFamily:"'EB Garamond', Georgia, serif" }}>{T.icon} {typeLabel}</span>
          )}
          <span style={{ fontSize:11, color:c.muted, fontStyle:"italic", fontFamily:"'EB Garamond', Georgia, serif" }}>{fmt(entry.date)}</span>
        </div>
      </div>
      {revealed && (
        <div style={{ position:"absolute", top:-10, right:12, background:T.color, color:"#fff", fontSize:10, padding:"2px 8px", borderRadius:10, fontFamily:"'EB Garamond', Georgia, serif", fontWeight:600 }}>
          {entry.connectionType==="emotional"?t.similarFeeling:t.similarTheme}
        </div>
      )}
    </div>
  );
}

// ─── Entry View ───────────────────────────────────────────────────────────────
function EntryView({ entry, onBack, onDelete, onEdit, onReplacePhoto, onEditLocation, t }) {
  const T = TYPE_META[entry.connectionType]||TYPE_META.emotional;
  const typeLabel = t.typeLabels[entry.connectionType]||t.typeLabels.emotional;
  return (
    <div style={{ background:c.bg, minHeight:"100vh" }}>
      <div style={{ display:"flex", alignItems:"center", justifyContent:"space-between", position:"sticky", top:0, background:c.bg, zIndex:10, borderBottom:`1px solid ${c.border}`, padding:"12px 20px" }}>
        <button onClick={onBack} style={{ background:"none", border:"none", fontSize:22, cursor:"pointer", color:c.ink }}>←</button>
        <span style={{ fontSize:11, fontWeight:700, letterSpacing:"0.05em", textTransform:"uppercase", padding:"3px 10px", borderRadius:20, background:T.bg, color:T.color, border:`1px solid ${T.border}`, fontFamily:"'EB Garamond', Georgia, serif" }}>{T.icon} {typeLabel}</span>
      </div>
      {entry.photo && (
        <div style={{ position:"relative" }}>
          <img src={entry.photo} alt="" style={{ width:"100%", maxHeight:360, objectFit:"cover", display:"block" }} />
          <label style={{ position:"absolute", bottom:12, right:12, background:"rgba(26,23,20,0.65)", color:"#FAF8F5", border:"none", borderRadius:8, padding:"6px 12px", fontSize:12, cursor:"pointer", fontFamily:"'EB Garamond', Georgia, serif" }}>
            🔄 换图片
            <input type="file" accept="image/*" style={{ display:"none" }} onChange={async e => {
              const f = e.target.files?.[0]; if (!f) return;
              const [compressed, exif] = await Promise.all([
                new Promise(res => { const img=new Image(); const url=URL.createObjectURL(f); img.onload=()=>{ const MAX=800; const scale=Math.min(1,MAX/Math.max(img.width,img.height)); const canvas=document.createElement("canvas"); canvas.width=img.width*scale; canvas.height=img.height*scale; canvas.getContext("2d").drawImage(img,0,0,canvas.width,canvas.height); res(canvas.toDataURL("image/jpeg",0.7)); URL.revokeObjectURL(url); }; img.src=url; }),
                getExifData(f)
              ]);
              onReplacePhoto(entry.id, compressed, exif.location, exif.takenAt);
            }} />
          </label>
        </div>
      )}
      <div style={{ padding:"20px 20px 60px" }}>
        <p style={{ fontSize:18, lineHeight:1.9, color:c.ink, fontStyle:"italic", fontFamily:"'EB Garamond', Georgia, serif", whiteSpace:"pre-line", marginBottom:20 }}>{entry.noteText||""}</p>
        <div style={{ fontSize:12, color:c.muted, fontFamily:"'EB Garamond', Georgia, serif", lineHeight:2 }}>
          <div>📅 {fmt(entry.date)}</div>
          {entry.location?.label && <div style={{ marginTop:4 }}>📍 {entry.location.label}</div>}
          {entry.artworkInfo?.artwork && (
            <div style={{ marginTop:4, fontStyle:"italic" }}>✦ {entry.artworkInfo.artwork}{entry.artworkInfo.artist ? ` — ${entry.artworkInfo.artist}` : ""}</div>
          )}
          <button onClick={()=>onEditLocation(entry.id, entry.location?.label||"")} style={{ marginTop:8, background:"none", border:"none", color:c.muted, fontSize:12, fontFamily:"'EB Garamond', Georgia, serif", cursor:"pointer", textDecoration:"underline", fontStyle:"italic", padding:0 }}>
            ✏️ {entry.location?.label ? "修改地址" : "添加地址"}
          </button>
        </div>
        {(entry.chipsSelected||[]).length>0 && (
          <div style={{ marginTop:16, display:"flex", flexWrap:"wrap", gap:6 }}>
            {entry.chipsSelected.map((ch,i)=>(
              <span key={i} style={{ fontSize:12, padding:"3px 10px", borderRadius:20, background:T.bg, color:T.color, border:`1px solid ${T.border}`, fontFamily:"'EB Garamond', Georgia, serif" }}>{ch}</span>
            ))}
          </div>
        )}
        <button onClick={onEdit} style={{ marginTop:40, width:"100%", background:"#F0EDE8", border:"none", borderRadius:10, padding:"12px", color:"#1A1714", fontSize:13, cursor:"pointer", fontFamily:"'EB Garamond', Georgia, serif", fontWeight:600, marginBottom:10, display:"block" }}>
          ✏️ {t.editEntry||"编辑记录 / Edit entry"}
        </button>
        <button onClick={()=>{ onDelete(entry.id); onBack(); }} style={{ width:"100%", background:"none", border:`1px solid ${c.border}`, borderRadius:10, padding:"12px", color:"#C17B4E", fontSize:13, cursor:"pointer", fontFamily:"'EB Garamond', Georgia, serif" }}>
          {t.deleteEntry}
        </button>
      </div>
    </div>
  );
}

// ─── Library ──────────────────────────────────────────────────────────────────
function Library({ entries, onAdd, onBatch, onView, onEdit, onDelete, onSwitchAccount, lang, setLang, t }) {
  const [viewMode,setViewMode] = useState("recent");
  const [reveal,setReveal] = useState(null);
  const sorted = [...entries].sort((a,b)=>b.date-a.date);
  const revealedIds = reveal!==null ? [sorted[reveal+2]?.id,sorted[reveal+3]?.id].filter(Boolean) : [];

  let sections=[];
  if(viewMode==="recent") sections=[{title:null,items:sorted.map((e,i)=>({...e,_si:i}))}];
  else if(viewMode==="type"){
    const groups={emotional:[],experiential:[],knowledge:[]};
    sorted.forEach((e,i)=>{ (groups[e.connectionType]||groups.emotional).push({...e,_si:i}); });
    sections=Object.entries(groups).filter(([,v])=>v.length>0).map(([k,v])=>({title:`${TYPE_META[k].icon} ${t.typeLabels[k]}`,items:v}));
  } else if(viewMode==="tag"){
    const groups={};
    sorted.forEach((e,i)=>{ const tg=e.firstChip||"—"; if(!groups[tg])groups[tg]=[]; groups[tg].push({...e,_si:i}); });
    sections=Object.entries(groups).map(([k,v])=>({title:k,items:v}));
  }

  return (
    <div style={{ background:c.bg, minHeight:"100vh", maxWidth:430, margin:"0 auto", fontFamily:"'EB Garamond', Georgia, serif" }}>
      <div style={{ padding:"20px 20px 10px", borderBottom:`1px solid ${c.border}`, background:c.bg, position:"sticky", top:0, zIndex:10 }}>
        <div style={{ display:"flex", alignItems:"flex-start", justifyContent:"space-between", marginBottom:12 }}>
          <div>
            <h1 style={{ fontFamily:"'Playfair Display', Georgia, serif", fontSize:28, fontWeight:700, color:c.ink, margin:0, letterSpacing:"-0.5px" }}>Artlog</h1>
            <p style={{ fontSize:11, color:c.muted, letterSpacing:"0.08em", textTransform:"uppercase", margin:"2px 0 0" }}>
              {entries.length===0 ? t.appSubtitle : t.encounters(entries.length)}
            </p>
          </div>
          <div style={{ display:"flex", alignItems:"center", gap:8 }}>
            <button onClick={onSwitchAccount} style={{ background:"none", border:`1px solid ${c.border}`, borderRadius:8, padding:"4px 10px", fontSize:11, fontFamily:"'EB Garamond', Georgia, serif", color:c.muted, cursor:"pointer" }}>
              ⇄ {t.switchAccount||"切换"}
            </button>
            <LangToggle lang={lang} setLang={setLang} />
          </div>
        </div>
        <div style={{ display:"flex", gap:0, background:c.faint, borderRadius:10, padding:3 }}>
          {[[`recent`,t.toggleRecent],[`type`,t.toggleType],[`tag`,t.toggleTag]].map(([k,l])=>(
            <button key={k} onClick={()=>setViewMode(k)} style={{ flex:1, padding:"7px 0", borderRadius:8, border:"none", background:viewMode===k?"#FFF":"transparent", color:viewMode===k?c.ink:c.muted, fontSize:12, fontFamily:"'EB Garamond', Georgia, serif", cursor:"pointer", fontWeight:viewMode===k?600:400, boxShadow:viewMode===k?"0 1px 4px rgba(0,0,0,0.08)":"none", transition:"all 0.15s" }}>{l}</button>
          ))}
        </div>
      </div>

      {entries.length===0 ? (
        <div style={{ textAlign:"center", padding:"80px 32px", color:c.muted }}>
          <div style={{ fontSize:44, marginBottom:14, opacity:0.4 }}>🖼️</div>
          <p style={{ fontSize:16, lineHeight:1.9, fontStyle:"italic", whiteSpace:"pre-line" }}>{t.noEntries}</p>
        </div>
      ) : (
        <div style={{ paddingBottom:100 }} onClick={()=>reveal!==null&&setReveal(null)}>
          {sections.map((sec,si)=>(
            <div key={si}>
              {sec.title && <div style={{ padding:"14px 20px 6px", fontSize:11, fontWeight:700, letterSpacing:"0.1em", textTransform:"uppercase", color:c.muted }}>{sec.title}</div>}
              {sec.items.map(entry=>(
                <EntryCard key={entry.id} entry={entry} t={t}
                  revealed={revealedIds.includes(entry.id)}
                  onTap={()=>{ if(reveal!==null){setReveal(null);return;} entry.draft ? onEdit(entry) : onView(entry.id); }}
                  onLongPress={()=>setReveal(entry._si)} />
              ))}
            </div>
          ))}
        </div>
      )}

      <div style={{ position:"fixed", bottom:24, right:"calc(50% - 205px)", display:"flex", gap:10, zIndex:20, alignItems:"center" }}>
        <button onClick={onBatch} style={{ height:40, padding:"0 16px", borderRadius:20, background:"#FFF", color:c.ink, border:`1px solid ${c.border}`, fontSize:12, cursor:"pointer", fontFamily:"'EB Garamond', Georgia, serif", fontWeight:600, boxShadow:"0 2px 8px rgba(26,23,20,0.12)", whiteSpace:"nowrap" }}>
          📷 {t.batchBtn||"批量上传"}
        </button>
        <button onClick={onAdd} style={{ width:54, height:54, borderRadius:"50%", background:c.ink, color:"#FAF8F5", border:"none", fontSize:28, cursor:"pointer", display:"flex", alignItems:"center", justifyContent:"center", boxShadow:"0 4px 20px rgba(26,23,20,0.3)" }}>+</button>
      </div>
    </div>
  );
}

// ─── Switch Account Sheet ────────────────────────────────────────────────────
function SwitchAccountSheet({ currentCode, onSwitch, onClose }) {
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);

  const handleSwitch = async () => {
    const code = input.trim().toUpperCase();
    if (!code || code === currentCode) return;
    setLoading(true);
    saveCode(code);
    const remote = await kvLoad(code);
    setLoading(false);
    onSwitch(code, Array.isArray(remote) ? remote : []);
    onClose();
  };

  return (
    <div style={{ position:"fixed", inset:0, background:"rgba(26,23,20,0.5)", zIndex:60, display:"flex", alignItems:"flex-end", justifyContent:"center" }} onClick={e=>{ if(e.target===e.currentTarget) onClose(); }}>
      <div style={{ background:"#FAF8F5", width:"100%", maxWidth:430, borderRadius:"20px 20px 0 0", padding:"0 0 32px", boxShadow:"0 -8px 40px rgba(0,0,0,0.18)", animation:"slideUp 0.25s ease" }}>
        <div style={{ width:36, height:4, background:"#D8D3CB", borderRadius:2, margin:"12px auto 16px" }} />
        <div style={{ padding:"0 20px" }}>
          <h2 style={{ fontFamily:"'Playfair Display', Georgia, serif", fontSize:20, fontWeight:700, color:"#1A1714", marginBottom:4 }}>切换账号 / Switch account</h2>
          <p style={{ fontSize:13, color:"#9A9590", fontStyle:"italic", marginBottom:16, fontFamily:"'EB Garamond', Georgia, serif", lineHeight:1.6 }}>
            当前: <strong style={{ letterSpacing:"0.1em" }}>{currentCode}</strong>
            <br/>输入新的同步码以切换账号 / Enter a new sync code to switch accounts
          </p>
          <input
            value={input}
            onChange={e=>setInput(e.target.value.toUpperCase())}
            placeholder="新同步码 / New sync code"
            maxLength={8}
            autoFocus
            style={{ width:"100%", border:"1px solid #EDE9E3", borderRadius:10, padding:"12px 14px", fontSize:20, fontFamily:"'EB Garamond', Georgia, serif", fontWeight:700, letterSpacing:"0.15em", color:"#1A1714", outline:"none", textAlign:"center", marginBottom:12, background:"#FFF" }}
          />
          <button onClick={handleSwitch} disabled={!input.trim()||loading} style={{ display:"block", width:"100%", padding:"14px", borderRadius:12, border:"none", background:input.trim()?"#1A1714":"#D8D3CB", color:"#FAF8F5", fontSize:15, fontFamily:"'EB Garamond', Georgia, serif", fontWeight:600, cursor:input.trim()?"pointer":"default", marginBottom:10 }}>
            {loading ? "加载中… / Loading…" : "切换 / Switch →"}
          </button>
          <button onClick={onClose} style={{ display:"block", width:"100%", padding:"12px", borderRadius:12, border:"none", background:"#F0EDE8", color:"#5A5550", fontSize:14, fontFamily:"'EB Garamond', Georgia, serif", cursor:"pointer" }}>
            取消 / Cancel
          </button>
        </div>
      </div>
    </div>
  );
}

// ─── Sync Code Setup Screen ───────────────────────────────────────────────────
function SetupScreen({ onDone }) {
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);

  const generateCode = () => {
    const code = Math.random().toString(36).slice(2,7).toUpperCase();
    setInput(code);
  };

  const handleStart = async () => {
    const code = input.trim().toUpperCase();
    if (!code) return;
    setLoading(true);
    saveCode(code);
    // try to load existing entries from KV
    const remote = await kvLoad(code);
    setLoading(false);
    onDone(code, Array.isArray(remote) ? remote : []);
  };

  return (
    <div style={{ maxWidth:430, margin:"0 auto", minHeight:"100vh", background:"#FAF8F5", display:"flex", flexDirection:"column", alignItems:"center", justifyContent:"center", padding:"40px 32px", fontFamily:"'EB Garamond', Georgia, serif" }}>
      <h1 style={{ fontFamily:"'Playfair Display', Georgia, serif", fontSize:32, fontWeight:700, color:"#1A1714", marginBottom:8, letterSpacing:"-0.5px" }}>Artlog</h1>
      <p style={{ fontSize:14, color:"#9A9590", marginBottom:48, fontStyle:"italic" }}>personal art library</p>

      <div style={{ width:"100%", background:"#FFF", borderRadius:16, border:"1px solid #EDE9E3", padding:"24px 20px" }}>
        <p style={{ fontSize:15, color:"#1A1714", marginBottom:6, fontWeight:600 }}>Your sync code</p>
        <p style={{ fontSize:13, color:"#9A9590", marginBottom:16, fontStyle:"italic", lineHeight:1.6 }}>
          Use the same code on any device to access your entries. Share it with your researcher to sync your data.
        </p>
        <input
          value={input}
          onChange={e => setInput(e.target.value.toUpperCase())}
          placeholder="e.g. AB12C"
          maxLength={8}
          style={{ width:"100%", border:"1px solid #EDE9E3", borderRadius:10, padding:"12px 14px", fontSize:20, fontFamily:"'EB Garamond', Georgia, serif", fontWeight:700, letterSpacing:"0.15em", color:"#1A1714", outline:"none", textAlign:"center", marginBottom:10 }}
        />
        <button onClick={generateCode} style={{ width:"100%", background:"#F0EDE8", border:"none", borderRadius:10, padding:"10px", fontSize:13, fontFamily:"'EB Garamond', Georgia, serif", color:"#9A9590", cursor:"pointer", marginBottom:16, fontStyle:"italic" }}>
          Generate a new code for me
        </button>
        <button onClick={handleStart} disabled={!input.trim() || loading} style={{ width:"100%", background: input.trim() ? "#1A1714" : "#D8D3CB", border:"none", borderRadius:12, padding:"14px", fontSize:15, fontFamily:"'EB Garamond', Georgia, serif", fontWeight:600, color:"#FAF8F5", cursor: input.trim() ? "pointer" : "default" }}>
          {loading ? "Loading…" : "Start →"}
        </button>
      </div>
    </div>
  );
}

// ─── Location Edit Sheet ─────────────────────────────────────────────────────
function LocationEditSheet({ entryId, currentLabel, onSave, onClose }) {
  const [label, setLabel] = useState(currentLabel || "");
  const [searching, setSearching] = useState(false);
  const [suggestions, setSuggestions] = useState([]);

  const search = async () => {
    if (!label.trim()) return;
    setSearching(true);
    try {
      const res = await fetch(`https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(label)}&format=json&limit=5&addressdetails=1`, {
        headers: { "Accept-Language": "zh-CN,en" }
      });
      const data = await res.json();
      setSuggestions(data.map(d => {
        const a = d.address || {};
        const museum = (d.type === "museum" || d.type === "art_gallery") ? d.display_name.split(",")[0] : "";
        const city = a.city || a.town || a.village || "";
        const country = (a.country || "").split(";")[0].trim();
        const place = museum || city;
        return { label: [place, country].filter(Boolean).join(", "), full: d.display_name, lat: parseFloat(d.lat), lng: parseFloat(d.lon) };
      }));
    } catch {}
    setSearching(false);
  };

  const handleSave = (loc) => {
    onSave(entryId, loc);
    onClose();
  };

  return (
    <div style={{ position:"fixed", inset:0, background:"rgba(26,23,20,0.5)", zIndex:60, display:"flex", alignItems:"flex-end", justifyContent:"center" }} onClick={e=>{ if(e.target===e.currentTarget) onClose(); }}>
      <div style={{ background:"#FAF8F5", width:"100%", maxWidth:430, borderRadius:"20px 20px 0 0", padding:"0 0 32px", boxShadow:"0 -8px 40px rgba(0,0,0,0.18)", animation:"slideUp 0.25s ease" }}>
        <div style={{ width:36, height:4, background:"#D8D3CB", borderRadius:2, margin:"12px auto 16px" }} />
        <div style={{ padding:"0 20px" }}>
          <h2 style={{ fontFamily:"'Playfair Display', Georgia, serif", fontSize:20, fontWeight:700, color:"#1A1714", marginBottom:16 }}>
            📍 修改地址 / Edit location
          </h2>
          <div style={{ display:"flex", gap:8, marginBottom:12 }}>
            <input
              value={label}
              onChange={e=>{ setLabel(e.target.value); setSuggestions([]); }}
              onKeyDown={e=>{ if(e.key==="Enter") search(); }}
              placeholder="博物馆名称或城市 / Museum or city"
              style={{ flex:1, border:"1px solid #EDE9E3", borderRadius:10, padding:"10px 14px", fontSize:14, fontFamily:"'EB Garamond', Georgia, serif", color:"#1A1714", outline:"none", background:"#FFF" }}
            />
            <button onClick={search} disabled={searching} style={{ padding:"10px 16px", borderRadius:10, border:"none", background:"#1A1714", color:"#FAF8F5", fontSize:13, fontFamily:"'EB Garamond', Georgia, serif", cursor:searching?"default":"pointer" }}>
              {searching ? "…" : "搜索"}
            </button>
          </div>

          {/* Suggestions */}
          {suggestions.length > 0 && (
            <div style={{ background:"#FFF", borderRadius:10, border:"1px solid #EDE9E3", overflow:"hidden", marginBottom:12 }}>
              {suggestions.map((s,i) => (
                <button key={i} onClick={()=>{ setLabel(s.label); setSuggestions([]); }} style={{ width:"100%", padding:"10px 14px", textAlign:"left", background:"none", border:"none", borderBottom:i<suggestions.length-1?"1px solid #EDE9E3":"none", cursor:"pointer", fontFamily:"'EB Garamond', Georgia, serif" }}>
                  <div style={{ fontSize:14, color:"#1A1714", fontWeight:600 }}>{s.label}</div>
                  <div style={{ fontSize:11, color:"#9A9590", marginTop:2, overflow:"hidden", textOverflow:"ellipsis", whiteSpace:"nowrap" }}>{s.full}</div>
                </button>
              ))}
            </div>
          )}

          {/* Save manually typed label */}
          <button onClick={()=>handleSave({ label: label.trim(), museum: null })} disabled={!label.trim()} style={{ display:"block", width:"100%", padding:"13px", borderRadius:12, border:"none", background:label.trim()?"#1A1714":"#D8D3CB", color:"#FAF8F5", fontSize:15, fontFamily:"'EB Garamond', Georgia, serif", fontWeight:600, cursor:label.trim()?"pointer":"default", marginBottom:10 }}>
            保存 / Save
          </button>
          <button onClick={onClose} style={{ display:"block", width:"100%", padding:"11px", borderRadius:12, border:"none", background:"#F0EDE8", color:"#5A5550", fontSize:14, fontFamily:"'EB Garamond', Georgia, serif", cursor:"pointer" }}>
            取消 / Cancel
          </button>
        </div>
      </div>
    </div>
  );
}

// ─── App ──────────────────────────────────────────────────────────────────────
export default function App() {
  const [syncCode, setSyncCode] = useState(loadCode);
  const [entries, setEntries] = useState(loadEntries);
  const [showAdd, setShowAdd] = useState(false);
  const [showBatch, setShowBatch] = useState(false);
  const [editingEntry, setEditingEntry] = useState(null);
  const [showSwitch, setShowSwitch] = useState(false);
  const [editingLocation, setEditingLocation] = useState(null); // {id, label}
  const [viewing, setViewing] = useState(null);
  const [lang, setLang] = useState(loadLang);
  const t = I18N[lang] || I18N.en;
  const syncTimer = useRef(null);

  // on mount: if we already have a sync code, pull from KV
  useEffect(() => {
    if (syncCode) {
      kvLoad(syncCode).then(remote => {
        if (Array.isArray(remote) && remote.length > 0) {
          setEntries(remote);
          saveEntries(remote);
        }
      });
    }
  }, []); // eslint-disable-line

  // save locally + sync to KV whenever entries change
  useEffect(() => {
    try {
      saveEntries(entries);
      if (syncCode) {
        clearTimeout(syncTimer.current);
        syncTimer.current = setTimeout(() => kvSave(syncCode, entries), 1500);
      }
    } catch(e) { console.error("save error", e); }
  }, [entries, syncCode]);

  const handleSetupDone = (code, remoteEntries) => {
    setSyncCode(code);
    if (remoteEntries.length > 0) {
      setEntries(remoteEntries);
      saveEntries(remoteEntries);
    }
  };

  const viewEntry = entries.find(e => e.id === viewing);

  if (!syncCode) {
    return (
      <ErrorBoundary>
      <>
        <style>{`
          @import url('https://fonts.googleapis.com/css2?family=EB+Garamond:ital,wght@0,400;0,500;0,600;1,400;1,500&family=Playfair+Display:wght@600;700;800&display=swap');
          *{box-sizing:border-box;margin:0;padding:0;}
          body{background:#E8E4DE;}
          ::-webkit-scrollbar{display:none}
        `}</style>
        <SetupScreen onDone={handleSetupDone} />
      </>
      </ErrorBoundary>
    );
  }

  return (
    <ErrorBoundary>
    <>
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=EB+Garamond:ital,wght@0,400;0,500;0,600;1,400;1,500&family=Playfair+Display:wght@600;700;800&display=swap');
        *{box-sizing:border-box;margin:0;padding:0;}
        body{background:#E8E4DE;}
        @keyframes slideUp{from{transform:translateY(50px);opacity:0}to{transform:translateY(0);opacity:1}}
        ::-webkit-scrollbar{display:none}
        button:active{opacity:0.85}
      `}</style>
      {viewing && viewEntry ? (
        <div style={{ maxWidth:430, margin:"0 auto" }}>
          <EntryView entry={viewEntry} onBack={()=>setViewing(null)} onDelete={id=>setEntries(prev=>prev.filter(e=>e.id!==id))} onEdit={()=>{ setEditingEntry(viewEntry); setViewing(null); }} onReplacePhoto={(id,photo,location,takenAt)=>setEntries(prev=>prev.map(e=>e.id===id?{...e,photo,location:location||e.location,date:takenAt||e.date}:e))} onEditLocation={(id,label)=>setEditingLocation({id,label})} t={t} />
        </div>
      ) : (
        <Library entries={entries} onAdd={()=>setShowAdd(true)} onBatch={()=>setShowBatch(true)} onView={setViewing} onEdit={e=>setEditingEntry(e)} onDelete={id=>setEntries(prev=>prev.filter(e=>e.id!==id))} onSwitchAccount={()=>setShowSwitch(true)} lang={lang} setLang={setLang} t={t} />
      )}
      {showAdd && <AddSheet onClose={()=>setShowAdd(false)} onSave={e=>setEntries(prev=>[e,...prev])} t={t} lang={lang} />}
      {showBatch && <BatchUploadSheet onClose={()=>setShowBatch(false)} onSave={e=>setEntries(prev=>[e,...prev])} t={t} />}
      {editingEntry && <AddSheet initialPhoto={editingEntry.photo} initialSentences={editingEntry.sentences?.length>0 ? editingEntry.sentences : null} editId={editingEntry.id} onClose={()=>setEditingEntry(null)} onSave={e=>setEntries(prev=>prev.map(x=>x.id===editingEntry.id?{...e,id:editingEntry.id,date:e.date||editingEntry.date}:x))} t={t} lang={lang} />}
      {editingLocation && (
        <LocationEditSheet
          entryId={editingLocation.id}
          currentLabel={editingLocation.label}
          onSave={(id, loc) => setEntries(prev => prev.map(e => e.id===id ? {...e, location: {...(e.location||{}), ...loc}} : e))}
          onClose={()=>setEditingLocation(null)}
        />
      )}
      {showSwitch && <SwitchAccountSheet currentCode={syncCode} onSwitch={(code,remote)=>{ setSyncCode(code); if(remote.length>0){setEntries(remote);saveEntries(remote);}else{setEntries([]);saveEntries([]);} }} onClose={()=>setShowSwitch(false)} />}
    </>
    </ErrorBoundary>
  );
}
