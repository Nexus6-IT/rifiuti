import { Injectable } from '@nestjs/common'
import { PrismaService } from '../../infrastructure/persistence/prisma.service'
import {
  FirPericolosoDaTrasmettere,
  giorniAvvisoTrasmissionePericolosi,
  trovaFirPericolosiDaTrasmettere,
} from './fir-pericolosi-da-trasmettere'

export interface FirPericolosiDaTrasmettere {
  /** Termine indicativo in giorni (default prudente configurabile: non e' un termine di legge confermato). */
  giorniTermineIndicativo: number
  fir: FirPericolosoDaTrasmettere[]
}

/**
 * I FIR pericolosi accettati dei quali non sono ancora stati trasmessi i dati (FIR in viaggio, P12): la lista da cui
 * l'utente sceglie che cosa trasmettere. Solo lettura locale: non trasmette nulla (decisione D7).
 */
@Injectable()
export class ElencaFirPericolosiDaTrasmettereUseCase {
  constructor(private readonly prisma: PrismaService) {}

  async execute(tenantId: string): Promise<FirPericolosiDaTrasmettere> {
    const giorniTermineIndicativo = giorniAvvisoTrasmissionePericolosi()
    return {
      giorniTermineIndicativo,
      fir: await trovaFirPericolosiDaTrasmettere(
        this.prisma,
        tenantId,
        new Date(),
        giorniTermineIndicativo
      ),
    }
  }
}
