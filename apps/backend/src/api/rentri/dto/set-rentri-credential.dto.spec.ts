import { plainToInstance } from 'class-transformer'
import { validate } from 'class-validator'
import { SetRentriCredentialDto } from './set-rentri-credential.dto'

async function errori(environment?: unknown): Promise<string[]> {
  const dto = plainToInstance(SetRentriCredentialDto, {
    clientId: 'client-1',
    certificatePem: 'CERT',
    privateKeyPem: 'KEY',
    ...(environment === undefined ? {} : { environment }),
  })
  return (await validate(dto)).map(e => e.property)
}

describe('SetRentriCredentialDto: ambiente', () => {
  it.each(['demo', 'live'])('%p ammesso', async ambiente => {
    expect(await errori(ambiente)).toEqual([])
  })

  it("assente: ammesso (resta l'ambiente salvato)", async () => {
    expect(await errori()).toEqual([])
  })

  it.each(['produzione', 'LIVE', 'test', '', 1])('%p rifiutato', async ambiente => {
    expect(await errori(ambiente)).toEqual(['environment'])
  })
})
