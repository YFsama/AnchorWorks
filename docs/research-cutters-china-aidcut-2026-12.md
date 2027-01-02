# Chinese Vinyl Cutters & AIDCut — Research Digest (2026-12)

Sources and first-hand decoding behind the 0.21 cutter-compatibility work:
how the domestic (China) HP-GL cutters differ from each other on the wire,
what USB adapters they sit behind, and how **AIDCut** — the CAM software
that ships with Chinese label / die cutters — handles machines, materials
and files. Every number below is marked **confirmed** (a vendor manual, a
driver, or bytes read from a sample file) or **inferred**. Companion
changelog entry: `[0.21.0]` in `CHANGELOG.md`.

## 1. The adapter behind the port (implemented — `plotterIdentify.ts`)

A domestic cutter is almost never a native USB device: it has an RS-232
controller board and a USB-to-serial cable. Windows therefore shows a
COM port belonging to the *cable's chip*, and the chip is the first thing
worth knowing. Table of what `chipForVidPid` recognises:

| VID:PID | Chip | Cutter likelihood | First baud | Driver trouble | Status |
|---|---|---|---|---|---|
| `1A86:7523` | WCH CH340 / CH341 (vendor mode) | **high** | 9600 | — | confirmed (WCH usb.ids) |
| `1A86:7522`, `1A86:7584` | CH340, CH340S | **high** | 9600 | — | confirmed |
| `1A86:5523` | CH341 serial mode (was labelled "CH549") | **high** | 9600 | — | confirmed |
| `1A86:55D4` | CH9102F | **high** | 9600 | — | confirmed |
| `1A86:55D3` | CH343 | **high** | 9600 | — | confirmed (WCH udev rules) |
| `1A86:55D5` | CH9103 / CH9104 family | **high** | 9600 | — | confirmed (WCH udev rules) |
| `4348:5523` | **HL-340** cable — a CH340 clone under WinChipHead's ID; the cable cheap cutters ship with | **high** | 9600 | needs the WCH CH341SER driver | confirmed (USB-ID databases list it under WinChipHead; the CH340 driver is what it takes) |
| `067B:2303` | Prolific PL2303 (HX/HXD/TA/TB) | medium | 9600 | **"PL2303HXA PHASED OUT SINCE 2012"** on Windows 10/11 = counterfeit HX; roll the driver back (pre-2018 Prolific driver) or use a CH340 cable | confirmed (Prolific end-of-life notice, widely reported) |
| `067B:23A3`, `:AAA2`, `:AAA3` | PL2303GC/MX/GT, PL2303 (IODATA), PL2303X — the genuine current parts | medium | 9600 | — | confirmed (Prolific) |
| `0403:6001/6006/6015/6014` | FTDI FT232R / FT231X / FT232H | medium | 9600 | FTDI's 2014 update bricked counterfeit FT232Rs (VID 0000) | confirmed |
| `10C4:EA60`, `:8A8A` | SiLabs CP2102 / CP2102N — grbl boards, some clone boards | medium | 115200 | — | confirmed |
| `0483:5740`, `303A:*` | STM32 / ESP32 native CDC — grbl HAL, Marlin | medium | 115200 | — | confirmed |
| `2341:0043 / 0001 / 8036`, `2A03:0043` | Arduino Uno / Mega / Leonardo — grbl 0.9 / 1.1 | medium | 115200 | clone Uno needs the correct driver | confirmed |

* Windows 10/11 installs the CH340 driver by itself; Windows 7 needs WCH's
  CH341SER — **confirmed** (SparkFun, WEMOS, Keyestudio guides).
* The USB *mode* of the machine matters as much as the cable: the Sunfung
  SF-C350 panel (an AIDCut machine) has **USB Model: Virtual COM / Printer**
  (default *Printer*) — in printer mode Windows lists a printer, not a COM
  port — **confirmed** (Sunfung ST350 manual). The troubleshoot panel now
  says so when no port is found.

### Why a port would not open (implemented — `plotterGate.ts`)

`serialport` reports the OS message *in the system language* plus
`(os error N)`; on a Chinese Windows "拒绝访问 (os error 5)" has no English
word to match, so the number is read first:

| Windows code | Meaning | What the app now says |
|---|---|---|
| 5, 32 | access denied / sharing violation | another program holds the port — close the cutter's own software / serial monitor |
| 2, 3 | file / path not found | the port is gone — replug the cutter |
| 87, 433, 31 | parameter incorrect / no such device / device not functioning | the driver refused — counterfeit or outdated USB-serial driver; reinstall, or try another cable |

Code 433's text ("a device which does not exist was specified") would
otherwise read as "port gone" — the number wins over the words.

## 2. Domestic cutter families on the wire

Almost all of them are **write-only** to existing software: FlatCraft,
InkCut, SignTools and SignMaster send HP-GL and never read an answer, and
no source shows a Chinese board answering `OI;`/`OH;` — which is why 0.21
verifies a link by motion, not by a reply. Per-brand facts (C = confirmed
at the cited source, I = inferred, NF = not found):

| Brand | Models | Language | Baud | Flow control | Board / USB | Quirks that change what we send | Source |
|---|---|---|---|---|---|---|---|
| **Jinka 金卡** (Hefei Kaxing) — incl. **PixMax**, **GoldCut** rebadges | JK720/721/361–1351; NXL, PE/XE/HE; XL Pro/PRO; GH | HP-GL (JK: "DMPL / HPGL"; later boards auto-detect) **C** | 9600 **C** (panel default after RESET) | RTS/CTS per ArtCut's dialog **C** | CH340 / CH341 **C**; XL Pro = `0483:5750` printer class or STM32 CDC "Virtual COM" **C** | **One long HP-GL line overflows the CH340 link and crashes the board — a line break after each `;` fixes it** **C** (London Hackspace). Vendor jobs end `PU0,0;!PG;` **C**. VS/FS: 2019 JK-1351 panel-only, 2025 JK-720 takes software speed **C**. Origin panel-set **C** | FlatCraft `jinka.md`, GH manual |
| **Liyu 力宇** | TC/TMC 631–1261; SC-400…1261; DC, HC | "Commands set: DM/PL, HP/GL" **C** | TC/TMC **19200 fixed** **C** (manual FAQ); SC 9600 **C** (SignTools) | Hardware (SignTools) **C** | **Native CDC** ("CDC RS-232 Emulation Demo", LiyuDrv INF), *not* CH340 **C** | USB or COM, never both **C**; origin = carriage position when LOCAL confirmed **C**; 8 MB buffer survives power-off **C** | Liyu TC manual, SignTools |
| **Creation PCut** + KingCut | CT/CR/CS/CTN, KingCut A/CT/B | HP-GL + DM-PL drivers **C** | 9600 **C**; 38400 reported for CS-1200 / KingCut / some PCut **C** (both panel-set) | Hardware **C**; older boards XON/XOFF **C** | FTDI **C** | **CT630: `PU x,y` lifts but does not move — send `PU;` then `PAx,y;`** **C** (FlatCraft, InkCut #425). Working drivers assert DTR+RTS on open, writes < 4000 B **C**. "DM/PL more reliable" **C** | SignTools, BizSupplies, FlatCraft |
| **Redsail 红帆** | RS-C 360…1360 | HP-GL **C** (manual); DM-PL drivers exist **C** | 9600 **C** | manual lists RTS/CTS and XON/XOFF **C**; SignTools: hardware **C** | CH340 **C** | Origin = carriage spot when OK is pressed in OFFLINE; RESET moves the carriage right and clears data **C**. RS720C mostly failed for InkCut users, RS1360C/1120C worked **C** | Redsail manual V4.0, InkCut table |
| **Vicsign 维克赛** | HL/HP/HS/HSF/HSQ/HW/HWF 330–1600, Q3 | NF in manuals | **38400** **C** (HW, HS manuals) | Hardware RTS/CTS **C** | FTDI **C** | **Origin at the lower-right corner, X grows leftward**; Origin clears coordinates; Reset clears buffer; RS-232 + USB + SD **C** | Vicsign HW/HS manuals |
| **SkyCut 斯卡** | C10/C16/C24, D24/D48 | "compatible with standard HPGL, DMPL" **C** | panel "based on software selected" **C** (values NF) | NF | `0483:5750` printer class **C** | HP-GL at 40 units/mm, absolute moves only, no homing **C**; origin lower-right, set with arrows **C** | Skycut + SignMaster UM, FlatCraft |
| **Rabbit / King Rabbit (Hengxing 恒星)** | HX-360…1780 (G/N/KIII) | "HP-GL / DMPL compatible" **C** | NF | NF | NF | 0.0254 mm/step; free origin; speed/pressure persisted on panel **C** | hxlaser |
| **Teneth** | TH-330L…1600L, T/TS/TK | "DM-PL / HP-GL" **C** | NF | NF | NF | origin and speed/force set at will on the panel **C** | teneth.com |
| **Refine** (= US Cutter MH) | EH/MH-361…1351, RH360 | MH: hpgl+dmpl, EH hpgl, RH360 **DM/PL only** **C** | 9600 **I** | RTS/CTS **C** (InkCut preset) | CH341 **C**; MH MK2 printer class `7447:5419` corrupts bytes every 68–72 B without LF after each command **C** | — | InkCut, FlatCraft |
| **Seiki / SeikiTech** | SK-720…1350 | hpgl + dmpl **C** | NF | NF | NF | InkCut users: serial "Works = Yes" **C** | InkCut table |
| **Secabo** | C30…C120, S, T | "HP-GL and DMPL" **C** | 9600 **C** (SignTools) or "must be 38400" **C** (C III guide) | Hardware **C** | printer class `0483:5750` per SignCut **C** | — | SignTools, Scribd |
| **Kasa, Dika, Gongzheng LGZ, Zhongye, Century, Legend, LIYI** | — | NF for all (Gongzheng LGZ: 9600/8/N/1/hardware per SignTools **C**; LIYI likely = Liyu **I**) | | | | | |

**Cross-brand facts that shaped the generator** (FlatCraft `hpgl.md`, all **C**):
units 40/mm (0.025 mm) is the norm (some boards 1000 or 1021 per inch);
**never send negative coordinates** to Chinese boards; **`PR` is ignored by
some**; `FS` means grams on some boards and levels on others; the USCutter
LaserPoint stays "Waiting" unless the job ends `PU0,0;`; a Vevor EH-720TS
never replies but takes `VS` 20–400 mm/s and `FS` ≤ 500 g.

### What was implemented from this (0.21.0)

| Fact | Change |
|---|---|
| CT630 does not travel on `PUx,y`; negatives rejected; `PR` ignored | every travel is `PU;PAx,y;` (absolute, non-negative); the nudge is `PU;PA0,0;PA120,0;PA0,0;` |
| Liyu TC 19200, Vicsign 38400, Jinka / Creation / Redsail 9600 | profiles `liyu-tc`, `vicsign`, `jinka-jk`, `creation-pcut`; the Roland-compatible (China) profile names the rest |
| Vendor software sets RTS/CTS; a USB adapter may not wire CTS | every domestic profile stays on *none (paced)* — output always flows; the setting is explained in each profile's notes |
| Liyu native CDC, Vicsign / Creation FTDI, Jinka / Redsail / Refine CH340 | adapter table (`plotterIdentify.ts`) and the port picker name the chip |
| `0483:5750` printer-class boards (Jinka XL Pro/PRO, SkyCut, Secabo, Vevor, MakerCraft, SAGA, US Cutter) | no COM port at all — the *no port* hint and the profiles say to switch USB mode to Virtual COM |
| Vicsign origin lower-right | documented in the profile; a real right-hand origin (mirror X) is backlog |
| DM-PL is the only language on Refine RH360 / Vevor KH-870 and "more reliable" on some Creation / Liyu boards | **DM-PL shipped in 0.21.0** as a fourth command type (`src/lib/dmpl.ts`), built from the primer below and labelled unverified on hardware |

### DM-PL primer (what the 0.21.0 DM-PL output is built from)

Classic DM/PL (Houston Instruments) is *not* HP-GL compatible (Wikipedia).
Working byte patterns: init `;:H A EC1` (EAGLE driver) or `;:HAEC1`
(InkCut mode 1); absolute mode `A`; moves are space-separated **without**
semicolons — `U x,y ` pen up, `D x,y ` pen down; tool `EC1` / `ECN` (N =
native 0.025 mm units); speed `V`; **force is `BP`, not `F`**; job end `@`
or `P0 @`; `;:H` re-origins at the current head position. A Chinese DM/PL
board in practice (Vevor KH-870 capture, FlatCraft): `;:H A L0 ECN U`
init, `U/D x,y ` moves, `@` end, `V` ignored (panel rules), 0.025 mm units.
Pitfalls: two framing styles (spaces vs `;`), `BP` not `F`, `V` often
ignored, no `IN;` equivalent, never mix in HP-GL `FS`/`VS`/`SP`.

<!-- BRANDS-END -->

## 3. AIDCut — what it is

| Fact | Status | Source |
|---|---|---|
| Windows CAM/cutting package: standalone editor + CorelDRAW and Illustrator output plugins, shipped on the machine's USB stick | confirmed | Sunfung ST350 manual; Scribd 893997171 |
| Branding tied to **Shenzhen Lifeng Electromechanical** (lifengcnc.com lists "lifengtec / aidcut", YouTube "LIFENG TEC"); Lifeng being the *developer* is inferred | confirmed / inferred | lifengcnc.com |
| Ships with: Sunfung SF-C350 / ST350 / SF-350air, Lifeng SF-350 series (A4/A3/A3+), BJ-350, SR-350/530MAX, flatbeds FC-7050/1290/1209PRO, servo plotters RC-490…1600; VICUT GC-180 ("AIDCut-CAM") | confirmed | lifengcnc.com, sunfung-tech.com, accio.com |
| Versions seen: AIDCut-LABEL V5.0.5, V5.0-Net, 5.1.2, 5.1.4.2; AIDCut.exe 5.0.1.1330 (older 4.2–4.5) | confirmed | manuals, Software Informer |
| Install: choose language → components (AIDCut-LABEL, CDR plugin, AI plugin) → **serial number from the USB stick** → "select vendor and machine model — default is fine" → detects CorelDRAW/AI versions → activation | confirmed | Sunfung ST350 manual |

### How it handles the machine

* **Interfaces**: USB (virtual COM **or** printer), LAN, optional WiFi, and
  **offline cutting from a U-disk** (pick the file on the panel; a QR-code
  file is auto-recognised for continuous cutting) — confirmed (Sunfung ST350
  manual). The `.cut` file is therefore also the machine's native job format.
* **Panel does the physics**: speed (mm/s) and force (g) are set on the
  machine's PV screen; the panel has a *Test* button (pressure test cut),
  paper feed, sensor detection, CN/EN, IP/port — confirmed. No public
  evidence of force/speed being sent from the PC, of a material library, or
  of per-layer speed/force — not found.
* **Origin** is set on the panel before cutting ("设置原点并进行切割操作")
  — confirmed (quick guide); the exact keystrokes are not public.
* Command language, baud rates and the USB chip are **not public**.

### How it handles contour / CCD work

* Two output modes: **normal cut** and **contour (trace-edge) cut** —
  confirmed (Youku playlist "AIDCut系列软件常见操作": 普通切割 / 轮廓巡边 /
  .cut 打开 / 文本转曲线 / 加工速度慢的调整).
* Camera calibration is a first-class, *panel-driven* loop: Offset Test
  (camera-to-blade, factory calibrated), fill-light brightness (lower for
  reflective material), camera offset X/Y, scan area 18×18 or 10×10 mm, a
  *Contour Error* screen showing ±0.2 mm deviation with move-left/up and
  **Auto Calibrate**, and background-colour learning that needs an 18×18 mm
  blank patch — confirmed (Sunfung ST350 manual). Lifeng flatbeds read
  5 mm circular 4-point marks — confirmed (lifengcnc.com).
* Plugin toolbar: Add mark, Trace Line, Cut Contour, Cut MODLE, Set as
  TraceLine, Auto Copys, Add form, **Cut Quickly**, **Merge common segments**,
  Activate/Deactivate — confirmed (manual screenshot).

## 4. The `.cut` file — decoded from a real sample

A vendor-supplied sample (`4.cut`, 1,521,312 bytes — a coffee brand's
label sheet) was parsed byte by byte. Everything in this section is
**confirmed from the bytes** unless marked inferred.

### Container
* **MFC `CArchive`** stream. Strings are `FF FE FF <len:u8> <UTF-16LE>`;
  a class is written once as `FF FF <schema:u16> <len:u16> <name>` and
  afterwards referenced as `80 0N` (class index 1 = `CDrawClipImage`,
  3 = `CDrawPLT`; index 2 is presumably the document class).
* **File header** (before the first object): version 1; strings `"4.7"`,
  `"12.1"`, `"1"`, `"2.0"`, `"1"`, `"20.0mm"` ×2, `"10.0"`; doubles 1.5, 0,
  0, 18.139, 64.509; u32 1, 4, **297, 420, 555**. 297 × 420 is an A3 page
  in mm and "20.0mm" a margin; the rest are tool/material parameters whose
  meaning is **inferred** (555 ≈ sheet length incl. margins).

### Objects
* **552 × `CDrawPLT`** — one vector object each: `[schema 7][version 1]`
  then attributes (a double ≈3.0006, two `COLORREF`s = 0x002C3D66 — a dark
  brown, i.e. a per-object pen/layer colour — a double 1.0, more small
  fields) and **one GDI+ path**.
* **3 × `CDrawClipImage`** — a clipped picture: bounding box as doubles
  (x, y, w, h), the **clip contour** (a GDI+ path), a scale (1.762 units
  per pixel on both axes), an affine transform (1,0,0,1 + translate), and a
  bitmap header `[u32 w][u32 h][16 zero bytes][u32 0x0026200A = GDI+
  PixelFormat32bppARGB][u32 stride][u32 bytes]` followed by top-down BGRA
  pixels. All three bitmaps are opaque flat fills (a cream background) — the
  printed artwork is not in the file, only the colour patch the contour
  clips.
* Each image card also carries a 3-point path spanning it corner to corner
  — the diagonal guide line visible in the sheet (purpose **inferred**:
  placement / orientation guide).

### Path encoding
```
u32 n
n × { f32 x, f32 y, u8 type }      // GDI+ PathPointType: 0 Start, 1 Line,
                                   // 3 Bezier (runs of 3: c1, c2, end),
                                   // flag 0x80 CloseSubpath (129, 131)
```
Sample: ~487 path arrays, ~49,000 points (77 % Bezier), ~2,500 figures, 910
closed. Text is stored as outlines (the plugin's 文本转曲线), corner radii
are true Béziers with the GDI+ kappa (0.4477).

### Units and content
* Every label size is round in **1/100 inch**: the recipe card 4.3 × 5.8 in,
  bag label 4.2 × 2.8 in, round sticker Ø 2.8 in, margin 0.2 in, corner
  radius 0.1 in, inset 0.075 in. Unit = **1/100 in (0.254 mm)** — inferred
  with high confidence. The sheet spans 20.7 × 20.3 in (≈ 525 × 516 mm),
  which fits a 530 mm sheet-fed cutter.
* **Nested offsets are materialised as separate objects**: 430×580 clip →
  390×540 rounded cut line (20 units in) → 375×525 (7.5 further in); one
  logo has nine concentric rounded squares 7.15 units apart. The software
  computes offsets and nesting up front; the file is plain geometry.
* A ring of small holes (Ø 0.07 in) around one label, hang-tag holes, and
  concentric circles are all ordinary closed paths.

### What this says about AIDCut's approach
1. The file is **self-contained and dumb**: outlines, offsets and nesting
   precomputed, one colour per object, a low-res raster only where a
   picture is clipped — the machine needs no fonts, no offset logic and no
   barcode/QR lookups beyond "open this file".
2. Units are inches-based (1/100 in) while the page and its margins are
   in mm — the document mixes the two.
3. Everything that needs a human at the machine (origin, force, speed,
   camera calibration, paper feed) lives on the panel, not in the file.

## 5. What Anchorworks takes from this

| AIDCut / vendor practice | Anchorworks |
|---|---|
| "Select vendor and machine model" at install | machine profiles with per-brand baud/flow/quirks (`machineProfiles.ts`), extended in this wave |
| USB Virtual COM / Printer switch | troubleshoot panel now says so when no COM port is found |
| Chip-specific driver troubles | `driverNote` on the adapter table, printed under the ports found |
| Test cut and force on the panel | app-side test cut at the blade position, force/speed left blank = panel |
| Merge common segments, nested offsets, text to outlines | already there: Cut Contour offsets, Make Sticker; shared-edge merging is a backlog candidate |
| `.cut` as an offline job format | HP-GL *Save File* covers clones with a U-disk port; a `.cut` **import** is feasible (the format above) and is a backlog candidate |
| CCD contour cut with panel-driven calibration | out of scope (needs the camera); registration-mark output for Graphtec ARMS / Roland exists |

## 6. Not public (explicitly)
* AIDCut's command language, baud rates, USB chip, licensing internals.
* The vendor/model list of its installer and the field list of its output
  dialog (manual screenshots are image-only).
* A Chinese-language official AIDCut site or download portal (none found).
* PRO-600's vendor; the "Multi sheets cutter" procedure text.

## 7. The operator screen, item by item (2027-01-02)

Two screenshots of the live 轮廓切割 (contour cut) dialog and its main window
were compared with 0.22.0. What the vendor software offers, and where
Anchorworks stands after this pass:

| AIDCut | Anchorworks | Where |
|---|---|---|
| 端口设置 / baud / flow | ✅ port list with adapter chips, 9600 / no flow for clones | *Machine & debug* |
| Auto-connect | ✅ the port that worked last time > CH340 > the only USB port; reconnects on open | `plotterConnect.ts` |
| Connection shown | ✅ three honest states; **Nudge the head** proves a silent machine | the machine bar |
| 预览 / 定位 | ✅ the placement picture: material, ⊕ start point, the job as the blade travels it, red outside | *Cutting* tab |
| 预览切割 / 切割路径 | ✅ preview, path list, annotated code in Chinese, rehearsal | *Job & output* |
| 水平 / 垂直偏移值 | ✅ (this pass) the marks' stand-off from the artwork, two inputs | *Job & output* |
| 右侧 / 底端 | ✅ (this pass) right and bottom page-edge distances | the placement picture |
| 段数 / Mark线宽 / 20 mm | ⚠️ four mark styles + size; no segment count / line weight (the marks are one cut line by design) | — |
| 添加标记点 · 标记纸张方向 · 使用白色标记点 | ⚠️ print → cut adds the printer's own marks; no paper-direction mark, no white marks (backlog item 14) | `printMarks.ts` |
| 自动复制（材料宽度 / 高度 + 间距） | ✅ (this pass) *Fill the material* from the told width and length | `cutPreview.fitArray` |
| 单版打印间距（补偿到进纸） | ❌ paneling (backlog item 15) | — |
| 指定标记点段恢复切割 | ✅ (this pass) *Resume from path k* on the job card and on every record | `plotterResume.ts` |
| 数据传输进度 | ✅ bytes / percent / ETA / path k of n / head position | the job card |
| 切割记录（作业名 / 切割类型 / 数量 / 删除） | ✅ (this pass) cut records with their bytes: again, resume, delete, clear | `plotterRecords.ts` |
| 刷新端口 / 刻绘输出 / 结束 / 存U盘文件 | ✅ Refresh ports / Start cut / Stop / Save File | the Cutting tab, *Machine & debug* |

## Sources
* lifengcnc.com — http://www.lifengcnc.com/products/
* Sunfung — https://sunfung-tech.com ; ST350 manual: https://www.aaetum.com/brosur/Sunfung_ST350_Manual.pdf
* AIDCut manuals (image-only) — Scribd 893997171, 893998267, 1078960779, 1078961002
* Youku playlist 52219044 (AIDCut系列软件常见操作); Bilibili BV1Ry4y1b7WM (CCD 对位)
* accio.com/plp/aidcut-software ; cutter1.software.informer.com/5.0
* WCH usb.ids / udev rules — https://github.com/WCHSoftGroup/ch343ser_linux ; https://the-sz.com/products/usbid/index.php?v=0x1A86
* CH340 driver guides — https://learn.sparkfun.com/tutorials/how-to-install-ch340-drivers/all ; https://www.wemos.cc/en/latest/ch340_driver.html
* Prolific PL2303 end-of-life notice (PL2303HXA PHASED OUT)
* Sample file: `4.cut` (vendor-supplied), parsed with read-only scripts outside the repository
* FlatCraft protocol research (the most hardware-validated source on Chinese HP-GL boards) — https://github.com/jordiboehme/flatcraft/blob/main/docs/protocol/hpgl.md , …/research/jinka.md
* InkCut — device manifest https://github.com/inkcut/inkcut/blob/master/inkcut/device/drivers/manifest.enaml , community table https://github.com/inkcut/inkcut/blob/master/docs/supported-devices.md , DM-PL https://github.com/inkcut/inkcut/blob/master/inkcut/device/protocols/dmpl.py , issue #425 (CT630), #448 (SkyCut)
* SignTools 4 per-model pages — https://www.signtools4.com/setup_cutter.htm (Liyu SC-631E, Creation CT1200, Redsail RS800C, Secabo C60III, Gongzhend LGZ)
* Manuals — Liyu TC https://uscutter.com/content/PDFs/tc_manual.pdf ; Vicsign HW https://www.vicsign.com/uploads/20190806/Vicsign-HW-series-users-manual.pdf ; Redsail https://www.hflaser.com/pdf/redsail%20cutting%20plotter.pdf ; Jinka GH (signdepot.eu) ; Skycut + SignMaster (iloveknk.com)
* London Hackspace cutter wiki (Jinka CH340 line-break fix) — https://wiki.london.hackspace.org.uk/view/Equipment/OldVinylCutter
* CH340 after the Nov-2024 Windows updates — https://learn.microsoft.com/en-us/answers/questions/3937558/usb-serial-ch340-chipset-not-working-after-windows ; https://rckeith.co.uk/usb-ch340-driver-problems
* Prolific PL2303HXA phased out — https://support.carmanah.com/article/445-serial-to-usb-adapter-issue
* DM/PL — https://en.wikipedia.org/wiki/DMPL ; DMP-60C manual (git.nospace.at/manuals)
