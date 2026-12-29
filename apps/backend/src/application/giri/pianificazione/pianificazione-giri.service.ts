// Proposta dei giri di un giorno e valutazione di quelli corretti dall'ufficio. Non scrive niente.
import { Injectable } from '@nestjs/common'
import {
  distanzeInLineaDAria,
  pianificaGiri,
  valutaGiri,
  type Assegnazione,
  type AvvisoTappa,
  type MezzoPianificabile,
} from '../../../domain/giri'
import { PrismaService } from '../../../infrastructure/persistence/prisma.service'
import { nelContestoTenant } from '../../pese/nel-contesto-tenant'
import { CaricaInputRepository, type DatiPianificazione } from './carica-input.repository'
import type {
  MezzoVista,
  PropostaGiriVista,
  RichiestaProposta,
  RichiestaValutazione,
} from './pianificazione.tipi'

@Injectable()
export class PianificazioneGiriService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly repo: CaricaInputRepository
  ) {}

  /** Passa anche da `valutaGiri`, così riporta gli stessi errori e avvisi di una valutazione. */
  async proponi(tenantId: string, richiesta: RichiestaProposta): Promise<PropostaGiriVista> {
    const dati = await this.carica(tenantId, richiesta)
    const { giri } = pianificaGiri(dati.input, distanzeInLineaDAria)
    return componi(richiesta.data, dati, {
      giri: giri.map(g => ({
        automezzoId: g.automezzoId,
        autistaId: g.autistaId,
        ritiroIds: g.tappe.map(t => t.ritiroId),
      })),
    })
  }

  async valuta(tenantId: string, richiesta: RichiestaValutazione): Promise<PropostaGiriVista> {
    const dati = await this.carica(tenantId, richiesta)
    return componi(richiesta.data, dati, { giri: richiesta.giri })
  }

  private carica(tenantId: string, richiesta: RichiestaProposta): Promise<DatiPianificazione> {
    return nelContestoTenant(tenantId, () =>
      this.prisma.$transaction(tx => this.repo.carica(tx, tenantId, richiesta))
    )
  }
}

const mezzoVista = ({ id, targa, portataKg, adr }: MezzoPianificabile): MezzoVista => ({
  id,
  targa,
  portataKg,
  adr,
})

function componi(
  data: string,
  { input, ritiri, ritiriTerzi, depositi, avvisiGenerali }: DatiPianificazione,
  assegnazione: Assegnazione
): PropostaGiriVista {
  const { proposta, errori } = valutaGiri(input, assegnazione, distanzeInLineaDAria)
  const mezzi = new Map(input.mezzi.map(m => [m.id, m]))
  const autisti = new Map(input.autisti.map(a => [a.id, a]))
  // `valutaGiri` restituisce solo ritiri e mezzi dell'input: un id assente è un errore di programma.
  const trova = <T>(elenco: Map<string, T>, id: string): T => {
    const x = elenco.get(id)
    if (!x) throw new Error('Pianificazione dei giri: elemento assente dai dati caricati.')
    return x
  }

  return {
    data,
    giri: proposta.giri.map(g => {
      const autista = g.autistaId === null ? undefined : autisti.get(g.autistaId)
      return {
        automezzo: mezzoVista(trova(mezzi, g.automezzoId)),
        autista: autista ? { id: autista.id, etichetta: autista.etichetta } : null,
        trasportatoreId: g.trasportatoreId,
        tappe: g.tappe.map(({ ritiroId, ordine, bloccata, avvisi }) => {
          const { latitudine, longitudine, ...ritiro } = trova(ritiri, ritiroId)
          if (latitudine === null || longitudine === null)
            throw new Error('Pianificazione dei giri: tappa senza coordinate.')
          return { ...ritiro, latitudine, longitudine, ordine, bloccata, avvisi }
        }),
        caricoKg: g.caricoKg,
        km: g.km,
        avvisi: g.avvisi,
      }
    }),
    nonAssegnati: proposta.nonAssegnati.map(({ ritiroId, motivo }) => {
      const ritiro = trova(ritiri, ritiroId)
      const avvisi: AvvisoTappa[] = []
      return { ...ritiro, bloccata: ritiro.motivoBlocco !== null, avvisi, motivo }
    }),
    ritiriTerzi,
    depositi,
    mezziDisponibili: input.mezzi.map(m => ({
      ...mezzoVista(m),
      trasportatoreId: m.trasportatoreId,
    })),
    autistiDisponibili: input.autisti,
    kmTotali: proposta.kmTotali,
    errori,
    avvisiGenerali,
  }
}
