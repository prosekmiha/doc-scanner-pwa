import { Component, ViewChild } from '@angular/core';
import { CommonModule } from '@angular/common';
import { CameraScanComponent } from './components/camera-scan.component';
import { UploadEditComponent } from './components/upload-edit.component';

type Tab = 'camera' | 'upload';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [CommonModule, CameraScanComponent, UploadEditComponent],
  template: `
    <header>
      <div class="brand">
        <span class="logo" aria-hidden="true"></span>
        <div>
          <h1>DocScan</h1>
          <p>Demo: zaznava in obrez dokumentov</p>
        </div>
      </div>
      <nav *ngIf="!result">
        <button [class.active]="tab === 'camera'" (click)="setTab('camera')">Kamera</button>
        <button [class.active]="tab === 'upload'" (click)="setTab('upload')">Naloži sliko</button>
      </nav>
    </header>

    <main>
      <ng-container *ngIf="!result">
        <app-camera-scan *ngIf="tab === 'camera'"
                         (captured)="onResult($event)"></app-camera-scan>
        <app-upload-edit *ngIf="tab === 'upload'"
                         (saved)="onResult($event)"></app-upload-edit>
      </ng-container>

      <section class="result" *ngIf="result">
        <span class="chip ok">Obrezan dokument · {{ result.width }} × {{ result.height }} px</span>
        <div class="result-frame">
          <img [src]="resultUrl" alt="Obrezan dokument">
        </div>
        <div class="result-actions">
          <button (click)="discard()">Nov zajem</button>
          <button class="primary" (click)="download()">Prenesi JPG</button>
        </div>
      </section>
    </main>
  `,
  styles: [`
    :host {
      display: block;
      max-width: 860px;
      margin: 0 auto;
      padding: 16px 16px 40px;
    }
    header {
      display: flex; flex-wrap: wrap; gap: 14px;
      align-items: center; justify-content: space-between;
      padding: 6px 0 18px;
    }
    .brand { display: flex; align-items: center; gap: 12px; }
    .logo {
      width: 38px; height: 38px; border-radius: 10px;
      border: 2px solid var(--scan);
      background:
        linear-gradient(to bottom, transparent 30%, var(--scan) 30%, var(--scan) 34%, transparent 34%,
        transparent 48%, var(--scan-dim) 48%, var(--scan-dim) 88%, transparent 88%);
    }
    h1 { font-size: 20px; margin: 0; letter-spacing: 0.02em; }
    header p { margin: 0; font-size: 13px; color: var(--text-dim); font-family: var(--mono); }
    nav { display: flex; gap: 8px; }
    nav button.active { border-color: var(--scan); color: var(--scan); background: var(--scan-dim); }
    .result { display: flex; flex-direction: column; gap: 14px; align-items: flex-start; }
    .result-frame {
      align-self: stretch;
      border: 1px solid var(--line); border-radius: var(--radius);
      background: var(--panel); padding: 16px;
      display: flex; justify-content: center;
    }
    .result-frame img {
      max-width: 100%; max-height: 70vh;
      box-shadow: 0 8px 32px rgba(0,0,0,.5);
    }
    .result-actions { display: flex; gap: 10px; }
  `]
})
export class AppComponent {
  @ViewChild(CameraScanComponent) camera?: CameraScanComponent;

  tab: Tab = 'camera';
  result: HTMLCanvasElement | null = null;
  resultUrl = '';

  setTab(tab: Tab): void {
    this.tab = tab;
  }

  onResult(canvas: HTMLCanvasElement): void {
    this.camera?.stop();
    this.result = canvas;
    this.resultUrl = canvas.toDataURL('image/jpeg', 0.92);
  }

  discard(): void {
    this.result = null;
    this.resultUrl = '';
  }

  download(): void {
    if (!this.result) return;
    this.result.toBlob(blob => {
      if (!blob) return;
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `docscan-${Date.now()}.jpg`;
      a.click();
      URL.revokeObjectURL(a.href);
    }, 'image/jpeg', 0.92);
  }
}
