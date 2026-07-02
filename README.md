# DocScan – Angular PWA demo za skeniranje dokumentov

Demo aplikacija, ki v realnem času zazna dokument v kadru kamere, ga označi z zelenim okvirjem in ob zajemu vrne perspektivno poravnan, obrezan dokument. Podpira tudi nalaganje slike z ročnim popravljanjem kotov.

## Zagon

```bash
npm install
npm start            # razvojni strežnik na http://localhost:4200
```

Produkcijski build + preizkus PWA (service worker deluje samo v produkcijskem buildu):

```bash
npm run build
npm run serve:prod   # http://localhost:8080
```

> **Kamera zahteva varen kontekst**: `localhost` deluje, na drugi napravi (telefonu) pa potrebuješ HTTPS. Za hiter test na telefonu: `npx ngrok http 8080` ali podoben tunel.

## Funkcionalnost

**Zavihek Kamera**
- živi prikaz zadnje kamere (`facingMode: environment`, ideal 1920×1080)
- real-time detekcija dokumenta z zelenim okvirjem in kotnimi točkami
- sprožilec zajame kader v polni resoluciji in vrne perspektivno obrezan dokument

**Zavihek Naloži sliko**
- samodejna detekcija kotov ob nalaganju
- vlečljivi koti z lupo (povečanim izsekom) za natančen ročni popravek
- zatemnitev območja izven izbranega štirikotnika
- »Obreži in shrani« izreže iz originala v polni resoluciji

**Rezultat**: prikaz + prenos kot JPG.

## Arhitektura in odločitve za performanco

| Odločitev | Zakaj |
|---|---|
| OpenCV.js (WASM) za detekcijo | Canny + `findContours` + `approxPolyDP` je robustno; `warpPerspective` da raven dokument, ne le bounding box. |
| Detekcija na pomanjšani sliki (360 px) | Detekcija robov ne rabi polne ločljivosti; zajem in izrez gresta iz polne resolucije videa. ~10× hitreje. |
| Throttlan rAF loop (detekcija ~8×/s) | Prikaz teče 60 fps, detekcija pa le vsakih 120 ms (`DETECT_INTERVAL` v `camera-scan.component.ts`). |
| `NgZone.runOutsideAngular` za rAF | Brez Angular change detection na vsak frame. |
| Glajenje kotov (lerp 0.45) + toleranca 6 zgrešenih framov | Okvir ne trese in ne utripa. |
| OpenCV lazy iz `assets/opencv/opencv.js` | ~10 MB se naloži šele ob uporabi; service worker (`ngsw`) ga cachira → offline delovanje. Nalaga se prek `<script>` taga, ker UMD build referencira Node `fs`/`path` in ga esbuild ne more bundlati. |
| `willReadFrequently: true` na procesnem canvasu | Hitrejši `getImageData`/`imread` na CPU. |

## Ključne datoteke

```
src/app/services/document-detector.service.ts   # OpenCV loader, detekcija, warp, urejanje kotov
src/app/components/camera-scan.component.ts     # kamera, rAF loop, overlay, zajem
src/app/components/upload-edit.component.ts     # nalaganje, vlečljivi koti, lupa
src/app/app.component.ts                        # zavihka + prikaz rezultata
```

## Nastavljivi parametri

- `PROC_WIDTH` (360) – širina slike za detekcijo; višje = natančneje, počasneje
- `DETECT_INTERVAL` (120 ms) – frekvenca detekcije
- Canny pragova (60/160) in `minArea` (12 % kadra) v `detectDocument()`
- `EDIT_MAX` (1200) – velikost slike za urejanje pri nalaganju

## Detekcijski algoritem (v2)

Detekcija gradi kandidatne štirikotnike iz treh kanalov in izbere najboljšega s točkovanjem:

1. **Canny** z Otsu-izpeljanima pragoma + morfološki CLOSE (klasični robovi)
2. **Otsu binarizacija svetlosti** (svetel papir na temnejši podlagi)
3. **Nizka nasičenost + visoka svetlost** v HSV (bel papir na barvni/teksturirani podlagi, npr. usnje)

Iz vsakega kanala se za vsak dovolj velik obris tvorita dva kandidata: konveksna ovojnica z `approxPolyDP` (naraščajoči epsilon) in `minAreaRect`. Zmagovalec = največji produkt **podpore robov** (delež oboda štirikotnika, ki leži na močnem Sobel gradientu) × **rektangularnosti** × relativne velikosti. Če najboljši kandidat nima vsaj 45 % podpore robov, detekcija raje vrne "ni najdeno", kot da bi ponudila napačen okvir.

> **Past, ki je povzročala črn ekran:** Emscriptenov OpenCV modul je *thenable* (ima lastno `.then`). Če ga podaš v `Promise.resolve()`, ga Promise rekurzivno razrešuje v neskončnost in obljuba se nikoli ne izpolni. Loader zato pred `resolve` odstrani `then` (glej `document-detector.service.ts`). Poleg tega se naložena slika in privzeti koti zdaj izrišejo takoj, detekcija pa teče asinhrono z obravnavo napak – platno nikoli ne ostane prazno.

## Ideje za nadgradnjo

- detekcija v **Web Workerju** z `OffscreenCanvas` (glavna nit povsem prosta)
- indikator stabilnosti + samodejni zajem, ko okvir miruje ~1 s
- filtri po izrezu (adaptivni threshold za "črno-beli sken", izboljšava kontrasta)
- izvoz v PDF (npr. jsPDF) in večstranski dokumenti
- `ImageCapture.takePhoto()` za še višjo resolucijo od video streama, kjer je podprt
