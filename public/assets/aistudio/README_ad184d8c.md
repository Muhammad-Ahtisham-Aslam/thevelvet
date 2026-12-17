# THE VELVET — Complete System

Official site + secured management portals + **TOTAL Import/Export backup** — sab kuch
**HTML + CSS + JavaScript** (koi framework, koi database server nahi). Saara data browser ke
**IndexedDB** mein rehta hai.

---

## 🚀 Chalane ka tareeqa

```bash
npm run dev
```

Bas. Phir browser mein kholen: **http://localhost:5173**

(Bina npm ke: `node server.js` — ya koi bhi static server, e.g. `python3 -m http.server 5173`)

---

## 📁 Files

| File | Kya hai | Access |
|------|---------|--------|
| `index.html` | Official luxury landing page (UI bilkul original) | 🌐 Public |
| `apply.html` | **Sirf apply form** — na login, na review board, na import/export, koi admin option nahi | 🌐 Public |
| `gateway.html` | 🔐 **Security Gate** — member login + portal launcher + Data Vault + 🎛️ **Master Control** (sirf Ahtisham: poori website ka text/images edit) | Login zaroori |
| `unified.html` | Unified Executive Portal (Roster Tracker, Hall of Queens, Candidate Review, Cyber Admin) | 👑 Sirf Management |
| `portal.html` | NEON VAULT Console — management apne portals ke liye, **members apna member console** (console ka apna login) | 👥 Koi bhi logged-in member |
| `queens.html` | 🏛 **Hall of Queens** (standalone page — members ko bhi dikhta hai) | 👥 Koi bhi logged-in member |
| `bms.html` | Velvet BMS | 👑 Sirf Management |
| `velvet-core.js` | Shared engine: session security + auth + TOTAL backup (sab pages yeh use karte hain) | — |
| `master/THE_VELVET_MASTER.html` | **Poora system ek hi HTML file mein** — gate + official site + apply + sab portals + Data Vault | 👑 Sirf Management |
| `server.js` + `package.json` | `npm run dev` ke liye zero-dependency server | — |
| `build.py` | Original files se yeh sab generate karne wala script (dobara build ho to) | — |

---

## 🔐 Security kaise kaam karti hai

1. **Public sirf 2 pages hain**: `index.html` aur `apply.html`. Apply page mein koi login button,
   koi review panel, koi import/export, koi admin tool nahi — **sirf form**.
2. **Member Login** → `gateway.html` → wahi member login (NeonVaultDB users: username/email + password).
3. **Management roles** (Super Admin Ahtisham, Super Admin Queen, Assistant Queen, Elite Member,
   Elite & Recruiter, Official Representative) ko gateway pe **Command Portals** + Data Vault dikhta hai.
4. **Aam members (Temporary / Permanent)** ko gateway pe sirf 2 options milte hain:
   **🗄️ Member Console** (NEON VAULT — console ka apna member login khulta hai, management panels
   console ke andar khud hidden ho jate hain) aur **🏛 Hall of Queens**. Unified Portal aur BMS
   unke liye locked hain — unka option show hi nahi hota aur direct URL bhi redirect kar deta hai.
5. Direct URL (`unified.html`, `bms.html`) koi bhi khole to management shield usay turant
   `gateway.html` pe wapas bhej deta hai. `portal.html` aur `queens.html` member-level shield
   use karte hain — bina login inhe bhi koi nahi khol sakta. Har protected page ke top pe
   `VS.guard.requireManagement()` ya `VS.guard.requireMember()` chalta hai.
6. Session 12 ghante valid rehti hai (uske baad dobara login). "Lock Gateway" se turant khatam.
6. `master/THE_VELVET_MASTER.html` ke andar bhi wahi gate hai — file kholt hi login mange ga.

> ⚠️ **Honest note:** 100% client-side system mein (HTML/JS only) security ka asli server-grade level
> possible nahi — tech-savvy user browser dev tools khole to data files ka JS dekh sakta hai. Lekin
> aam visitors ke liye yeh gate solid hai: bina management login koi portal nahi kholega, aur apply
> page se koi admin cheez visible nahi hogi. Passwords client DB mein hain, is liye unhe strong rakhen
> aur backup file sambhal kar rakhen (usme poora data hota hai).

### Default logins (pehli dafa auto-seed hote hain)
| User | Login | Password |
|------|-------|----------|
| Ahtisham (Super Admin) | `ahtisham` / `ahtisham@velvat.com` | `123` |
| Jaat Nia (Super Admin Queen) | `jaatnia` | `123` |
| Baqi members | `prachi`, `preeti`, `nidhi`, `vidhi` | `123` |

Console/BMS ke apne purane logins waise hi hain (BMS: `AHTISHAM` / `9960`, Review Board:
`elitemember@velvet.com` / `velvet123`, Cyber Admin: `valvet.com` / `jaatnia`).
**Pehle kaam: seed users ke passwords console (NEON VAULT) se change kar len.**

---

## 💾 TOTAL Import / Export (poora data ek file mein)

**Kahan:** `gateway.html` (Data Vault section) aur Master file ki Data Vault bar.

**Export Total Backup** → ek `.json` file download hoti hai jisme:
- `NeonVaultDB` — members, approvals, elections, complaints, notices, notifications, messages
- `VelvetClubDB` — BMS members
- `VelvetRosterTrackerDB` — roster state + photos
- `VelvetClubPhotoDB` — Hall of Queens portraits + archive
- `VelvetPortalDB` — candidate applications, review profiles, logo/settings
- `VelvetSystemDB` — application mirror vault
- browser ke saare `velvet_*` stored keys (logos, settings waghaira)

**Import / Restore** → wahi file select karen → confirm → poora system replace ho kar reload ho jata hai.
Naye device/browser pe data le jane ka yehi tareeqa hai.

---

## 🌐 GitHub par upload

Sab files relative paths use karti hain — seedha repo mein daal den:

1. Repo mein **sab files root pe** rakhen (`index.html` zaroor ho).
2. **GitHub Pages** on karen (Settings → Pages → branch `main`).
3. Site: `https://username.github.io/repo/` — Member Login wahan bhi kaam karega.
4. `master/THE_VELVET_MASTER.html` ko offline bhi double-click kar ke khol sakte hain.

---

## 🔄 Dobara build (agar original files badlein)

Original 4 files `/home/user/uploads/` mein rakhen aur chalayen:

```bash
python3 build.py
```

Yeh UI ko bilkul waisa hi rakhte hue nayi protected pages bana dega.


## Cloud security warning
The included TextDB configuration is anonymous, public-link storage. It does not provide private
accounts or access control: anyone who obtains the bucket IDs may read or overwrite stored data.
The current application schema includes member records and credential fields, so do not treat this
as secure storage for real personal information, passwords, or private photos. A genuinely private
multi-device cloud needs an authenticated backend (even if ordinary members never see a login).
