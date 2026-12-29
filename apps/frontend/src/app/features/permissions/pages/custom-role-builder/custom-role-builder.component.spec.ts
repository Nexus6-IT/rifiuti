import { of } from 'rxjs'
import { FormBuilder } from '@angular/forms'
import { CustomRoleBuilderComponent } from './custom-role-builder.component'

describe('CustomRoleBuilderComponent: nomi di ruolo riservati', () => {
  const componente = new CustomRoleBuilderComponent(
    new FormBuilder(),
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never
  )

  for (const nome of ['SUPER_ADMIN', 'super_admin', ' SUPER_ADMIN ', 'ADMIN']) {
    it(`«${nome}» non si può usare`, () => {
      expect(componente.systemRoleValidator({ value: nome })).toEqual({ systemRole: true })
    })
  }

  it('un nome qualunque resta libero', () => {
    expect(componente.systemRoleValidator({ value: 'MAGAZZINO' })).toBeNull()
  })

  it('ruolo esistente con un nome oggi riservato: a nome invariato si salva, un altro riservato no', () => {
    const c = new CustomRoleBuilderComponent(
      new FormBuilder(),
      {} as never,
      {} as never,
      { getRole: () => of({ name: 'SUPER_ADMIN', permissions: [] }) } as never,
      {} as never,
      {} as never
    )
    c.loadRole('r-1')
    const nome = c.roleForm.get('name')!

    expect(nome.value).toBe('SUPER_ADMIN')
    expect(nome.valid).toBeTrue()
    nome.setValue('ADMIN')
    expect(nome.hasError('systemRole')).toBeTrue()
    nome.setValue('super_admin')
    expect(nome.hasError('systemRole')).toBeTrue()
  })
})
