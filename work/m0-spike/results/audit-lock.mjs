// Read-only audit: checks each locked package's age, source, checksum and install scripts.
import fs from "node:fs";
const lock = fs.readFileSync(process.argv[2], "utf8");
const sec = lock.split(/^packages:\n/m).pop().split(/^snapshots:\n/m)[0];
const entries = sec.split(/\n(?=  \S)/).map(b => b.trim()).filter(Boolean);
const pk = entries.map(b => { const key = b.split("\n")[0].replace(/:$/, "").replace(/^'|'$/g, "");
  return { key, body: b, integ: /integrity:/.test(b), tar: (b.match(/tarball: (\S+)/)||[])[1] }; });
const runtime = pk.filter(p => /@runtime:/.test(p.key));
const npm = pk.filter(p => !/@runtime:/.test(p.key));
console.log("npm packages", npm.length, "| runtime", runtime.map(r=>r.key).join(","));
console.log("missing checksum:", npm.filter(p=>!p.integ).map(p=>p.key));
console.log("unusual tarball URL:", npm.filter(p=>p.tar).map(p=>p.key+" "+p.tar));
const cut = Date.now() - 24*3600e3; const byName = {};
for (const p of npm) { const i = p.key.lastIndexOf("@"); (byName[p.key.slice(0,i)] ??= []).push(p.key.slice(i+1)); }
const young=[], scripts=[], failed=[]; let newest=["",""];
const get = async n => { for (let i=0;i<5;i++){ try { const r = await fetch("https://registry.npmjs.org/"+n.replace("/","%2f")); if (r.ok) return await r.json(); } catch {} await new Promise(r=>setTimeout(r,1000*(i+1))); } };
const names = Object.keys(byName); 
for (let i=0;i<names.length;i+=8) await Promise.all(names.slice(i,i+8).map(async n => { const j = await get(n); if(!j){failed.push(n);return;}
  for (const v of byName[n]) { const t=j.time?.[v], m=j.versions?.[v]; if(!t||!m){failed.push(n+"@"+v);continue;}
    if(t>newest[1]) newest=[n+"@"+v,t]; if(Date.parse(t)>cut) young.push(n+"@"+v+" "+t);
    const s=["preinstall","install","postinstall"].filter(k=>m.scripts?.[k]); if(s.length||m.hasInstallScript) scripts.push(n+"@"+v+" ["+s+"]"); } }));
console.log("younger than 24h:", young); console.log("newest:", newest.join(" ")); console.log("install scripts (blocked):", scripts); console.log("could not check:", failed);
