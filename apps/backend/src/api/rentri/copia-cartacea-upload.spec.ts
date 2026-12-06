/**
 * Il multipart della copia cartacea (`CopiaCartaceaInterceptor`) attraverso HTTP reale: oltre 5 MB dà 413 col
 * messaggio italiano, due file o un campo in più danno 400. Il controllo preciso del contenuto lo fa il use case.
 */
import {
  Body,
  Controller,
  INestApplication,
  Post,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common'
import { Test } from '@nestjs/testing'
import request from 'supertest'
import { DIMENSIONE_MASSIMA_COPIA_CARTACEA } from '../../application/rentri/copia-cartacea-condizioni'
import {
  CopiaCartaceaInterceptor,
  MESSAGGIO_DIMENSIONE_COPIA_CARTACEA,
} from './copia-cartacea-upload'

@Controller('prova-copia')
class ProvaController {
  @Post()
  @UseInterceptors(CopiaCartaceaInterceptor)
  carica(@UploadedFile() file: { size: number } | undefined, @Body() corpo: { dati?: string }) {
    return { dimensione: file?.size ?? null, dati: corpo.dati ?? null }
  }
}

describe('CopiaCartaceaInterceptor (multipart)', () => {
  let app: INestApplication

  beforeAll(async () => {
    const modulo = await Test.createTestingModule({
      controllers: [ProvaController],
      providers: [CopiaCartaceaInterceptor],
    }).compile()
    app = modulo.createNestApplication()
    await app.init()
  })

  afterAll(async () => {
    await app.close()
  })

  const piccolo = Buffer.from('%PDF-1.4\nscansione')

  it('un file e il campo dati: passa', async () => {
    const r = await request(app.getHttpServer())
      .post('/prova-copia')
      .field('dati', '{}')
      .attach('copia', piccolo, 'a.pdf')
    expect(r.status).toBe(201)
    expect(r.body).toEqual({ dimensione: piccolo.length, dati: '{}' })
  })

  it('un file oltre 5 MB: 413 col messaggio italiano', async () => {
    const grande = Buffer.alloc(DIMENSIONE_MASSIMA_COPIA_CARTACEA + 2, 1)
    const r = await request(app.getHttpServer())
      .post('/prova-copia')
      .field('dati', '{}')
      .attach('copia', grande, 'grande.pdf')
    expect(r.status).toBe(413)
    expect(r.body.message).toBe(MESSAGGIO_DIMENSIONE_COPIA_CARTACEA)
  })

  it('due file: 400 senza dettagli interni', async () => {
    const r = await request(app.getHttpServer())
      .post('/prova-copia')
      .field('dati', '{}')
      .attach('copia', piccolo, 'a.pdf')
      .attach('copia', piccolo, 'b.pdf')
    expect(r.status).toBe(400)
    expect(r.body.message).toBe(
      'Richiesta non valida: servono il campo "dati" e un solo file "copia".'
    )
  })

  it('un campo in piu: 400', async () => {
    const r = await request(app.getHttpServer())
      .post('/prova-copia')
      .field('dati', '{}')
      .field('altro', 'x')
      .attach('copia', piccolo, 'a.pdf')
    expect(r.status).toBe(400)
    expect(r.body.message).toBe(
      'Richiesta non valida: servono il campo "dati" e un solo file "copia".'
    )
  })
})
