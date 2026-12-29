import { Component, inject } from '@angular/core';
import { CodaEventi } from './coda-eventi';
import { CodaRicevute } from './coda-ricevute';
import { StatoRete } from './stato-rete';

/** Testo italiano del motivo per cui un esito e' finito «da riconciliare» in ufficio. */
export function spiegaConflitto(motivo: string | null): string {
  switch (motivo) {
    case 'RITIRO_ANNULLATO':
      return 'il ritiro era stato annullato in ufficio';
    case 'RITIRO_MODIFICATO':
      return 'il ritiro era stato modificato in ufficio';
    case 'RITIRO_RIASSEGNATO':
      return 'il ritiro non è più assegnato a te';
    case 'RITIRO_STATO_CAMBIATO':
      return 'il ritiro era già stato chiuso in ufficio';
    case 'RITIRO_CON_FIR':
      return 'il ritiro ha già un FIR';
    case 'ESITO_GIA_REGISTRATO':
      return "per questo ritiro c'era già un esito";
    default:
      return 'serve un controllo';
  }
}

/**
 * Stato della coda di uscita: quanti esiti aspettano la rete, quelli non accettati dal server,
 * quelli di un altro utente (o di un'altra azienda) rimasti sul telefono. Lo stesso per le ricevute.
 */
@Component({
  selector: 'app-stato-coda',
  template: `
    @if (coda.daInviare() > 0 || coda.fotoDaInviare() > 0) {
      <p class="avviso-offline" role="status" data-testid="da-inviare">
        {{ riepilogo() }}.
        @if (!rete.online()) {
          Sei offline: partiranno appena torna la rete (tieni aperta l'app).
        }
        <button type="button" class="link" (click)="coda.invia()" data-testid="invia-ora">
          Invia ora
        </button>
      </p>
    }
    @if (coda.bloccata(); as b) {
      <p class="errore" role="alert" data-testid="bloccata">
        Gli esiti non partono: {{ b }} Contatta l'ufficio, poi tocca «Invia ora».
      </p>
    }
    @if (coda.rifiutati() > 0) {
      <p class="errore" role="alert" data-testid="rifiutati">
        {{
          coda.rifiutati() === 1
            ? '1 esito non è stato accettato dal server.'
            : coda.rifiutati() + ' esiti non sono stati accettati dal server.'
        }}
        Aprilo dal ritiro per vedere il motivo.
      </p>
    }
    @if (coda.nonSalvato()) {
      <p class="errore" role="alert" data-testid="non-salvato">
        Questo telefono non riesce a salvare gli esiti: tieni aperta l'app finché non sono inviati.
      </p>
    }
    @if (ricevute.daInviare() > 0) {
      <p class="avviso-offline" role="status" data-testid="ricevute-da-inviare">
        {{
          ricevute.daInviare() === 1
            ? '1 ricevuta da inviare'
            : ricevute.daInviare() + ' ricevute da inviare'
        }}.
        @if (!rete.online()) {
          Sei offline: partiranno appena torna la rete (tieni aperta l'app).
        }
        <button
          type="button"
          class="link"
          (click)="ricevute.invia()"
          data-testid="ricevute-invia-ora"
        >
          Invia ora
        </button>
      </p>
    }
    @if (ricevute.bloccata(); as b) {
      <p class="errore" role="alert" data-testid="ricevute-bloccata">
        Le ricevute non partono: {{ b }} Contatta l'ufficio, poi tocca «Invia ora».
      </p>
    }
    @if (ricevute.rifiutate() > 0) {
      <p class="errore" role="alert" data-testid="ricevute-rifiutate">
        {{
          ricevute.rifiutate() === 1
            ? '1 ricevuta non è stata accettata dal server.'
            : ricevute.rifiutate() + ' ricevute non sono state accettate dal server.'
        }}
        Aprila dal ritiro per vedere il motivo.
      </p>
    }
    @if (ricevute.nonSalvata()) {
      <p class="errore" role="alert" data-testid="ricevute-non-salvata">
        Questo telefono non riesce a salvare le ricevute: tieni aperta l'app finché non sono
        inviate.
      </p>
    }
    @if (coda.diAltraAzienda() + ricevute.diAltraAzienda() > 0) {
      <p class="errore" role="alert" data-testid="altra-azienda">
        Sul telefono: {{ voci(coda.diAltraAzienda(), ricevute.diAltraAzienda()) }} per un'altra
        azienda. Con questo accesso non partono. Avvisa l'ufficio di quell'azienda: partiranno solo
        se rientri con il suo accesso.
        <button
          type="button"
          class="link"
          (click)="scartaAltraAzienda()"
          data-testid="scarta-altra-azienda"
        >
          Scarta
        </button>
      </p>
    }
    @if (coda.senzaAzienda().length + ricevute.senzaAzienda().length > 0) {
      <p class="avviso-offline" role="status" data-testid="senza-azienda">
        Sul telefono: {{ voci(coda.senzaAzienda().length, ricevute.senzaAzienda().length) }} prima
        dell'aggiornamento dell'app. Non so per quale azienda, quindi non partono. Inviali solo se
        sono per l'azienda con cui sei entrato adesso; nel dubbio chiedi all'ufficio.
        <button
          type="button"
          class="link"
          (click)="confermaAzienda()"
          data-testid="conferma-azienda"
        >
          Sono di questa azienda: invia
        </button>
        <button
          type="button"
          class="link"
          (click)="scartaSenzaAzienda()"
          data-testid="scarta-senza-azienda"
        >
          Scarta
        </button>
      </p>
    }
    @if (coda.diAltriUtenti() + ricevute.diAltriUtenti() > 0) {
      <p class="avviso-offline" role="status" data-testid="altri-utenti">
        Sul telefono: {{ nonInviati(coda.diAltriUtenti(), ricevute.diAltriUtenti()) }} di un altro
        utente. Si inviano quando quell'utente rientra.
        <button type="button" class="link" (click)="scarta()" data-testid="scarta-altri">
          Scarta
        </button>
      </p>
    }
  `,
})
export class StatoCoda {
  protected readonly coda = inject(CodaEventi);
  protected readonly ricevute = inject(CodaRicevute);
  protected readonly rete = inject(StatoRete);

  /** «N esiti da inviare», «N foto da inviare» o entrambi (foto di esiti gia' confermati). */
  protected riepilogo(): string {
    return riepilogoDaInviare(this.coda.daInviare(), this.coda.fotoDaInviare());
  }

  protected readonly voci = riepilogoVoci;
  protected readonly nonInviati = riepilogoNonInviati;

  protected confermaAzienda(): void {
    void this.coda.confermaAzienda();
    void this.ricevute.confermaAzienda();
  }

  protected scartaSenzaAzienda(): void {
    if (!window.confirm(CONFERMA_SCARTO)) return;
    void this.coda.scartaSenzaAzienda();
    void this.ricevute.scartaSenzaAzienda();
  }

  protected scartaAltraAzienda(): void {
    if (!window.confirm(CONFERMA_SCARTO)) return;
    void this.coda.scartaDiAltraAzienda();
    void this.ricevute.scartaDiAltraAzienda();
  }

  protected scarta(): void {
    if (
      !window.confirm(
        "Scartare quanto un altro utente non ha inviato, comprese foto e firme? Andrà perso e l'ufficio non lo riceverà mai.",
      )
    )
      return;
    void this.coda.scartaDiAltriUtenti();
    void this.ricevute.scartaDiAltriUtenti();
  }
}

const CONFERMA_SCARTO =
  "Scartare quanto non è stato inviato, comprese foto e firme? Andrà perso e l'ufficio non lo riceverà mai.";

/** «2 esiti e 1 ricevuta registrati»: il participio concorda con cio' che si elenca. */
export const riepilogoVoci = (esiti: number, ricevute: number): string =>
  elenca(esiti, ricevute, 'registrat');

/** «1 ricevuta non inviata». */
export const riepilogoNonInviati = (esiti: number, ricevute: number): string =>
  elenca(esiti, ricevute, 'non inviat');

function elenca(esiti: number, ricevute: number, participio: string): string {
  const parti: string[] = [];
  if (esiti > 0) parti.push(esiti === 1 ? '1 esito' : `${esiti} esiti`);
  if (ricevute > 0) parti.push(ricevute === 1 ? '1 ricevuta' : `${ricevute} ricevute`);
  const uno = esiti + ricevute === 1;
  const desinenza = esiti > 0 ? (uno ? 'o' : 'i') : uno ? 'a' : 'e';
  return `${parti.join(' e ')} ${participio}${desinenza}`;
}

/** Testo di cio' che aspetta la rete: esiti e foto (le foto partono dopo il loro esito). */
export function riepilogoDaInviare(esiti: number, foto: number): string {
  const parti: string[] = [];
  if (esiti > 0) parti.push(esiti === 1 ? '1 esito da inviare' : `${esiti} esiti da inviare`);
  if (foto > 0) parti.push(`${foto} foto da inviare`);
  return parti.join(' e ');
}
