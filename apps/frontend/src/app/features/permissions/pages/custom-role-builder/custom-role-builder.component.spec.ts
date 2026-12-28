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
})
