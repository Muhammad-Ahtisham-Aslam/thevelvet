# 🎨 CUSTOMIZE GUIDE — Design & Text kaise change karein

## 0️⃣ MASTER CONTROL — sab se aasan tareeqa (bina kisi command ke!) ⭐

**Ahtisham ke login mein gateway dashboard pe "🎛️ Master Control" card hai** (sirf Ahtisham ko dikhta hai):

- **🔤 Text Change tab:** purana text + naya text likho → "Sab Pages Mein Change Karo" dabao
  → **sab files mein permanent save** (index, apply, gateway, portal, queens, unified, bms + master file ka andar ka content)
- **🖼️ Images Change tab:** page chuno → "Images Dhundo" → image pe click → naya URL likho
  **YA apni picture upload karo** → "Image Change Karo". Uploaded pictures `images/` folder mein jati hain.
- Har change se pehle **automatic backup** `.text-backups/` folder mein ban jata hai.
- Browser mein `Ctrl+Shift+R` (hard refresh) kar ke naya content dekho.
- GitHub pe live site bhi update karni ho to changed files + `images/` folder push kar dena.

⚠️ Master Control **server ke saath** chalta hai (`npm run dev`). GitHub Pages par ye buttons
kaam nahi karenge (wahan files manually push karni hoti hain) — page khud bata dega.

---

## Text change (command wala tareeqa — change-text.js)

Folder mein terminal khol kar:
```bash
node change-text.js "purana text" "naya text"
node change-text.js "purana1" "naya1" "purana2" "naya2"
```
Same engine hai — sab .html + master ke embedded content tak change, backup auto.

---

## 1️⃣ Gateway (login page + dashboards) ka design

**File:** `gateway.html` — top `<style>` mein theme variables:

```css
:root {
  --gold: #f6cf5d;   /* ye change karo → poora theme badal jata hai */
  --bg: #05060a;     /* background */
  ...
}
```

**Example:** `--gold: #ff4d5e;` → poora page red theme.

⚠️ `gateway.html` build.py se **regenerate nahi hoti** — edits hamesha safe. Lekin isme Master
Control ka code bhi hai — usse delete na karna (`mcOverlay`, `openMasterControl` waghaira).

---

## 2️⃣ Landing (index.html) ka design

1. **Top pe `tailwind.config`** — `champagne:` (gold shades) + `obsidian:` (dark shades) ke hex badlo → poora theme
2. **`<style>` block** — `.btn-gold {`, `.btn-outline-gold {`, `.gold-gradient-text {` — buttons/headings

Fonts: Google Fonts `<link>` + `font-family` lines.

*(Landing se public image-change options hata diye gaye hain — ab images sirf Master Control se change hoti hain.)*

---

## 3️⃣ Baqi pages ka design

| Page | Design kahan |
|------|--------------|
| apply.html | small `<style>`: `.velvet-card`, `.velvet-input`, `.btn-gradient` |
| portal.html | `<style>` + Tailwind classes (neon theme) |
| queens.html | `<style>` (velvet dark + gold) |
| unified.html | top `<style>` (nav bar + tabs) |
| bms.html | `<style>` (purple theme) |

---

## ⚠️ 3 ZAROORI BAATEIN

1. **Hamesha `velvet-system` folder wali files edit karo** — `uploads` wali originals sirf build source hain.
2. **build.py dobara chala to** ye files REGENERATE hoti hain (manual edits udd jayenge):
   `index, apply, portal, queens, unified, bms, master/...` — **gateway.html safe** hai.
   👉 Best: originals edit + build.py, YA ek baar build ke baad final files ko hi edit karo aur build.py phir na chalao.
3. **velvet-core.js aur server.js** shared system files hain — design ke liye inhe mat chhedo.

---

## 🚀 Quick Cheatsheet

| Kya badalna hai | Tareeqa |
|-----------------|---------|
| Website ka koi bhi TEXT | Gateway → Master Control → Text Change (ya `node change-text.js`) |
| Website ki koi bhi IMAGE | Gateway → Master Control → Images Change |
| Gate ka gold color | gateway.html → `--gold:` |
| Gate ka background | gateway.html → `body { background:` |
| Landing ka gold | index.html → `champagne:` |
| Landing ke buttons | index.html → `.btn-gold {` |
| Apply form ka purple | apply.html → `.velvet-input` |
| Fonts | har file → Google Fonts `<link>` + `font-family` |

**Test:** edit → save → browser `Ctrl+Shift+R`.

