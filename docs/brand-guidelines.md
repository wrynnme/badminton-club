# Brand Guidelines — ก๊วนแบด (Kuanbad)

Source of truth ของแบรนด์ ใช้เทียบเวลา audit / เพิ่ม surface ใหม่.
บันทึกจาก brand review 2026-07-21 — เอกสารนี้ตามหลังโค้ดจริงเสมอ ถ้าขัดกันให้แก้ที่ใดที่หนึ่งแล้ว sync.

## 1. ชื่อแบรนด์

| บริบท | ค่า | ที่อยู่ |
|---|---|---|
| ชื่อไทย (canonical) | **ก๊วนแบด** | `nav.brand` + `home.hero.title` (th) |
| ชื่อ latin (ล็อกแล้ว 2026-07-21) | **Kuanbad** — K ใหญ่ตัวเดียว ไม่ใช่ KuanBad/KUANBAD | `nav.brand` + `home.hero.title` (en) |
| Tagline | หาก๊วนตีแบดง่ายๆ | metadata + manifest (`src/app/layout.tsx`, `src/app/manifest.ts`) |
| โดเมน | kuanbad.vercel.app | `metadataBase` |

กติกา: ห้ามใช้คำสามัญ ("Badminton Club") แทนชื่อแบรนด์ใน UI. ใน copy ทั่วไป "ก๊วน/club" เป็นคำสามัญใช้ได้ปกติ — เป็นชื่อแบรนด์เฉพาะเมื่อสะกด "ก๊วนแบด"/"Kuanbad" เต็ม.

## 2. โลโก้

- Source of truth: `public/logo/kuanbad.svg` (figure น้ำเงิน+ส้ม, ไม่มี wordmark ในไฟล์)
- Render ผ่าน `<BrandLogo>` (`src/components/brand-logo.tsx`) เท่านั้น — ห้าม `<Image src="/logo/...">` ตรงๆ
- Pattern: โลโก้เป็น decorative (`alt=""`) + ชื่อแบรนด์เป็น text ข้างๆ จาก `nav.brand` — screen reader อ่านชื่อครั้งเดียว
- ขนาดที่ใช้อยู่: header `h-7` · hero หน้า login `h-9` · badge หน้า public `h-4` — กำหนดด้วย height utility + `w-auto` เสมอ
- ไอคอน PNG (`icon-192/512`) ใช้เฉพาะ manifest/favicon ห้ามใช้ใน UI

## 3. สี

คู่สีแบรนด์ = **น้ำเงิน primary + ส้ม brand**. Token source of truth คือ `src/app/globals.css` (Tailwind v4) — **ไม่มี** design-tokens.json แยก อย่าสร้างซ้ำ.

| Token | Light | Dark | ใช้กับ |
|---|---|---|---|
| `--primary` | `oklch(0.488 0.243 264.376)` = `#1447E6` | `oklch(0.424 0.199 265.638)` = `#193CB8` | ปุ่มหลัก, ลิงก์, progress bar |
| `--brand` | `#F18303` | `#F18303` | accent ส้ม = "จุดไฮไลต์" (Trophy ฝั่ง tournament · state "วันนี้" ใน hero ฝั่ง clubs) — ไม่ใช้กับปุ่ม action (นั่นคือหน้าที่ `--primary`) |
| `--accent` / `--secondary` | neutral gray | neutral gray | shadcn hover/selected — **ไม่ใช่สีแบรนด์** |

- `BRAND_THEME_COLOR` (`src/lib/brand.ts`) = hex ของ `--primary` light — แก้ `--primary` เมื่อไหร่ต้อง sync ที่นั่น (มี comment กำกับ)
- สีเขียว LINE `#06C755` ใช้ได้เฉพาะปุ่ม/บริบท LINE (third-party mark)
- โลโก้ Thai QR (`public/thaiqr-logo.png`) เป็น mark ของเครือข่าย PromptPay — แยกจาก `public/logo/` เสมอ, admin เปลี่ยน/ปิดได้

## 4. Typography

| Role | Font | Token |
|---|---|---|
| ตัวพื้น + หัวข้อ | Anuphan (thai+latin, 300–700) | `--font-sans` (และ `--font-heading` ชี้มาที่เดียวกัน) |
| ตัวเลขสกอร์บอร์ด | Chakra Petch | `--font-display` |
| โค้ด/เวอร์ชัน | Geist Mono | `--font-geist-mono` |

## 5. น้ำเสียง (voice)

**ในแอป (catalog `messages/`):** ห้วน กระชับ ตรงประเด็น — ไม่มีหางเสียง ครับ/ค่ะ/นะ, emoji ใช้น้อยมากเฉพาะจุด functional (🎉 ✅ ⚠️). ตัวอย่าง register: "สร้างก๊วน. ชวนเพื่อน. ลงชื่อเล่น. จบ." EN ต้อง match ทั้งจังหวะและความ casual ("Create a club. Invite friends. Sign up to play. Done.").

**LINE bot (`src/lib/bot-messages.ts`):** อุ่นกว่าโดยตั้งใจ — มี "นะ" ได้, emoji นำหน้าเกือบทุกข้อความ (✅ ❌ 🏸), เป็นภาษาไทยเสมอไม่ตาม locale (convention เดิมของโปรเจกต์). **การที่ข้อความ LINE ไม่เอ่ยชื่อแบรนด์/ไม่แนบลิงก์แอปเป็นการตัดสินใจ** — ให้ข้อความในกลุ่มเนียนเป็นผู้ช่วยของก๊วน ไม่ใช่โฆษณาแอป. จะเปลี่ยนต้องคุยก่อน.

## 6. กติการาย surface

- **หน้า public (`(public)` route group):** ต้องมี brand badge "สร้างด้วย ก๊วนแบด" (`nav.madeWith`) ที่ footer ของ layout — เป็นจุดระบุตัวตนเดียวสำหรับคนเข้าจากลิงก์แชร์
- **สลิป/บิล (rasterized PNG):** hex ล็อกเป็น light theme ตายตัว (dom-to-image ไม่ resolve CSS var) — ไม่มีสีแบรนด์ = ยอมรับแล้ว
- **PWA `theme_color`:** ใช้ค่า light เท่านั้น (ข้อจำกัด manifest)

## 7. Checklist ตอน audit รอบหน้า

- [ ] ชื่อแบรนด์สะกดถูกทั้ง 2 locale (ก๊วนแบด / Kuanbad) — ไม่มี "Badminton Club" โผล่ใหม่
- [ ] โลโก้ทุกจุดผ่าน `<BrandLogo>` + มี wordmark text ข้างๆ
- [ ] ไม่มี hex สีแบรนด์ hardcode ใหม่นอก `brand.ts` / `globals.css` (ยกเว้นสลิป rasterized)
- [ ] `BRAND_THEME_COLOR` ยังตรงกับ `--primary` light
- [ ] string ใหม่เข้า catalog ทั้ง th+en, register ตรงตามข้อ 5
- [ ] surface public ใหม่มี brand badge

ช่องว่างที่รู้แล้วยังไม่แก้ (จาก review 2026-07-21): ไม่มี footer ฝั่ง `(app)` (ยอมรับไว้ก่อน — web-app ไม่บังคับ). ปิดแล้ว v0.55.2: ส้ม `--brand` ฝั่ง clubs (hero "วันนี้") · TH hardcode ใน `share-link-row`/`loading-spinner` → key `common.copyLink/copyFailed/loading` · `nav.guest` แปลครบ.
