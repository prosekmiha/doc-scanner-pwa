import {
  Component, ElementRef, EventEmitter, Output, ViewChild
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { DocumentDetectorService, Point, Quad } from '../services/document-detector.service';

/** Največja stranica slike za urejanje na zaslonu (original ostane za izrez). */
const EDIT_MAX = 1200;
const DETECT_WIDTH = 360;
const HANDLE_HIT_RADIUS = 36;

@Component({
  selector: 'app-upload-edit',
  standalone: true,
  imports: [CommonModule],
  template: `
    <div class="wrap">
      <div class="picker" *ngIf="!imageLoaded">
        <input #fileInput type="file" accept="image/*" hidden
               (change)="onFile($event)">
        <button class="primary" (click)="fileInput.click()">Izberi sliko</button>
        <p class="hint">Dokument bo zaznan samodejno, kote pa lahko nato povlečeš in popraviš.</p>
      </div>

      <div class="editor" [hidden]="!imageLoaded">
        <div class="canvas-holder">
          <canvas #editCanvas
                  (pointerdown)="onPointerDown($event)"
                  (pointermove)="onPointerMove($event)"
                  (pointerup)="onPointerUp($event)"
                  (pointercancel)="onPointerUp($event)"></canvas>
        </div>
        <div class="bar" *ngIf="imageLoaded">
          <span class="chip" [class.ok]="statusOk">{{ statusText }}</span>
          <div class="actions">
            <button (click)="redetect()">Zaznaj znova</button>
            <button (click)="clearImage()">Druga slika</button>
            <button class="primary" (click)="save()">Obreži in shrani</button>
          </div>
        </div>
      </div>
    </div>
  `,
  styles: [`
    .wrap { display: flex; flex-direction: column; gap: 14px; }
    .picker {
      border: 1px dashed var(--line); border-radius: var(--radius);
      padding: 48px 24px; text-align: center;
      display: flex; flex-direction: column; align-items: center; gap: 12px;
    }
    .hint { color: var(--text-dim); font-size: 14px; margin: 0; max-width: 40ch; }
    .canvas-holder {
      border-radius: var(--radius); overflow: hidden;
      border: 1px solid var(--line); background: #000;
      display: flex; justify-content: center;
    }
    canvas { display: block; max-width: 100%; height: auto; touch-action: none; }
    .bar {
      display: flex; flex-wrap: wrap; gap: 10px;
      align-items: center; justify-content: space-between;
    }
    .actions { display: flex; gap: 8px; flex-wrap: wrap; }
  `]
})
export class UploadEditComponent {
  @ViewChild('editCanvas') canvasRef!: ElementRef<HTMLCanvasElement>;
  @Output() saved = new EventEmitter<HTMLCanvasElement>();

  imageLoaded = false;
  statusOk = false;
  statusText = '';

  /** Original v polni resoluciji – iz njega naredimo končni izrez. */
  private original: HTMLCanvasElement | null = null;
  /** Faktor pomanjšave prikazne slike glede na original. */
  private editScale = 1;
  private corners: Quad | null = null;
  private dragIndex = -1;
  private dragPos: Point | null = null;

  constructor(private detector: DocumentDetectorService) {}

  async onFile(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;

    let img: HTMLImageElement;
    try {
      img = await this.readImage(file);
    } catch {
      this.statusOk = false;
      this.statusText = 'Slike ni mogoče prebrati';
      return;
    }

    this.original = document.createElement('canvas');
    this.original.width = img.naturalWidth;
    this.original.height = img.naturalHeight;
    this.original.getContext('2d')!.drawImage(img, 0, 0);

    const canvas = this.canvasRef.nativeElement;
    this.editScale = Math.min(1, EDIT_MAX / Math.max(img.naturalWidth, img.naturalHeight));
    canvas.width = Math.round(img.naturalWidth * this.editScale);
    canvas.height = Math.round(img.naturalHeight * this.editScale);

    this.imageLoaded = true;

    // Slika in privzeti koti se izrišejo TAKOJ – tudi če nalaganje OpenCV
    // ali detekcija spodleti, uporabnik nikoli ne vidi praznega platna.
    this.setDefaultCorners();
    this.redraw();
    await this.redetect();
  }

  async redetect(): Promise<void> {
    if (!this.original) return;
    const canvas = this.canvasRef.nativeElement;
    this.statusOk = false;
    this.statusText = this.detector.isReady ? 'Zaznavam dokument …' : 'Nalagam OpenCV …';

    try {
      await this.detector.load();

      // Detekcija na dodatno pomanjšani sliki za hitrost
      const scale = DETECT_WIDTH / canvas.width;
      const small = document.createElement('canvas');
      small.width = DETECT_WIDTH;
      small.height = Math.round(canvas.height * scale);
      small.getContext('2d')!
        .drawImage(this.original, 0, 0, small.width, small.height);

      const found = this.detector.detectDocument(small);
      if (found) {
        this.corners = this.detector.scaleQuad(found, 1 / scale);
        this.statusOk = true;
        this.statusText = 'Dokument zaznan – po potrebi popravi kote';
      } else {
        this.statusText = 'Samodejna zaznava ni uspela – nastavi kote ročno';
      }
    } catch (err) {
      console.error('Detekcija ni mogoča:', err);
      this.statusText = 'OpenCV se ni naložil – kote nastavi ročno';
    }
    this.redraw();
  }

  private setDefaultCorners(): void {
    const canvas = this.canvasRef.nativeElement;
    const w = canvas.width, h = canvas.height, m = 0.1;
    this.corners = [
      { x: w * m, y: h * m }, { x: w * (1 - m), y: h * m },
      { x: w * (1 - m), y: h * (1 - m) }, { x: w * m, y: h * (1 - m) }
    ];
  }

  // ---------- vlečenje kotov ----------

  onPointerDown(ev: PointerEvent): void {
    if (!this.corners) return;
    const p = this.toCanvasCoords(ev);
    let bestIdx = -1;
    let bestDist = HANDLE_HIT_RADIUS / this.cssScale();
    this.corners.forEach((c, i) => {
      const d = Math.hypot(c.x - p.x, c.y - p.y);
      if (d < bestDist) { bestDist = d; bestIdx = i; }
    });
    if (bestIdx >= 0) {
      this.dragIndex = bestIdx;
      (ev.target as HTMLElement).setPointerCapture(ev.pointerId);
      ev.preventDefault();
    }
  }

  onPointerMove(ev: PointerEvent): void {
    if (this.dragIndex < 0 || !this.corners) return;
    const canvas = this.canvasRef.nativeElement;
    const p = this.toCanvasCoords(ev);
    p.x = Math.min(canvas.width, Math.max(0, p.x));
    p.y = Math.min(canvas.height, Math.max(0, p.y));
    this.corners[this.dragIndex] = p;
    this.dragPos = p;
    this.redraw();
  }

  onPointerUp(_ev: PointerEvent): void {
    if (this.dragIndex < 0 || !this.corners) return;
    this.dragIndex = -1;
    this.dragPos = null;
    // Po vlečenju kote znova uredimo, da izrez ne bo "prepognjen"
    this.corners = this.detector.orderCorners(this.corners);
    this.redraw();
  }

  // ---------- risanje ----------

  private redraw(): void {
    if (!this.original) return;
    const canvas = this.canvasRef.nativeElement;
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(this.original, 0, 0, canvas.width, canvas.height);
    if (!this.corners) return;

    const q = this.corners;

    // Zatemnitev izven izbranega območja
    ctx.save();
    ctx.fillStyle = 'rgba(0, 0, 0, 0.55)';
    ctx.beginPath();
    ctx.rect(0, 0, canvas.width, canvas.height);
    ctx.moveTo(q[0].x, q[0].y);
    for (let i = 3; i >= 0; i--) ctx.lineTo(q[i].x, q[i].y);
    ctx.closePath();
    ctx.fill('evenodd');
    ctx.restore();

    // Okvir in ročke
    ctx.beginPath();
    ctx.moveTo(q[0].x, q[0].y);
    for (let i = 1; i < 4; i++) ctx.lineTo(q[i].x, q[i].y);
    ctx.closePath();
    ctx.lineWidth = Math.max(2, canvas.width / 400);
    ctx.strokeStyle = '#58e0a3';
    ctx.stroke();

    const r = Math.max(9, canvas.width / 70);
    q.forEach((p, i) => {
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.fillStyle = i === this.dragIndex ? '#f2b34c' : '#58e0a3';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#08140e';
      ctx.stroke();
    });

    if (this.dragPos) this.drawLoupe(ctx, this.dragPos);
  }

  /** Lupa: povečan izsek okoli prsta za natančno namestitev kota. */
  private drawLoupe(ctx: CanvasRenderingContext2D, at: Point): void {
    const canvas = this.canvasRef.nativeElement;
    const size = Math.min(140, canvas.width * 0.3);
    const zoom = 2.5;
    const lx = at.x < canvas.width / 2 ? canvas.width - size - 14 : 14;
    const ly = 14;

    ctx.save();
    ctx.beginPath();
    ctx.arc(lx + size / 2, ly + size / 2, size / 2, 0, Math.PI * 2);
    ctx.clip();
    const srcSize = size / zoom;
    // Preslikava iz prikaznega v originalni koordinatni sistem
    const inv = 1 / this.editScale;
    ctx.drawImage(
      this.original!,
      (at.x - srcSize / 2) * inv, (at.y - srcSize / 2) * inv,
      srcSize * inv, srcSize * inv,
      lx, ly, size, size
    );
    // Križec
    ctx.beginPath();
    ctx.moveTo(lx + size / 2 - 12, ly + size / 2);
    ctx.lineTo(lx + size / 2 + 12, ly + size / 2);
    ctx.moveTo(lx + size / 2, ly + size / 2 - 12);
    ctx.lineTo(lx + size / 2, ly + size / 2 + 12);
    ctx.strokeStyle = '#f2b34c';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();

    ctx.beginPath();
    ctx.arc(lx + size / 2, ly + size / 2, size / 2, 0, Math.PI * 2);
    ctx.strokeStyle = '#58e0a3';
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  // ---------- shranjevanje ----------

  save(): void {
    if (!this.original || !this.corners) return;
    const fullCorners = this.detector.scaleQuad(
      this.detector.orderCorners(this.corners), 1 / this.editScale) as Quad;

    if (this.detector.isReady) {
      this.saved.emit(this.detector.warpToDocument(this.original, fullCorners));
      return;
    }
    // Fallback brez OpenCV: obrez po očrtanem pravokotniku (brez perspektive)
    const xs = fullCorners.map(p => p.x);
    const ys = fullCorners.map(p => p.y);
    const x0 = Math.max(0, Math.min(...xs));
    const y0 = Math.max(0, Math.min(...ys));
    const w = Math.min(this.original.width, Math.max(...xs)) - x0;
    const h = Math.min(this.original.height, Math.max(...ys)) - y0;
    const out = document.createElement('canvas');
    out.width = Math.max(1, Math.round(w));
    out.height = Math.max(1, Math.round(h));
    out.getContext('2d')!.drawImage(this.original, x0, y0, w, h, 0, 0, out.width, out.height);
    this.saved.emit(out);
  }

  clearImage(): void {
    this.imageLoaded = false;
    this.original = null;
    this.corners = null;
    this.statusOk = false;
    this.statusText = '';
  }

  // ---------- pomožne ----------

  private toCanvasCoords(ev: PointerEvent): Point {
    const canvas = this.canvasRef.nativeElement;
    const rect = canvas.getBoundingClientRect();
    return {
      x: (ev.clientX - rect.left) * (canvas.width / rect.width),
      y: (ev.clientY - rect.top) * (canvas.height / rect.height)
    };
  }

  private cssScale(): number {
    const canvas = this.canvasRef.nativeElement;
    const rect = canvas.getBoundingClientRect();
    return rect.width / canvas.width || 1;
  }

  private readImage(file: File): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Slike ni mogoče prebrati')); };
      img.src = url;
    });
  }
}
