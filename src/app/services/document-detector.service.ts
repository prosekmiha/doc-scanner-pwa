import { Injectable } from '@angular/core';

export interface Point { x: number; y: number; }
export type Quad = [Point, Point, Point, Point]; // TL, TR, BR, BL

const LOAD_TIMEOUT_MS = 20000;

/**
 * Lazy-naloži OpenCV.js (WASM) in ponuja:
 *  - detectDocument(): večkandidatna detekcija dokumenta (Canny / Otsu /
 *    nasičenost) s točkovanjem po podpori robov – robustno tudi na
 *    teksturiranih in svetlih podlagah
 *  - warpToDocument(): perspektivna korekcija + obrez po podanih kotih
 *
 * Za performanco: detekcijo vedno kliči na POMANJŠANI sliki (~360 px širine),
 * warp pa na polni resoluciji.
 */
@Injectable({ providedIn: 'root' })
export class DocumentDetectorService {
  private cv: any = null;
  private loading: Promise<any> | null = null;

  /** Lazy nalaganje OpenCV.js iz assets – pokliči čim prej (npr. ob odprtju taba). */
  load(): Promise<any> {
    if (this.cv) return Promise.resolve(this.cv);
    if (this.loading) return this.loading;

    this.loading = new Promise<any>((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error('OpenCV.js se ni naložil v ' + LOAD_TIMEOUT_MS / 1000 + ' s')),
        LOAD_TIMEOUT_MS);

      const finish = (cv: any) => {
        // POZOR: Emscriptenov modul je "thenable" – če ga damo v resolve(),
        // ga Promise rekurzivno razrešuje prek njegove .then in se NIKOLI
        // ne razreši. Zato .then odstranimo, preden ga vrnemo.
        try { delete cv.then; } catch { /* ignore */ }
        clearTimeout(timeout);
        this.cv = cv;
        resolve(cv);
      };

      const script = document.createElement('script');
      script.src = 'assets/opencv/opencv.js';
      script.async = true;
      script.onerror = () => { clearTimeout(timeout); reject(new Error('OpenCV.js ni dosegljiv (assets/opencv/opencv.js)')); };
      script.onload = () => {
        const g: any = (window as any).cv;
        if (g && typeof g.then === 'function') {
          g.then((mod: any) => finish(mod));
        } else if (g && typeof g.Mat === 'function') {
          finish(g);
        } else if (g) {
          g.onRuntimeInitialized = () => finish(g);
          const poll = setInterval(() => {
            if (typeof g.Mat === 'function') { clearInterval(poll); finish(g); }
          }, 50);
        } else {
          clearTimeout(timeout);
          reject(new Error('Globalni cv ni na voljo'));
        }
      };
      document.head.appendChild(script);
    });
    // Ob napaki dovoli ponovni poskus
    this.loading.catch(() => { this.loading = null; });
    return this.loading;
  }

  get isReady(): boolean { return !!this.cv; }

  /**
   * Poišče dokument na canvasu. Trije kandidatni kanali (robovi, svetlost,
   * nasičenost), vsak da štirikotnike (konveksna ovojnica + minAreaRect);
   * zmaga kandidat z najboljšo podporo robov × rektangularnostjo × velikostjo.
   * Vrne kote v koordinatah canvasa (TL, TR, BR, BL) ali null.
   */
  detectDocument(canvas: HTMLCanvasElement): Quad | null {
    const cv = this.cv;
    if (!cv) return null;

    const src = cv.imread(canvas);
    const rgb = new cv.Mat(); const gray = new cv.Mat(); const blur = new cv.Mat();
    const gx = new cv.Mat(); const gy = new cv.Mat(); const grad = new cv.Mat();
    const hsv = new cv.Mat(); const ch = new cv.MatVector();
    const edges = new cv.Mat(); const binm = new cv.Mat();
    const sLow = new cv.Mat(); const vHi = new cv.Mat(); const paper = new cv.Mat();
    const tmp = new cv.Mat();
    const k5 = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(5, 5));
    const k7 = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(7, 7));

    const cands: Quad[] = [];
    let best: Quad | null = null;

    try {
      cv.cvtColor(src, rgb, cv.COLOR_RGBA2RGB);
      cv.cvtColor(rgb, gray, cv.COLOR_RGB2GRAY);
      cv.GaussianBlur(gray, blur, new cv.Size(5, 5), 0);
      cv.Sobel(blur, gx, cv.CV_32F, 1, 0);
      cv.Sobel(blur, gy, cv.CV_32F, 0, 1);
      cv.magnitude(gx, gy, grad);

      const A = src.rows * src.cols;
      const minA = A * 0.12; // dokument naj pokriva vsaj 12 % kadra
      const maxA = A * 0.97;

      // Kanal A: Canny z Otsu-izpeljanima pragoma + CLOSE (zapre vrzeli)
      const otsu = cv.threshold(blur, tmp, 0, 255, cv.THRESH_BINARY + cv.THRESH_OTSU);
      cv.Canny(blur, edges, 0.5 * otsu, otsu);
      cv.morphologyEx(edges, edges, cv.MORPH_CLOSE, k5);
      this.quadsFromMask(cv, edges, minA, maxA, cands);

      // Kanal B: Otsu binarizacija svetlosti (svetel papir na temnejši podlagi)
      cv.threshold(blur, binm, 0, 255, cv.THRESH_BINARY + cv.THRESH_OTSU);
      cv.morphologyEx(binm, binm, cv.MORPH_OPEN, k7);
      this.quadsFromMask(cv, binm, minA, maxA, cands);

      // Kanal C: nizka nasičenost + visoka svetlost (bel papir na barvni/teksturirani podlagi)
      cv.cvtColor(rgb, hsv, cv.COLOR_RGB2HSV);
      cv.split(hsv, ch);
      cv.threshold(ch.get(1), sLow, 0, 255, cv.THRESH_BINARY_INV + cv.THRESH_OTSU);
      cv.threshold(ch.get(2), vHi, 0, 255, cv.THRESH_BINARY + cv.THRESH_OTSU);
      cv.bitwise_and(sLow, vHi, paper);
      cv.morphologyEx(paper, paper, cv.MORPH_OPEN, k7);
      cv.morphologyEx(paper, paper, cv.MORPH_CLOSE, k7);
      this.quadsFromMask(cv, paper, minA, maxA, cands);

      // Točkovanje: podpora robov × rektangularnost × relativna velikost
      let bestScore = 0;
      let bestEdge = 0;
      for (const q of cands) {
        const es = this.edgeSupport(q, grad);
        const score = es * this.rectangularity(cv, q) * Math.sqrt(this.quadArea(q) / A);
        if (score > bestScore) { bestScore = score; bestEdge = es; best = q; }
      }
      // Če najboljši kandidat ne leži na robovih, raje ne vrnemo ničesar
      if (bestEdge < 0.45) best = null;
    } finally {
      [src, rgb, gray, blur, gx, gy, grad, hsv, edges, binm, sLow, vHi, paper, tmp, k5, k7]
        .forEach(m => m.delete());
      ch.delete();
    }
    return best;
  }

  /** Iz binarne maske izlušči kandidatne štirikotnike (hull-approx + minAreaRect). */
  private quadsFromMask(cv: any, mask: any, minArea: number, maxArea: number, out: Quad[]): void {
    const contours = new cv.MatVector();
    const hierarchy = new cv.Mat();
    cv.findContours(mask, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
    for (let i = 0; i < contours.size(); i++) {
      const c = contours.get(i);
      const area = Math.abs(cv.contourArea(c));
      if (area >= minArea && area <= maxArea) {
        const hull = new cv.Mat();
        cv.convexHull(c, hull);
        const peri = cv.arcLength(hull, true);
        for (const epsf of [0.02, 0.03, 0.05, 0.08, 0.12]) {
          const approx = new cv.Mat();
          cv.approxPolyDP(hull, approx, epsf * peri, true);
          if (approx.rows === 4) {
            const pts: Point[] = [];
            for (let r = 0; r < 4; r++) {
              pts.push({ x: approx.data32S[r * 2], y: approx.data32S[r * 2 + 1] });
            }
            out.push(this.orderCorners(pts));
            approx.delete();
            break;
          }
          approx.delete();
        }
        hull.delete();
        // Zavrten pravokotnik je odličen kandidat, kadar hull-approx odpove
        const rect = cv.minAreaRect(c);
        const box = cv.RotatedRect.points(rect);
        out.push(this.orderCorners(box.map((p: any) => ({ x: p.x, y: p.y }))));
      }
      c.delete();
    }
    contours.delete();
    hierarchy.delete();
  }

  /** Delež vzorčenih točk oboda, ki ležijo na močnem gradientu (pravi rob). */
  private edgeSupport(quad: Quad, grad: any): number {
    let hit = 0, total = 0;
    const rows = grad.rows, cols = grad.cols, data = grad.data32F;
    for (let i = 0; i < 4; i++) {
      const a = quad[i], b = quad[(i + 1) % 4];
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      const n = Math.max(8, Math.round(len / 4));
      for (let k = 0; k < n; k++) {
        const t = 0.05 + 0.9 * (k / (n - 1));
        const x = Math.round(a.x + (b.x - a.x) * t);
        const y = Math.round(a.y + (b.y - a.y) * t);
        let v = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const yy = Math.min(rows - 1, Math.max(0, y + dy));
            const xx = Math.min(cols - 1, Math.max(0, x + dx));
            v = Math.max(v, data[yy * cols + xx]);
          }
        }
        if (v > 40) hit++;
        total++;
      }
    }
    return total ? hit / total : 0;
  }

  private quadArea(q: Quad): number {
    let a = 0;
    for (let i = 0; i < 4; i++) {
      const p = q[i], r = q[(i + 1) % 4];
      a += p.x * r.y - r.x * p.y;
    }
    return Math.abs(a) / 2;
  }

  private rectangularity(cv: any, quad: Quad): number {
    const m = cv.matFromArray(4, 1, cv.CV_32FC2, quad.flatMap(p => [p.x, p.y]));
    const rect = cv.minAreaRect(m);
    m.delete();
    const ra = rect.size.width * rect.size.height;
    return ra > 0 ? this.quadArea(quad) / ra : 0;
  }

  /**
   * Perspektivna transformacija: iz izvorne slike izreže in "zravna"
   * štirikotnik, podan s koti v koordinatah izvorne slike.
   */
  warpToDocument(source: HTMLCanvasElement, corners: Quad): HTMLCanvasElement {
    const cv = this.cv;
    const [tl, tr, br, bl] = corners;

    const widthTop = this.dist(tl, tr);
    const widthBottom = this.dist(bl, br);
    const heightLeft = this.dist(tl, bl);
    const heightRight = this.dist(tr, br);
    const outW = Math.max(1, Math.round(Math.max(widthTop, widthBottom)));
    const outH = Math.max(1, Math.round(Math.max(heightLeft, heightRight)));

    const src = cv.imread(source);
    const dst = new cv.Mat();
    const srcPts = cv.matFromArray(4, 1, cv.CV_32FC2,
      [tl.x, tl.y, tr.x, tr.y, br.x, br.y, bl.x, bl.y]);
    const dstPts = cv.matFromArray(4, 1, cv.CV_32FC2,
      [0, 0, outW, 0, outW, outH, 0, outH]);
    const M = cv.getPerspectiveTransform(srcPts, dstPts);

    const out = document.createElement('canvas');
    try {
      cv.warpPerspective(src, dst, M, new cv.Size(outW, outH),
        cv.INTER_LINEAR, cv.BORDER_REPLICATE);
      out.width = outW;
      out.height = outH;
      cv.imshow(out, dst);
    } finally {
      src.delete(); dst.delete(); srcPts.delete(); dstPts.delete(); M.delete();
    }
    return out;
  }

  /** Uredi 4 točke v vrstni red TL, TR, BR, BL (vsota / razlika koordinat). */
  orderCorners(pts: Point[]): Quad {
    const bySum = [...pts].sort((a, b) => (a.x + a.y) - (b.x + b.y));
    const tl = bySum[0];
    const br = bySum[3];
    const byDiff = [...pts].sort((a, b) => (a.y - a.x) - (b.y - b.x));
    const tr = byDiff[0];
    const bl = byDiff[3];
    return [tl, tr, br, bl];
  }

  /** Linearna interpolacija kotov – glajenje, da okvir v živo ne trese. */
  lerpQuad(from: Quad, to: Quad, t: number): Quad {
    return from.map((p, i) => ({
      x: p.x + (to[i].x - p.x) * t,
      y: p.y + (to[i].y - p.y) * t
    })) as Quad;
  }

  scaleQuad(q: Quad, factor: number): Quad {
    return q.map(p => ({ x: p.x * factor, y: p.y * factor })) as Quad;
  }

  private dist(a: Point, b: Point): number {
    return Math.hypot(a.x - b.x, a.y - b.y);
  }
}
