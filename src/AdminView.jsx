import { useState } from "react";

const c = {
  bg: "#FAF8F5", border: "#EDE9E3",
  ink: "#1A1714", muted: "#9A9590", faint: "#F0EDE8",
};

const TYPE_META = {
  emotional:    { icon:"🫀", label:"Emotional",       color:"#C17B4E", bg:"#FDF3EC", border:"#E8C9AF" },
  experiential: { icon:"🔗", label:"Experiential",    color:"#5B7FA6", bg:"#EDF3FA", border:"#B3CDED" },
  knowledge:    { icon:"🔍", label:"Knowledge-based", color:"#6D9E7A", bg:"#EDF7F0", border:"#B3D9BE" },
};

const fmt = (ts) => new Date(ts).toLocaleDateString("en-GB", { day:"numeric", month:"short", year:"numeric", hour:"2-digit", minute:"2-digit" });

export default function AdminView() {
  const [code, setCode] = useState("");
  const [entries, setEntries] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [expanded, setExpanded] = useState(null);

  const fetchEntries = async () => {
    if (!code.trim()) return;
    setLoading(true); setError(null); setEntries(null);
    try {
      const res = await fetch(`/api/sync?code=${encodeURIComponent(code.trim().toUpperCase())}`);
      const data = await res.json();
      if (Array.isArray(data)) setEntries(data);
      else setError("No data found for this code");
    } catch(e) { setError("Failed to fetch: " + e.message); }
    setLoading(false);
  };

  const downloadJSON = () => {
    const blob = new Blob([JSON.stringify(entries, null, 2)], { type:"application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url; a.download = `artlog-${code}.json`; a.click();
  };

  const downloadCSV = () => {
    const rows = [["id","date","connectionType","noteText","chipsSelected","feelingWords","branchWords"]];
    entries.forEach(e => {
      const sentences = e.sentences || [];
      const fw = sentences.map(s=>s.feelingWord||s.feelingFree||"").filter(Boolean).join("; ");
      const bw = sentences.map(s=>(s.branchWords||[]).join(",") || s.branchFree||"").filter(Boolean).join("; ");
      rows.push([e.id, fmt(e.date), e.connectionType||"", (e.noteText||"").replace(/\n/g," | "), (e.chipsSelected||[]).join("; "), fw, bw]);
    });
    const csv = rows.map(r=>r.map(v=>`"${String(v).replace(/"/g,'""')}"`).join(",")).join("\n");
    const blob = new Blob([csv], { type:"text/csv" });
    const url = URL.createObjectURL(blob); const a = document.createElement("a"); a.href=url; a.download=`artlog-${code}.csv`; a.click();
  };

  return (
    <div style={{ fontFamily:"'EB Garamond', Georgia, serif", background:"#E8E4DE", minHeight:"100vh", padding:"40px 20px" }}>
      <div style={{ maxWidth:800, margin:"0 auto" }}>
        <h1 style={{ fontFamily:"'Playfair Display', Georgia, serif", fontSize:28, fontWeight:700, color:c.ink, marginBottom:4 }}>Artlog Research View</h1>
        <p style={{ fontSize:13, color:c.muted, marginBottom:32, fontStyle:"italic" }}>Enter a participant's sync code to view their entries</p>

        {/* Code input */}
        <div style={{ display:"flex", gap:10, marginBottom:24 }}>
          <input value={code} onChange={e=>setCode(e.target.value.toUpperCase())}
            onKeyDown={e=>{ if(e.key==="Enter") fetchEntries(); }}
            placeholder="e.g. AB12C"
            style={{ flex:1, border:`1px solid ${c.border}`, borderRadius:10, padding:"12px 16px", fontSize:18, fontFamily:"'EB Garamond', Georgia, serif", fontWeight:700, letterSpacing:"0.1em", color:c.ink, outline:"none", background:"#FFF", textAlign:"center" }} />
          <button onClick={fetchEntries} disabled={!code.trim()||loading}
            style={{ padding:"12px 24px", borderRadius:10, border:"none", background: code.trim()?"#1A1714":"#D8D3CB", color:"#FAF8F5", fontSize:14, fontFamily:"'EB Garamond', Georgia, serif", fontWeight:600, cursor:code.trim()?"pointer":"default" }}>
            {loading ? "Loading…" : "Load →"}
          </button>
        </div>

        {error && <p style={{ color:"#C17B4E", fontSize:14, marginBottom:16, fontStyle:"italic" }}>{error}</p>}

        {entries && (
          <>
            {/* Summary */}
            <div style={{ background:"#FFF", borderRadius:14, border:`1px solid ${c.border}`, padding:"16px 20px", marginBottom:20, display:"flex", alignItems:"center", justifyContent:"space-between", flexWrap:"wrap", gap:10 }}>
              <div>
                <span style={{ fontSize:13, color:c.muted }}>Sync code: </span>
                <strong style={{ fontSize:15, letterSpacing:"0.1em" }}>{code}</strong>
                <span style={{ marginLeft:16, fontSize:13, color:c.muted }}>{entries.length} entries</span>
              </div>
              <div style={{ display:"flex", gap:8 }}>
                <button onClick={downloadCSV} style={{ padding:"8px 14px", borderRadius:8, border:`1px solid ${c.border}`, background:"#FFF", fontSize:12, fontFamily:"'EB Garamond', Georgia, serif", cursor:"pointer", color:c.ink }}>↓ CSV</button>
                <button onClick={downloadJSON} style={{ padding:"8px 14px", borderRadius:8, border:`1px solid ${c.border}`, background:"#FFF", fontSize:12, fontFamily:"'EB Garamond', Georgia, serif", cursor:"pointer", color:c.ink }}>↓ JSON</button>
              </div>
            </div>

            {/* Type breakdown */}
            <div style={{ display:"flex", gap:10, marginBottom:20, flexWrap:"wrap" }}>
              {Object.entries(TYPE_META).map(([k,v]) => {
                const count = entries.filter(e=>e.connectionType===k).length;
                return (
                  <div key={k} style={{ padding:"10px 16px", borderRadius:10, background:v.bg, border:`1px solid ${v.border}`, fontSize:13, color:v.color, fontWeight:600 }}>
                    {v.icon} {v.label}: {count}
                  </div>
                );
              })}
            </div>

            {/* Entries list */}
            <div style={{ display:"flex", flexDirection:"column", gap:10 }}>
              {[...entries].sort((a,b)=>b.date-a.date).map((entry, i) => {
                const T = TYPE_META[entry.connectionType] || TYPE_META.emotional;
                const isExp = expanded === entry.id;
                const firstLine = (entry.noteText||"").split("\n")[0] || "";
                return (
                  <div key={entry.id} style={{ background:"#FFF", borderRadius:14, border:`1px solid ${c.border}`, overflow:"hidden" }}>
                    {/* Header row */}
                    <div onClick={()=>setExpanded(isExp ? null : entry.id)}
                      style={{ display:"flex", gap:12, padding:"14px 16px", cursor:"pointer", alignItems:"flex-start" }}>
                      {entry.photo && <img src={entry.photo} alt="" style={{ width:60, height:60, borderRadius:8, objectFit:"cover", flexShrink:0 }} />}
                      <div style={{ flex:1, minWidth:0 }}>
                        <div style={{ display:"flex", alignItems:"center", gap:8, marginBottom:6, flexWrap:"wrap" }}>
                          <span style={{ fontSize:10, fontWeight:700, letterSpacing:"0.05em", textTransform:"uppercase", padding:"2px 8px", borderRadius:20, background:T.bg, color:T.color, border:`1px solid ${T.border}` }}>
                            {T.icon} {T.label}
                          </span>
                          <span style={{ fontSize:11, color:c.muted, fontStyle:"italic" }}>{fmt(entry.date)}</span>
                        </div>
                        <p style={{ fontSize:14, color:c.ink, fontStyle:"italic", lineHeight:1.5, margin:0, overflow:"hidden", display:"-webkit-box", WebkitLineClamp:2, WebkitBoxOrient:"vertical" }}>{firstLine}</p>
                      </div>
                      <span style={{ color:c.muted, fontSize:18, flexShrink:0, marginTop:2 }}>{isExp?"▴":"▾"}</span>
                    </div>

                    {/* Expanded detail */}
                    {isExp && (
                      <div style={{ borderTop:`1px solid ${c.border}`, padding:"16px" }}>
                        {entry.photo && <img src={entry.photo} alt="" style={{ width:"100%", maxHeight:300, objectFit:"cover", borderRadius:10, marginBottom:16, display:"block" }} />}
                        <p style={{ fontSize:15, lineHeight:1.9, color:c.ink, fontStyle:"italic", whiteSpace:"pre-line", marginBottom:16 }}>{entry.noteText||""}</p>

                        {/* Sentence breakdown */}
                        {(entry.sentences||[]).length > 0 && (
                          <div style={{ marginBottom:16 }}>
                            <p style={{ fontSize:11, fontWeight:700, letterSpacing:"0.08em", textTransform:"uppercase", color:c.muted, marginBottom:8 }}>Sentence breakdown</p>
                            {entry.sentences.map((s,si) => (
                              <div key={si} style={{ background:c.faint, borderRadius:8, padding:"8px 12px", marginBottom:6, fontSize:13, color:c.ink }}>
                                <span style={{ fontWeight:600 }}>Feeling:</span> {s.feelingWord||s.feelingFree||"—"} &nbsp;·&nbsp;
                                <span style={{ fontWeight:600 }}>Branch:</span> {s.branch||"—"} &nbsp;·&nbsp;
                                <span style={{ fontWeight:600 }}>Fill:</span> {(s.branchWords||[]).join(", ")||s.branchFree||"—"}
                              </div>
                            ))}
                          </div>
                        )}

                        {/* Chips */}
                        {(entry.chipsSelected||[]).length > 0 && (
                          <div style={{ display:"flex", flexWrap:"wrap", gap:6 }}>
                            {entry.chipsSelected.map((ch,ci) => (
                              <span key={ci} style={{ fontSize:12, padding:"3px 10px", borderRadius:20, background:T.bg, color:T.color, border:`1px solid ${T.border}` }}>{ch}</span>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
