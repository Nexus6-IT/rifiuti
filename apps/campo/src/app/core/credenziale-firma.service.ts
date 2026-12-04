import { HttpClient } from '@angular/common/http';
import { Injectable, inject, signal } from '@angular/core';
import { firstValueFrom, timeout } from 'rxjs';
import { StatoRete } from './stato-rete';

const API = '/api/v1/campo/credenziale-firma';
const TIMEOUT_RETE_MS = 10_000;

export type OrigineFirma = 'PERSONA' | 'AZIENDA' | 'NESSUNA';

export type SchedaFirma =
  | { stato: 'sconosciuto' }
  | { stato: 'non-disponibile' }
  | { stato: 'ok'; origine: OrigineFirma; verificataIl: string | null };

/**
 * Con quale credenziale CA-RENTRI firmera' l'autista, in SOLA LETTURA (C1). Si legge solo online e non si
 * conserva sul telefono (niente IndexedDB): e' un'informazione di consultazione, non serve al lavoro offline.
 * Il server non manda mai il codice della credenziale, e l'app non ha nessuna azione di firma.
 */
@Injectable({ providedIn: 'root' })
export class CredenzialeFirmaService {
  private readonly http = inject(HttpClient);
  private readonly rete = inject(StatoRete);
  private readonly _scheda = signal<SchedaFirma>({ stato: 'sconosciuto' });
  readonly scheda = this._scheda.asReadonly();

  async carica(): Promise<void> {
    if (!this.rete.online()) {
      this._scheda.set({ stato: 'non-disponibile' });
      return;
    }
    try {
      const r = await firstValueFrom(
        this.http
          .get<{ origine: OrigineFirma; verificataIl: string | null }>(API)
          .pipe(timeout(TIMEOUT_RETE_MS)),
      );
      this._scheda.set({ stato: 'ok', origine: r.origine, verificataIl: r.verificataIl ?? null });
    } catch {
      this._scheda.set({ stato: 'non-disponibile' });
    }
  }
}
