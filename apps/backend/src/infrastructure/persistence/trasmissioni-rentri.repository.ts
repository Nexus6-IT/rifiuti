import { Injectable } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import {
  EsitoRiserva,
  FINESTRA_TRASMISSIONE_IN_CORSO_MS,
  FiltriTrasmissioni,
  ITrasmissioniRentriRepository,
  MOTIVO_ESITO_INCERTO,
  MOTIVO_INCERTA_SUPERATA,
  NuovaTrasmissione,
  OpzioniTrasmessa,
  PaginaTrasmissioni,
  StatoTrasmissione,
  TrasmissioneRentri,
} from '../../application/rentri/trasmissioni-rentri.port'
import { PrismaService } from './prisma.service'

type Riga = NonNullable<Awaited<ReturnType<PrismaService['firTrasmissioneRentri']['findFirst']>>>

const PER_PAGINA_MAX = 200

function aTrasmissione(r: Riga): TrasmissioneRentri {
  return {
    id: r.id,
    tenantId: r.tenantId,
    firId: r.firId,
    numeroFir: r.numeroFir,
    numIscrSito: r.numIscrSito,
    numIscrSitoProduttore: r.numIscrSitoProduttore,
    identificativoEnte: r.identificativoEnte,
    transazioneEstrazioneId: r.transazioneEstrazioneId,
    stato: r.stato as StatoTrasmissione,
    xfirSha256: r.xfirSha256,
    codiceEer: r.codiceEer,
    sostituitaDaId: r.sostituitaDaId,
    errore: r.errore,
    codiceErrore: r.codiceErrore,
    utenteId: r.utenteId,
    trasmessaIl: r.trasmessaIl,
    annullataIl: r.annullataIl,
    creataIl: r.creataIl,
    aggiornataIl: r.aggiornataIl,
  }
}

/**
 * Persistenza Prisma delle trasmissioni dei dati dei pericolosi (`fir_trasmissioni_rentri`). Ogni query filtra anche
 * per tenant (oltre alla RLS); la FK composta `(fir, tenant)` impedisce di legare un FIR di un'altra azienda e l'indice
 * unico parziale garantisce una sola trasmissione in vigore per FIR e unita' locale.
 */
@Injectable()
export class TrasmissioniRentriPrismaRepository extends ITrasmissioniRentriRepository {
  constructor(private readonly prisma: PrismaService) {
    super()
  }

  async creaEstratta(tenantId: string, dati: NuovaTrasmissione): Promise<TrasmissioneRentri> {
    const riga = await this.prisma.firTrasmissioneRentri.create({
      data: {
        tenantId,
        firId: dati.firId,
        numeroFir: dati.numeroFir,
        numIscrSito: dati.numIscrSito,
        numIscrSitoProduttore: dati.numIscrSitoProduttore ?? null,
        transazioneEstrazioneId: dati.transazioneEstrazioneId ?? null,
        xfirSha256: dati.xfirSha256 ?? null,
        codiceEer: dati.codiceEer ?? null,
        utenteId: dati.utenteId ?? null,
        stato: 'ESTRATTA',
      },
    })
    return aTrasmissione(riga)
  }

  async riservaEstratta(
    tenantId: string,
    dati: NuovaTrasmissione,
    inVigoreAtteso: string | null
  ): Promise<EsitoRiserva> {
    return this.prisma.$transaction(async tx => {
      // Serializza per FIR (stesso blocco di `segnaTrasmessa`): due richieste parallele non passano entrambe il controllo.
      await tx.$queryRaw`
        SELECT 1 FROM firs WHERE id = ${dati.firId}::uuid AND tenant_id = ${tenantId}::uuid
        FOR NO KEY UPDATE`
      // La finestra si calcola con l'orologio del database (lo stesso che scrive `aggiornata_il`) e sull'ultimo
      // aggiornamento, non sulla creazione: un'estrazione lunga che avanza non lascia passare un secondo invio.
      const inCorso = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM fir_trasmissioni_rentri
        WHERE tenant_id = ${tenantId}::uuid AND fir_id = ${dati.firId}::uuid
          AND stato = 'ESTRATTA'
          AND aggiornata_il > now() - make_interval(secs => ${FINESTRA_TRASMISSIONE_IN_CORSO_MS / 1000})
        LIMIT 1`
      if (inCorso.length > 0) return { esito: 'IN_CORSO' as const }
      // La trasmissione in vigore (la piu' recente, di qualunque sede) riletta SOTTO il blocco: se non e' quella
      // vista dal chiamante e' cambiata.
      const attuale = await tx.firTrasmissioneRentri.findFirst({
        where: { tenantId, firId: dati.firId, stato: 'TRASMESSA' },
        orderBy: { creataIl: 'desc' },
        select: { id: true },
      })
      if ((attuale?.id ?? null) !== inVigoreAtteso) return { esito: 'CAMBIATA' as const }
      const riga = await tx.firTrasmissioneRentri.create({
        data: {
          tenantId,
          firId: dati.firId,
          numeroFir: dati.numeroFir,
          numIscrSito: dati.numIscrSito,
          numIscrSitoProduttore: dati.numIscrSitoProduttore ?? null,
          transazioneEstrazioneId: dati.transazioneEstrazioneId ?? null,
          xfirSha256: dati.xfirSha256 ?? null,
          codiceEer: dati.codiceEer ?? null,
          utenteId: dati.utenteId ?? null,
          stato: 'ESTRATTA',
        },
      })
      return { esito: 'OK' as const, riga: aTrasmissione(riga) }
    })
  }

  async collegaTransazione(
    tenantId: string,
    id: string,
    transazioneEstrazioneId: string
  ): Promise<void> {
    // `aggiornata_il` con l'orologio del database: la finestra «in corso» confronta tempi dello stesso orologio.
    await this.prisma.$executeRaw`
      UPDATE fir_trasmissioni_rentri
      SET transazione_estrazione_id = ${transazioneEstrazioneId}, aggiornata_il = now()
      WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid AND stato = 'ESTRATTA'`
  }

  async rinnovaFinestra(tenantId: string, id: string): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE fir_trasmissioni_rentri SET aggiornata_il = now()
      WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid AND stato = 'ESTRATTA'`
  }

  async segnaTrasmessa(
    tenantId: string,
    id: string,
    identificativoEnte: string,
    opzioni: OpzioniTrasmessa = {}
  ): Promise<TrasmissioneRentri | null> {
    return this.prisma.$transaction(async tx => {
      const prima = await tx.firTrasmissioneRentri.findFirst({
        where: { tenantId, id },
        select: { firId: true },
      })
      if (!prima) return null
      // Serializza le scritture dello stesso FIR (due trasmissioni ravvicinate).
      await tx.$queryRaw`
        SELECT 1 FROM firs WHERE id = ${prima.firId}::uuid AND tenant_id = ${tenantId}::uuid
        FOR NO KEY UPDATE`
      // Stato riletto SOTTO il blocco: chi ci ha preceduto puo' averlo cambiato.
      const riga = await tx.firTrasmissioneRentri.findFirst({ where: { tenantId, id } })
      if (!riga || !(riga.stato === 'ESTRATTA' || (opzioni.daErrore && riga.stato === 'ERRORE'))) {
        return null
      }
      const piuRecente = await tx.firTrasmissioneRentri.findFirst({
        where: {
          tenantId,
          firId: riga.firId,
          numIscrSito: riga.numIscrSito,
          stato: 'TRASMESSA',
          creataIl: { gt: riga.creataIl },
        },
        select: { id: true },
      })
      if (piuRecente) return null
      const adesso = new Date()
      // La nuova trasmissione prende il posto di quella in vigore: prima la si annulla (l'indice unico parziale),
      // poi si promuove la nuova.
      await tx.firTrasmissioneRentri.updateMany({
        where: {
          tenantId,
          firId: riga.firId,
          numIscrSito: riga.numIscrSito,
          stato: 'TRASMESSA',
          NOT: { id },
        },
        data: { stato: 'ANNULLATA', sostituitaDaId: id, annullataIl: adesso, aggiornataIl: adesso },
      })
      // Le righe rimaste «incerte» per questo FIR e unita' locale: ora l'esito e' noto, non sono piu' «in corso».
      await tx.firTrasmissioneRentri.updateMany({
        where: {
          tenantId,
          firId: riga.firId,
          numIscrSito: riga.numIscrSito,
          stato: 'ESTRATTA',
          errore: MOTIVO_ESITO_INCERTO,
          NOT: { id },
        },
        data: {
          stato: 'ERRORE',
          errore: MOTIVO_INCERTA_SUPERATA,
          codiceErrore: null,
          aggiornataIl: adesso,
        },
      })
      const aggiornata = await tx.firTrasmissioneRentri.update({
        where: { id },
        data: {
          stato: 'TRASMESSA',
          identificativoEnte,
          trasmessaIl: opzioni.trasmessaIl ?? adesso,
          errore: null,
          codiceErrore: null,
          aggiornataIl: adesso,
        },
      })
      return aTrasmissione(aggiornata)
    })
  }

  async segnaIncerta(
    tenantId: string,
    id: string,
    motivo: string
  ): Promise<TrasmissioneRentri | null> {
    // Resta ESTRATTA: `aggiornata_il` con l'orologio del database (lo stesso che la finestra di `riservaEstratta`
    // confronta), in un solo statement, cosi' un secondo invio nei 10 minuti successivi trova la riga «in corso».
    const aggiornate = await this.prisma.$executeRaw`
      UPDATE fir_trasmissioni_rentri
      SET errore = ${motivo.slice(0, 1000)}, aggiornata_il = now()
      WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid AND stato = 'ESTRATTA'`
    return aggiornate > 0 ? this.leggi(tenantId, id) : null
  }

  async segnaErrore(
    tenantId: string,
    id: string,
    motivo: string,
    identificativoEnte?: string,
    codiceErrore?: string
  ): Promise<TrasmissioneRentri | null> {
    const esito = await this.prisma.firTrasmissioneRentri.updateMany({
      where: { tenantId, id, stato: { in: ['ESTRATTA', 'ERRORE'] } },
      data: {
        stato: 'ERRORE',
        errore: motivo.slice(0, 1000),
        codiceErrore: codiceErrore?.slice(0, 60) ?? null,
        ...(identificativoEnte ? { identificativoEnte } : {}),
        aggiornataIl: new Date(),
      },
    })
    return esito.count > 0 ? this.leggi(tenantId, id) : null
  }

  async segnaAnnullata(tenantId: string, id: string): Promise<TrasmissioneRentri | null> {
    const adesso = new Date()
    const esito = await this.prisma.firTrasmissioneRentri.updateMany({
      where: { tenantId, id, stato: 'TRASMESSA' },
      data: { stato: 'ANNULLATA', annullataIl: adesso, aggiornataIl: adesso },
    })
    return esito.count > 0 ? this.leggi(tenantId, id) : null
  }

  async leggi(tenantId: string, id: string): Promise<TrasmissioneRentri | null> {
    const riga = await this.prisma.firTrasmissioneRentri.findFirst({ where: { tenantId, id } })
    return riga ? aTrasmissione(riga) : null
  }

  async inVigore(
    tenantId: string,
    firId: string,
    numIscrSito?: string
  ): Promise<TrasmissioneRentri | null> {
    const riga = await this.prisma.firTrasmissioneRentri.findFirst({
      where: { tenantId, firId, stato: 'TRASMESSA', ...(numIscrSito ? { numIscrSito } : {}) },
      orderBy: { creataIl: 'desc' },
    })
    return riga ? aTrasmissione(riga) : null
  }

  async elencaDelFir(tenantId: string, firId: string): Promise<TrasmissioneRentri[]> {
    const righe = await this.prisma.firTrasmissioneRentri.findMany({
      where: { tenantId, firId },
      orderBy: { creataIl: 'desc' },
    })
    return righe.map(aTrasmissione)
  }

  async elenca(tenantId: string, filtri: FiltriTrasmissioni): Promise<PaginaTrasmissioni> {
    const pagina = Math.max(1, filtri.pagina ?? 1)
    const perPagina = Math.min(PER_PAGINA_MAX, Math.max(1, filtri.perPagina ?? 50))
    const where: Prisma.FirTrasmissioneRentriWhereInput = {
      tenantId,
      ...(filtri.firId ? { firId: filtri.firId } : {}),
      ...(filtri.numeroFir ? { numeroFir: filtri.numeroFir } : {}),
      ...(filtri.stato ? { stato: filtri.stato } : {}),
      ...(filtri.da || filtri.a
        ? {
            creataIl: {
              ...(filtri.da ? { gte: filtri.da } : {}),
              ...(filtri.a ? { lt: filtri.a } : {}),
            },
          }
        : {}),
    }
    const [totale, righe] = await Promise.all([
      this.prisma.firTrasmissioneRentri.count({ where }),
      this.prisma.firTrasmissioneRentri.findMany({
        where,
        orderBy: { creataIl: 'desc' },
        skip: (pagina - 1) * perPagina,
        take: perPagina,
      }),
    ])
    return { righe: righe.map(aTrasmissione), totale, pagina, perPagina }
  }
}
