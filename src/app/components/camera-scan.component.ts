import {
  AfterViewInit, Component, ElementRef, EventEmitter, NgZone,
  OnDestroy, Output, ViewChild
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { DocumentDetectorService, Quad } from '../services/document-detector.service';

/** Širina pomanjšane slike za detekcijo – ključna nastavitev za performanco. */
const PROC_WIDTH = 360;
/** Interval detekcije (ms) – prikaz teče 60 fps, detekcija ~8×/s. */
const DETECT_INTERVAL = 120;

@Component({
  selector: 'app-camera-scan',
  standalone: true,
  imports: [CommonModule],
  template: `
    <div class="stage">
      <video #video autoplay playsinline muted></video>
      <canvas #overlay class="overlay"></canvas>

      <div class="hud">
        <span class="chip" [class.ok]="hasDocument">
          {{ statusText }}
        </span>
      </div>

      <div class="controls">
        <button class="shutter" (click)="capture()"
                [disabled]="!cameraOn"
                aria-label="Zajemi dokument">
          <span class="shutter-inner" [class.armed]="hasDocument"></span>
        </button>
      </div>

      <div class="error" *ngIf="errorMsg">
        <p>{{ errorMsg }}</p>
        <button (click)="startCamera()">Poskusi znova</button>
      </div>
    </div>
  `,
  styles: [`
    .stage {
      position: relative;
      background: #000;
      border-radius: var(--radius);
      overflow: hidden;
      border: 1px solid var(--line);
      min-height: 320px;
    }
    video { display: block; width: 100%; max-height: 72vh; object-fit: contain; }
    .overlay {
      position: absolute; inset: 0; width: 100%; height: 100%;
      pointer-events: none; object-fit: contain;
    }
    .hud { position: absolute; top: 12px; left: 12px; }
    .controls {
      position: absolute; bottom: 16px; left: 0; right: 0;
      display: flex; justify-content: center;
    }
    .shutter {
      width: 68px; height: 68px; border-radius: 50%;
      background: rgba(0,0,0,.45); border: 2px solid #fff;
      display: flex; align-items: center; justify-content: center;
      padding: 0;
    }
    .shutter-inner {
      width: 52px; height: 52px; border-radius: 50%;
      background: #fff; transition: background .2s;
    }
    .shutter-inner.armed { background: var(--scan); }
    .error {
      position: absolute; inset: 0; display: flex; flex-direction: column;
      align-items: center; justify-content: center; gap: 12px;
      background: rgba(16,22,20,.92); text-align: center; padding: 24px;
    }
    .error p { color: var(--danger); margin: 0; }
  `]
})
export class CameraScanComponent implements AfterViewInit, OnDestroy {
  @ViewChild('video') videoRef!: ElementRef<HTMLVideoElement>;
  @ViewChild('overlay') overlayRef!: ElementRef<HTMLCanvasElement>;
  @Output() captured = new EventEmitter<HTMLCanvasElement>();

  cameraOn = false;
  hasDocument = false;
  errorMsg = '';
  statusText = 'Nalagam OpenCV …';

  private stream: MediaStream | null = null;
  private rafId = 0;
  private lastDetectAt = 0;
  private smoothed: Quad | null = null;
  private missCount = 0;
  private procCanvas = document.createElement('canvas');
  private procCtx = this.procCanvas.getContext('2d', { willReadFrequently: true })!;

  constructor(private detector: DocumentDetectorService, private zone: NgZone) {}

  async ngAfterViewInit(): Promise<void> {
    this.detector.load().then(() => {
      if (!this.hasDocument) this.zone.run(() => this.statusText = 'Iščem dokument …');
    }).catch(err => {
      console.error(err);
      this.zone.run(() => this.statusText = 'OpenCV se ni naložil – zajem brez obreza');
    });
    await this.startCamera();
  }

  async startCamera(): Promise<void> {
    this.errorMsg = '';
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: 'environment',
          width: { ideal: 1920 },
          height: { ideal: 1080 }
        },
        audio: false
      });
      const video = this.videoRef.nativeElement;
      video.srcObject = this.stream;
      await video.play();
      this.cameraOn = true;
      // rAF zanka izven Angular zone – brez change detection na vsak frame
      this.zone.runOutsideAngular(() => this.loop());
    } catch {
      this.errorMsg = 'Dostop do kamere ni uspel. Preveri dovoljenja (in HTTPS).';
      this.cameraOn = false;
    }
  }

  private loop = (): void => {
    this.rafId = requestAnimationFrame(this.loop);
    const video = this.videoRef.nativeElement;
    if (!video.videoWidth) return;

    const now = performance.now();
    if (this.detector.isReady && now - this.lastDetectAt >= DETECT_INTERVAL) {
      this.lastDetectAt = now;
      try { this.detectFrame(video); } catch (err) { console.error('Detekcija:', err); }
    }
    this.drawOverlay(video);
  };

  /** Detekcija na pomanjšani sliki + glajenje kotov. */
  private detectFrame(video: HTMLVideoElement): void {
    const scale = PROC_WIDTH / video.videoWidth;
    this.procCanvas.width = PROC_WIDTH;
    this.procCanvas.height = Math.round(video.videoHeight * scale);
    this.procCtx.drawImage(video, 0, 0, this.procCanvas.width, this.procCanvas.height);

    const found = this.detector.detectDocument(this.procCanvas);
    if (found) {
      const full = this.detector.scaleQuad(found, 1 / scale);
      this.smoothed = this.smoothed
        ? this.detector.lerpQuad(this.smoothed, full, 0.45)
        : full;
      this.missCount = 0;
      if (!this.hasDocument) {
        this.zone.run(() => { this.hasDocument = true; this.statusText = 'Dokument zaznan'; });
      }
    } else if (++this.missCount > 6) {
      // Nekaj zaporednih zgrešitev, preden okvir umaknemo – manj utripanja
      this.smoothed = null;
      if (this.hasDocument) {
        this.zone.run(() => { this.hasDocument = false; this.statusText = 'Iščem dokument …'; });
      }
    }
  }

  private drawOverlay(video: HTMLVideoElement): void {
    const overlay = this.overlayRef.nativeElement;
    if (overlay.width !== video.videoWidth || overlay.height !== video.videoHeight) {
      overlay.width = video.videoWidth;
      overlay.height = video.videoHeight;
    }
    const ctx = overlay.getContext('2d')!;
    ctx.clearRect(0, 0, overlay.width, overlay.height);
    if (!this.smoothed) return;

    const q = this.smoothed;
    ctx.beginPath();
    ctx.moveTo(q[0].x, q[0].y);
    for (let i = 1; i < 4; i++) ctx.lineTo(q[i].x, q[i].y);
    ctx.closePath();
    ctx.fillStyle = 'rgba(88, 224, 163, 0.14)';
    ctx.fill();
    ctx.lineWidth = Math.max(2, overlay.width / 320);
    ctx.strokeStyle = '#58e0a3';
    ctx.stroke();
    for (const p of q) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, Math.max(5, overlay.width / 140), 0, Math.PI * 2);
      ctx.fillStyle = '#58e0a3';
      ctx.fill();
    }
  }

  /** Zajem: polna resolucija videa + perspektivni obrez po zaznanih kotih. */
  capture(): void {
    const video = this.videoRef.nativeElement;
    if (!video.videoWidth) return;

    const frame = document.createElement('canvas');
    frame.width = video.videoWidth;
    frame.height = video.videoHeight;
    frame.getContext('2d')!.drawImage(video, 0, 0);

    if (this.smoothed && this.detector.isReady) {
      const cropped = this.detector.warpToDocument(frame, this.smoothed);
      this.captured.emit(cropped);
    } else {
      // Brez zaznave vrnemo cel kader – uporabnik ga lahko obreže prek "Naloži sliko"
      this.captured.emit(frame);
    }
  }

  stop(): void {
    cancelAnimationFrame(this.rafId);
    this.stream?.getTracks().forEach(t => t.stop());
    this.stream = null;
    this.cameraOn = false;
  }

  ngOnDestroy(): void {
    this.stop();
  }
}
