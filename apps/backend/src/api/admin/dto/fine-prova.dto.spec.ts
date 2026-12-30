import { plainToInstance } from 'class-transformer'
import { validateSync } from 'class-validator'
import { CreateTenantDto } from './create-tenant.dto'
import { UpdateTenantDto } from './update-tenant.dto'

const errori = (classe: new () => object, fineProva: unknown) =>
  validateSync(plainToInstance(classe, { fineProva }) as object).filter(
    e => e.property === 'fineProva'
  )

describe.each<[string, new () => object]>([
  ['CreateTenantDto', CreateTenantDto],
  ['UpdateTenantDto', UpdateTenantDto],
])('%s.fineProva', (_nome, classe) => {
  it.each([undefined, null, '2027-02-28'])('accetta %s', valore => {
    expect(errori(classe, valore)).toEqual([])
  })

  it.each(['2027-02-30', '28/02/2027', '2027-02-28T10:00:00Z', '', 20270228])(
    'rifiuta %s',
    valore => {
      expect(errori(classe, valore).length).toBe(1)
    }
  )
})
