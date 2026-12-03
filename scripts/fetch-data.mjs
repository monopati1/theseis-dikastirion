// Κατεβάζει από το API ανοικτών δεδομένων του ΣΔΑΔ (hrms.gov.gr) ό,τι χρειάζεται η σελίδα
// και το αποθηκεύει στον φάκελο data/. Τρέχει αυτόματα από το GitHub Actions.
// Χρήση: node scripts/fetch-data.mjs   (απαιτεί Node 18 ή νεότερο)

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

const BASE = process.env.HRMS_BASE || "https://hrms.gov.gr/api";
const OUT = process.env.OUT_DIR || "data";
const CONCURRENCY = 4;

// Οι ίδιοι φορείς που προσφέρει το μενού «Είδος φορέα» της σελίδας.
const PREFIXES = [
  "ΠΡΩΤΟΔΙΚΕΙΟ ", "ΕΦΕΤΕΙΟ ", "ΑΡΕΙΟΣ ΠΑΓΟΣ",
  "ΕΙΣΑΓΓΕΛΙΑ ΠΡΩΤΟΔΙΚΩΝ ", "ΕΙΣΑΓΓΕΛΙΑ ΕΦΕΤΩΝ ", "ΕΙΣΑΓΓΕΛΙΑ ΑΡΕΙΟΥ ΠΑΓΟΥ",
  "ΔΙΟΙΚΗΤΙΚΟ ΠΡΩΤΟΔΙΚΕΙΟ ", "ΔΙΟΙΚΗΤΙΚΟ ΕΦΕΤΕΙΟ ", "ΣΥΜΒΟΥΛΙΟ ΤΗΣ ΕΠΙΚΡΑΤΕΙΑΣ",
  "ΓΕΝΙΚΗ ΕΠΙΤΡΟΠΕΙΑ ΤΗΣ ΕΠΙΚΡΑΤΕΙΑΣ ΤΩΝ ΤΑΚΤΙΚΩΝ ΔΙΟΙΚΗΤΙΚΩΝ ΔΙΚΑΣΤΗΡΙΩΝ",
];
const DICTIONARIES = ["EmployeeCategories", "Specialities", "EducationTypes", "EmploymentTypes", "Ranks"];

const cleanLabel = s => String(s || "").replace(/^"+|"+$/g, "").trim().toUpperCase();
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function get(path) {
  let last;
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const r = await fetch(BASE + path, {
        headers: { Accept: "application/json", "User-Agent": "court-positions-page (GitHub Actions)" },
      });
      if (!r.ok) throw new Error(`HTTP ${r.status} για ${path}: ${(await r.text()).slice(0, 200)}`);
      return await r.json();
    } catch (e) {
      // Το fetch της Node κρύβει την πραγματική αιτία (DNS, TLS, timeout) στο e.cause.
      const c = e.cause;
      if (c) e.message += ` [αιτία: ${c.code || ""} ${c.message || c}]`;
      console.warn(`Προσπάθεια ${attempt}/4 απέτυχε: ${e.message}`);
      last = e;
      await sleep(1000 * attempt);
    }
  }
  throw last;
}

async function save(rel, json) {
  const file = join(OUT, rel);
  await mkdir(join(file, ".."), { recursive: true });
  await writeFile(file, JSON.stringify(json));
}

async function pool(items, worker) {
  let i = 0;
  const failures = [];
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    while (i < items.length) {
      const item = items[i++];
      try { await worker(item); } catch (e) { failures.push(`${item.code}: ${e.message}`); }
    }
  }));
  return failures;
}

const orgs = await get("/public/organizations");
await save("organizations.json", orgs);
const list = Array.isArray(orgs) ? orgs : orgs.data;
const courts = list.filter(o => PREFIXES.some(p => cleanLabel(o.preferredLabel).startsWith(p)));
console.log(`Φορείς προς λήψη: ${courts.length}`);
if (!courts.length) throw new Error("Δεν βρέθηκε κανένας φορέας — έλεγχος της απάντησης του API.");

for (const d of DICTIONARIES) {
  try { await save(`dictionary/${d}.json`, await get(`/public/metadata/dictionary/${d}`)); }
  catch (e) { console.warn(`Λεξικό ${d}: ${e.message}`); }
}

const failures = await pool(courts, async o => {
  const code = encodeURIComponent(o.code);
  await save(`positions/${o.code}.json`, await get(`/public/positions?organizationCode=${code}`));
  try { await save(`units/${o.code}.json`, await get(`/public/organizational-units?organizationCode=${code}`)); }
  catch (e) { console.warn(`Μονάδες ${o.code}: ${e.message}`); }
});

await save("meta.json", { updated: new Date().toISOString(), organizations: courts.length, failures });
console.log(`Ολοκληρώθηκε. Αποτυχίες: ${failures.length}`);
failures.forEach(f => console.warn(" - " + f));
if (failures.length > courts.length / 2) process.exit(1);
