import { of, throwError } from 'rxjs'
import { KeycloakUserAdapter } from './keycloak-user.adapter'

/** `enableUser`: PUT `{ enabled: true }` sull'utente, speculare a `disableUser`. */
describe('KeycloakUserAdapter.enableUser', () => {
  function crea(put: jest.Mock) {
    const adapter = Object.create(KeycloakUserAdapter.prototype) as any
    adapter.logger = { info: jest.fn(), error: jest.fn(), warn: jest.fn(), debug: jest.fn() }
    adapter.httpService = { put }
    adapter.keycloakUrl = 'http://kc'
    adapter.realm = 'wasteflow'
    adapter.getAccessToken = jest.fn().mockResolvedValue('tok')
    return adapter as KeycloakUserAdapter
  }

  it('invia PUT { enabled: true } con il bearer', async () => {
    const put = jest.fn().mockReturnValue(of({ data: {} }))
    await crea(put).enableUser('kc-1')
    expect(put).toHaveBeenCalledWith(
      'http://kc/admin/realms/wasteflow/users/kc-1',
      { enabled: true },
      { headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' } }
    )
  })

  it('rilancia l errore di Keycloak', async () => {
    const put = jest.fn().mockReturnValue(throwError(() => new Error('403')))
    await expect(crea(put).enableUser('kc-1')).rejects.toThrow('403')
  })
})
